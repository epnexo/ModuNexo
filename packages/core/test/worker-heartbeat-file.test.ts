import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileHeartbeat } from "../src/cli/jobs.ts";

// The file the worker's container health check reads: written at most every 10 s, never leaving a temporary behind.
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "modunexo-heartbeat-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("fileHeartbeat", () => {
  it("removes a stale file when it starts, so health reflects this process only", async () => {
    const file = join(dir, "alive");
    writeFileSync(file, "stale");
    await fileHeartbeat(file);
    assert.equal(existsSync(file), false);
  });

  it("writes the time at once, then at most every 10 s", async () => {
    const file = join(dir, "alive");
    let now = Date.parse("2026-01-01T00:00:00.000Z");
    const beat = await fileHeartbeat(file, () => now);
    await beat();
    assert.equal(readFileSync(file, "utf8").trim(), "2026-01-01T00:00:00.000Z");
    now += 9_999;
    await beat();
    assert.equal(readFileSync(file, "utf8").trim(), "2026-01-01T00:00:00.000Z");
    now += 1;
    await beat();
    assert.equal(readFileSync(file, "utf8").trim(), "2026-01-01T00:00:10.000Z");
  });

  it("after a failed write waits the same 10 s before trying again, and leaves no temporary file", async () => {
    const file = join(dir, "alive");
    let now = 0;
    const beat = await fileHeartbeat(file, () => now);
    mkdirSync(file); // the rename onto it fails
    await assert.rejects(beat());
    assert.deepEqual(readdirSync(dir), ["alive"]);
    now += 5_000;
    await beat(); // inside the 10 s: no attempt, no error
    now += 5_000;
    await assert.rejects(beat());
    assert.deepEqual(readdirSync(dir), ["alive"]);
  });

  it("names the option when the path cannot be used at start", async () => {
    const file = join(dir, "a-folder");
    mkdirSync(join(file, "inside"), { recursive: true });
    await assert.rejects(fileHeartbeat(file), /--heartbeat-file/);
  });
});
