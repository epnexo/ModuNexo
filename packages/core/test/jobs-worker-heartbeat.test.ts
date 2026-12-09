import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { JobHandler } from "@modunexo/sdk";
import { type JobService, Worker, type WorkerDeps } from "../src/jobs/index.ts";

// The heartbeat proves the worker's loop is alive and reached the database; a container health check reads it.
// No database here: the queue is a stub that has nothing to do.

interface Logged {
  level: string;
  event: string;
}

function makeWorker(extra: Partial<WorkerDeps>, service: Partial<Record<keyof JobService, unknown>> = {}): { worker: Worker; logged: Logged[] } {
  const logged: Logged[] = [];
  const record = (level: string) => (event: string) => {
    logged.push({ level, event });
  };
  const stub = { recoverExpired: async () => 0, ensureSchedules: async () => undefined, prune: async () => 0, claim: async () => [], ...service };
  const worker = new Worker({
    service: stub as unknown as JobService,
    loadManifests: async () => [],
    enabledModules: async () => new Map(),
    loadHandler: async (): Promise<JobHandler> => async () => undefined,
    workerId: "w1",
    log: { info: record("info"), warn: record("warn"), error: record("error") },
    pollMs: 20,
    ...extra,
  });
  return { worker, logged };
}

/** Runs the worker until `done` says so (or 2 s pass), then stops it and waits for `run()` to return. */
async function runUntil(worker: Worker, done: () => boolean): Promise<void> {
  const controller = new AbortController();
  const running = worker.run(controller.signal);
  const deadline = Date.now() + 2000;
  while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  await running;
}

describe("Worker.run heartbeat", () => {
  it("beats after every successful tick", async () => {
    let beats = 0;
    const { worker, logged } = makeWorker({ heartbeat: () => void beats++ });
    await runUntil(worker, () => beats >= 3);
    assert.ok(beats >= 3, `only ${beats} beats`);
    assert.equal(logged.filter((l) => l.level === "error").length, 0);
  });

  it("does not beat when the tick fails", async () => {
    let beats = 0;
    let ticks = 0;
    const { worker, logged } = makeWorker(
      { heartbeat: () => void beats++ },
      {
        recoverExpired: async () => {
          ticks++;
          throw new Error("the database is down");
        },
      },
    );
    await runUntil(worker, () => ticks >= 3);
    assert.ok(ticks >= 3, `only ${ticks} ticks`);
    assert.equal(beats, 0);
    assert.ok(logged.some((l) => l.level === "error" && l.event === "worker.tick_failed"));
  });

  it("warns when the heartbeat itself fails, and keeps ticking without calling it a failed tick", async () => {
    let calls = 0;
    const { worker, logged } = makeWorker({
      heartbeat: async () => {
        calls++;
        throw new Error("read-only file system");
      },
    });
    await runUntil(worker, () => calls >= 2);
    assert.ok(calls >= 2, `the heartbeat was called ${calls} times`);
    assert.ok(logged.some((l) => l.level === "warn" && l.event === "worker.heartbeat_failed"));
    assert.equal(logged.filter((l) => l.event === "worker.tick_failed").length, 0);
    assert.ok(logged.some((l) => l.event === "worker.stopped"));
  });

  it("keeps ticking while a heartbeat is still running, and does not start another one meanwhile", async () => {
    let calls = 0;
    let ticks = 0;
    const { worker, logged } = makeWorker(
      {
        heartbeat: () => {
          calls++;
          return new Promise<void>(() => undefined); // a write that never returns
        },
      },
      { recoverExpired: async () => (ticks++, 0) },
    );
    await runUntil(worker, () => ticks >= 5);
    assert.ok(ticks >= 5, `only ${ticks} ticks: the loop waited for the heartbeat`);
    assert.equal(calls, 1);
    assert.ok(logged.some((l) => l.event === "worker.stopped"));
  });

  it("keeps calling a heartbeat that throws before it ever waits (a plain function, not an async one)", async () => {
    let calls = 0;
    const { worker, logged } = makeWorker({
      heartbeat: () => {
        calls++;
        throw new Error("thrown at once");
      },
    });
    await runUntil(worker, () => calls >= 3);
    assert.ok(calls >= 3, `the heartbeat was called ${calls} times: the guard stayed set`);
    assert.ok(logged.some((l) => l.event === "worker.heartbeat_failed"));
  });

  it("keeps beating, with nothing left unhandled, when the log itself throws while reporting a failed heartbeat", async () => {
    let calls = 0;
    let warns = 0;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const { worker } = makeWorker({
        heartbeat: async () => {
          calls++;
          throw new Error("write failed");
        },
        log: {
          info: () => undefined,
          error: () => undefined,
          warn: () => {
            warns++;
            throw new Error("log failed");
          },
        },
      });
      await runUntil(worker, () => calls >= 3);
      await new Promise((resolve) => setImmediate(resolve)); // let a stray rejection surface
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    assert.ok(calls >= 3, `the heartbeat was called ${calls} times: the guard stayed set after the log threw`);
    assert.equal(warns, calls);
    assert.deepEqual(unhandled, []);
  });

  it("starts the next heartbeat once the pending one settles", async () => {
    let calls = 0;
    let ticks = 0;
    let settle: () => void = () => undefined;
    const { worker } = makeWorker(
      {
        heartbeat: () => {
          calls++;
          return calls === 1 ? new Promise<void>((resolve) => (settle = resolve)) : Promise.resolve();
        },
      },
      { recoverExpired: async () => (ticks++, 0) },
    );
    const controller = new AbortController();
    const running = worker.run(controller.signal);
    const until = async (done: () => boolean): Promise<void> => {
      const deadline = Date.now() + 2000;
      while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    };
    await until(() => ticks >= 3);
    assert.equal(calls, 1, "a second heartbeat started while the first was pending");
    settle();
    await until(() => calls >= 2);
    controller.abort();
    await running;
    assert.ok(calls >= 2, "no heartbeat started after the pending one settled");
  });

  it("runs without a heartbeat, as before", async () => {
    let ticks = 0;
    const { worker, logged } = makeWorker({}, { recoverExpired: async () => (ticks++, 0) });
    await runUntil(worker, () => ticks >= 2);
    assert.ok(ticks >= 2);
    assert.equal(logged.filter((l) => l.level !== "info").length, 0);
  });
});
