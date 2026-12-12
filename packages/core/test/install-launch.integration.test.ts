import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import type pg from "pg";
import { LaunchBusyError, LaunchFailedError, launchApply, launchChange } from "../src/install/launch.ts";
import { finishOperation, startOperation } from "../src/operations/index.ts";
import { Registry } from "../src/registry.ts";
import { migrate } from "../src/runner.ts";
import { openTestPool } from "../src/testing.ts";

let pool: pg.Pool | undefined;
let skipReason: string | undefined;
let work: string;
const ACTOR = "launch-test";
const SHA = "ab".repeat(32);

before(async () => {
  ({ pool, skipReason } = await openTestPool());
  if (pool) {
    const registry = new Registry();
    registry.registerCore();
    await migrate(pool, registry);
  }
});
after(async () => {
  if (pool) {
    await pool.query("delete from core.module_operations where actor = $1", [ACTOR]);
    await pool.end();
  }
});
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "modunexo-launch-"));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const test = (name: string, run: () => Promise<void>) =>
  it(name, async (t) => {
    if (!pool) return t.skip(skipReason);
    await pool.query("delete from core.module_operations where actor = $1", [ACTOR]);
    await run();
  });

/** A stand-in for the CLI: records its arguments and a marker, then exits. */
const recorder = () => {
  const script = join(work, "recorder.mjs");
  // Written to a temporary name and renamed, so the test never reads a half-written file.
  const target = JSON.stringify(join(work, "args.json"));
  writeFileSync(script, `import { renameSync, writeFileSync } from "node:fs";\nwriteFileSync(${target} + ".tmp", JSON.stringify(process.argv.slice(2)));\nrenameSync(${target} + ".tmp", ${target});\nconsole.log("recorded");\n`);
  return script;
};
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 100 && !condition(); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(condition(), "condition was not met in time");
};

describe("launchApply", () => {
  test("starts `modules apply` detached with the SHA-256 and the actor, and logs its output", async () => {
    const launched = await launchApply({ pool: pool!, sha256: SHA, actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()] });
    assert.ok(launched.pid > 1);
    await until(() => existsSync(join(work, "args.json")));
    assert.deepEqual(JSON.parse(readFileSync(join(work, "args.json"), "utf8")), ["modules", "apply", SHA, "--actor", ACTOR, "--data-dir", join(work, "var")]);
    await until(() => existsSync(launched.logFile) && readFileSync(launched.logFile, "utf8").includes("recorded"));
    assert.ok(launched.logFile.startsWith(join(work, "var", "logs")));
  });

  test("passes the menu group on as --group, and refuses one that is not a group id", async () => {
    await launchApply({ pool: pool!, sha256: SHA, actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()], groupId: 7 });
    await until(() => existsSync(join(work, "args.json")));
    assert.deepEqual(JSON.parse(readFileSync(join(work, "args.json"), "utf8")), ["modules", "apply", SHA, "--actor", ACTOR, "--data-dir", join(work, "var"), "--group", "7"]);
    for (const groupId of [0, -1, 1.5, Number.NaN]) await assert.rejects(launchApply({ pool: pool!, sha256: SHA, actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()], groupId }), /not a group id/);
  });

  test("refuses while another run is alive, and starts nothing", async () => {
    const running = await startOperation(pool!, { moduleId: "x", version: "1.0.0", sha256: "c".repeat(64), kind: "install", actor: ACTOR });
    await assert.rejects(launchApply({ pool: pool!, sha256: SHA, actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()] }), LaunchBusyError);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(existsSync(join(work, "args.json")), false);
    await finishOperation(pool!, running, "succeeded");
  });

  test("refuses a SHA-256 or an actor that is not what it expects, before starting anything", async () => {
    for (const sha256 of ["nope", "A".repeat(64), `${SHA}; rm -rf /`, ""]) {
      await assert.rejects(launchApply({ pool: pool!, sha256, actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()] }));
    }
    for (const actor of ["", "a b", "x;y", "--data-dir", "a".repeat(101), "$(id)"]) {
      await assert.rejects(launchApply({ pool: pool!, sha256: SHA, actor, dataDir: join(work, "var"), entry: [recorder()] }));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(existsSync(join(work, "args.json")), false);
  });

  test("when the process dies within the settle time, the caller gets what it printed", async () => {
    const script = join(work, "refuses.mjs");
    writeFileSync(script, 'console.error("refused: the package is not newer than the installed one");\nprocess.exit(3);\n');
    await assert.rejects(launchApply({ pool: pool!, sha256: SHA, actor: ACTOR, dataDir: join(work, "var"), entry: [script], settleMs: 5000 }), (error) => {
      assert.ok(error instanceof LaunchFailedError);
      assert.equal(error.exitCode, 3);
      assert.match(error.output, /not newer than the installed one/);
      return true;
    });
  });

  test("a process that is still running when the settle time passes is a started run", async () => {
    const script = join(work, "sleeps.mjs");
    writeFileSync(script, "setTimeout(() => {}, 4000);\n");
    const started = Date.now();
    const launched = await launchApply({ pool: pool!, sha256: SHA, actor: ACTOR, dataDir: join(work, "var"), entry: [script], settleMs: 300 });
    assert.ok(Date.now() - started < 2500);
    assert.ok(launched.pid > 1);
  });

  test("a process that cannot be started at all says why, not an empty message", async () => {
    await assert.rejects(
      launchApply({ pool: pool!, sha256: SHA, actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()], cwd: join(work, "does-not-exist"), settleMs: 3000 }),
      (error) => error instanceof LaunchFailedError && /could not start/i.test(error.message) && /ENOENT|no such/i.test(error.message),
    );
  });

  test("launchChange runs the command with --rebuild, the mode and the actor", async () => {
    await launchChange({ pool: pool!, moduleId: "reports", action: "uninstall", mode: "purge", actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()] });
    await until(() => existsSync(join(work, "args.json")));
    assert.deepEqual(JSON.parse(readFileSync(join(work, "args.json"), "utf8")), ["modules", "uninstall", "reports", "--rebuild", "--purge", "--actor", ACTOR, "--data-dir", join(work, "var")]);
  });

  test("launchChange refuses an id or an action that is not what it expects, and a busy platform", async () => {
    for (const moduleId of ["", "../x", "A", "a b", "--rebuild", "x;y"]) {
      await assert.rejects(launchChange({ pool: pool!, moduleId, action: "enable", actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()] }));
    }
    await assert.rejects(launchChange({ pool: pool!, moduleId: "reports", action: "install" as never, actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()] }));
    const running = await startOperation(pool!, { moduleId: "x", version: "1.0.0", sha256: "c".repeat(64), kind: "install", actor: ACTOR });
    await assert.rejects(launchChange({ pool: pool!, moduleId: "reports", action: "disable", actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()] }), LaunchBusyError);
    await finishOperation(pool!, running, "succeeded");
  });

  test("launchChange refuses a mode for anything but uninstall instead of dropping it", async () => {
    for (const action of ["enable", "disable"] as const) {
      await assert.rejects(launchChange({ pool: pool!, moduleId: "reports", action, mode: "keep", actor: ACTOR, dataDir: join(work, "var"), entry: [recorder()] }), /mode/);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(existsSync(join(work, "args.json")), false);
  });
});

