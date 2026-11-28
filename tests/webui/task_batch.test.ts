import assert from "node:assert/strict";
import test from "node:test";
import type { SyncTask } from "../../webui/src/types";
import {
  TASK_BATCH_CONCURRENCY,
  TASK_BATCH_LIMIT,
  addTaskSelection,
  executeTaskBatch,
  isTaskBatchEligible,
  planTaskBatch,
  pruneTaskSelection,
  requiresTaskBatchConfirmation,
  selectionAfterTaskBatch,
  taskBatchDisplayName,
  taskBatchError,
  taskBatchWritable,
  taskSelectionRange,
  type BatchTask,
  type TaskBatchAccess,
  type TaskBatchAction,
  type TaskBatchCallbacks,
  type TaskBatchOptions,
  type TaskBatchProgress,
} from "../../webui/src/taskBatch";

// All account, resource and HTTP work is replaced by these local callbacks.
const writable = (): TaskBatchAccess => ({ readOnly: false, hasSnapshot: true, loading: false });
const fixture = (index: number, status: SyncTask["status"] = "pending", profile = "profile-a"): BatchTask => ({
  id: `${profile}:-1001:${index}`, filename: `fixture-${index}.mp4`, status,
});
const flush = async () => { for (let index = 0; index < 16; index++) await Promise.resolve(); };
const deferred = () => {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
};
function harness(tasks: BatchTask[], action: TaskBatchAction = "pause") {
  const calls: { action: TaskBatchAction; id: string; deleteRemote?: boolean }[] = [];
  const callbacks: TaskBatchCallbacks = {
    onPauseTask: (id) => { calls.push({ action: "pause", id }); },
    onResumeTask: (id) => { calls.push({ action: "resume", id }); },
    onResetUpload: (id) => { calls.push({ action: "reset_upload", id }); },
    onDeleteTask: (id, deleteRemote) => { calls.push({ action: "delete", id, deleteRemote }); },
  };
  const options: TaskBatchOptions = {
    ids: tasks.map((task) => task.id), action, getTasks: () => tasks, getAccess: writable, callbacks,
  };
  return { tasks, calls, callbacks, options };
}

const statuses: SyncTask["status"][] = [
  "pending", "downloading", "uploading", "syncing", "paused", "completed", "failed", "upload_failed",
];
test("eligibility is exact for all statuses, including syncing pause and both reset failures", () => {
  const expected = {
    pause: ["pending", "downloading", "uploading", "syncing"],
    resume: ["paused"], reset_upload: ["failed", "upload_failed"], delete: statuses,
  };
  for (const [action, allowed] of Object.entries(expected)) {
    for (const status of statuses) {
      assert.equal(isTaskBatchEligible({ status }, action as TaskBatchAction), allowed.includes(status), `${action}/${status}`);
    }
    assert.equal(isTaskBatchEligible(undefined, action as TaskBatchAction), false);
    assert.equal(isTaskBatchEligible(null, action as TaskBatchAction), false);
  }
  assert.equal(requiresTaskBatchConfirmation("pause"), false);
  assert.equal(requiresTaskBatchConfirmation("resume"), false);
  assert.equal(requiresTaskBatchConfirmation("reset_upload"), true);
  assert.equal(requiresTaskBatchConfirmation("delete"), true);
});

test("full profile identities stay separate, duplicate IDs are deduplicated, and disappearing IDs are pruned", () => {
  const a = fixture(1, "paused", "profile-a"), b = fixture(1, "paused", "profile-b");
  const original = new Set([a.id, "missing:-1001:1"]);
  const selected = addTaskSelection(original, [a.id, a.id, b.id], [a, b]);
  assert.deepEqual([...selected], [a.id, b.id]);
  assert.deepEqual([...original], [a.id, "missing:-1001:1"]);
  assert.deepEqual([...pruneTaskSelection(selected, [b])], [b.id]);
  assert.deepEqual(taskSelectionRange([a, a, b], "filtered"), [a.id, b.id]);
});

test("page selection follows pagination; filtered selection crosses pages and is bounded at 200", () => {
  const tasks = Array.from({ length: 245 }, (_, index) => fixture(index + 1));
  assert.deepEqual(taskSelectionRange(tasks, "page", 2, 15), tasks.slice(15, 30).map((task) => task.id));
  assert.deepEqual(taskSelectionRange(tasks, "page", 999, 15), tasks.slice(240).map((task) => task.id));
  assert.equal(taskSelectionRange(tasks, "filtered", 9, 15).length, TASK_BATCH_LIMIT);
  assert.deepEqual(taskSelectionRange(tasks, "filtered", 9, 15), tasks.slice(0, 200).map((task) => task.id));
  assert.deepEqual(taskSelectionRange(tasks, "page", NaN, NaN), tasks.slice(0, 15).map((task) => task.id));
  const existing = new Set([tasks[244].id]);
  const selected = addTaskSelection(existing, taskSelectionRange(tasks, "filtered"), tasks);
  assert.equal(selected.size, TASK_BATCH_LIMIT);
  assert.ok(selected.has(tasks[244].id), "existing selection must not be evicted at the limit");
  assert.ok(!selected.has(tasks[199].id));
  assert.deepEqual([...addTaskSelection(selected, [tasks[243].id], tasks)], [...selected]);
  assert.equal(pruneTaskSelection(new Set(tasks.map((task) => task.id)), tasks).size, TASK_BATCH_LIMIT);
});

test("confirmation planning shows eligible, skipped and disappeared rows without reflecting long/control labels", () => {
  const tasks = [fixture(1, "failed"), fixture(2, "upload_failed"), fixture(3, "completed")];
  tasks[0].filename = `\u202e\u0000${"long".repeat(1000)}`;
  const plan = planTaskBatch([...tasks.map((task) => task.id), "missing-id"], tasks, "reset_upload");
  assert.equal(plan.filter((item) => item.eligible).length, 2);
  assert.equal(plan.filter((item) => !item.eligible).length, 2);
  assert.ok(plan[0].filename.length <= 161);
  assert.ok(!/[\u202e\u0000]/.test(plan[0].filename));
  assert.match(plan[2].message, /不适用/);
  assert.match(plan[3].message, /移除/);
  assert.equal(taskBatchDisplayName("\u0000\n"), "文件名未知");
  assert.equal(planTaskBatch(tasks.map((task) => task.id), tasks, "delete").filter((item) => item.eligible).length, 3);
});

test("partial batches call only eligible callbacks once, preserve input tasks and never report all-success", async () => {
  const h = harness([fixture(1), fixture(2, "paused"), fixture(3, "syncing"), fixture(4, "completed"), fixture(5, "uploading")]);
  const before = structuredClone(h.tasks);
  const basePause = h.callbacks.onPauseTask;
  h.callbacks.onPauseTask = async (id) => {
    await basePause(id);
    if (id === h.tasks[2].id) throw new Error(`<script>${"PRIVATE_ERROR_PROBE".repeat(3000)}</script>`);
  };
  const progress: TaskBatchProgress[] = [];
  const result = await executeTaskBatch({ ...h.options, onProgress: (value) => progress.push(value) });
  assert.deepEqual(h.calls.map((call) => call.id), [h.tasks[0].id, h.tasks[2].id, h.tasks[4].id]);
  assert.deepEqual(result.items.map((item) => item.outcome), ["success", "skipped", "failed", "skipped", "success"]);
  assert.deepEqual([result.done, result.total, result.succeeded, result.failed, result.skipped, result.unstarted], [5, 5, 2, 1, 2, 0]);
  assert.equal(result.finished, true);
  assert.equal(result.allSucceeded, false);
  assert.ok(progress.every((value) => value.active <= 2 && !value.allSucceeded));
  assert.ok(!JSON.stringify(result).includes("PRIVATE_ERROR_PROBE"));
  assert.ok(result.items[2].message.length < 120);
  assert.deepEqual(h.tasks, before);
  const retained = selectionAfterTaskBatch(new Set(h.tasks.map((task) => task.id)), h.tasks, result);
  assert.deepEqual([...retained], [h.tasks[1].id, h.tasks[2].id, h.tasks[3].id]);
});

test("exact profile-qualified IDs reach callbacks once and every successful item is awaited", async () => {
  const a = fixture(7, "paused", "profile-a"), b = fixture(7, "paused", "profile-b");
  const h = harness([a, b], "resume");
  const flight = deferred();
  h.callbacks.onResumeTask = async (id) => { h.calls.push({ action: "resume", id }); await flight.promise; };
  const run = executeTaskBatch({ ...h.options, ids: [a.id, a.id, b.id] });
  await flush();
  assert.deepEqual(h.calls.map((call) => call.id), [a.id, b.id]);
  flight.resolve();
  const result = await run;
  assert.equal(result.total, 2);
  assert.equal(result.allSucceeded, true);
  assert.equal(selectionAfterTaskBatch(new Set([a.id, b.id]), [a, b], result).size, 0);
});

test("two workers cap actual concurrency at two without automatic retries or duplicate starts", async () => {
  const h = harness(Array.from({ length: 8 }, (_, index) => fixture(index + 1)));
  const flights = new Map<string, ReturnType<typeof deferred>>();
  let active = 0, maximum = 0;
  h.callbacks.onPauseTask = async (id) => {
    h.calls.push({ action: "pause", id });
    active += 1;
    maximum = Math.max(maximum, active);
    const flight = deferred(); flights.set(id, flight);
    try { await flight.promise; } finally { active -= 1; }
  };
  const run = executeTaskBatch(h.options);
  await flush();
  assert.equal(h.calls.length, 2);
  assert.equal(active, 2);
  flights.get(h.tasks[0].id)!.reject(new Error("PRIVATE_ERROR_PROBE"));
  await flush();
  assert.equal(h.calls.length, 3);
  assert.equal(active, 2);
  for (const task of h.tasks.slice(1)) {
    assert.ok(flights.has(task.id));
    flights.get(task.id)!.resolve();
    await flush();
  }
  const result = await run;
  assert.equal(maximum, TASK_BATCH_CONCURRENCY);
  assert.equal(h.calls.length, 8);
  assert.equal(new Set(h.calls.map((call) => call.id)).size, 8);
  assert.equal(result.failed, 1);
  assert.equal(result.succeeded, 7);
  assert.equal(result.allSucceeded, false);
});

test("stopping prevents only queued starts; in-flight outcomes settle and failed/unstarted selections remain", async () => {
  const h = harness(Array.from({ length: 5 }, (_, index) => fixture(index + 1)));
  const first = deferred(), second = deferred();
  let stop = false, settled = false;
  h.callbacks.onPauseTask = (id) => {
    h.calls.push({ action: "pause", id });
    return id === h.tasks[0].id ? first.promise : second.promise;
  };
  const run = executeTaskBatch({ ...h.options, shouldStop: () => stop }).then((result) => { settled = true; return result; });
  await flush(); assert.equal(h.calls.length, 2);
  stop = true;
  first.reject(new Error("PRIVATE_ERROR_PROBE"));
  await flush();
  assert.equal(h.calls.length, 2);
  assert.equal(settled, false, "stop must still wait for already issued requests");
  second.resolve();
  const result = await run;
  assert.equal(result.stopped, true);
  assert.deepEqual([result.done, result.total, result.failed, result.succeeded, result.unstarted], [2, 5, 1, 1, 3]);
  assert.deepEqual(result.items.map((item) => item.outcome), ["failed", "success", "unstarted", "unstarted", "unstarted"]);
  assert.ok(result.items.slice(2).every((item) => item.reason === "stopped"));
  assert.deepEqual([...selectionAfterTaskBatch(new Set(h.tasks.map((task) => task.id)), h.tasks, result)],
    [h.tasks[0].id, ...h.tasks.slice(2).map((task) => task.id)]);
});

test("cancelled/unconfirmed retry and delete batches, and pre-start stop, dispatch no callbacks", async () => {
  for (const action of ["reset_upload", "delete"] as const) {
    const h = harness([fixture(1, "failed"), fixture(2, "upload_failed")], action);
    const result = await executeTaskBatch({ ...h.options, confirmed: false });
    assert.equal(h.calls.length, 0);
    assert.equal(result.done, 0);
    assert.equal(result.unstarted, 2);
    assert.ok(result.items.every((item) => item.reason === "confirmation_required"));
    assert.equal(selectionAfterTaskBatch(new Set(h.tasks.map((task) => task.id)), h.tasks, result).size, 2);
    assert.equal(result.allSucceeded, false);
  }
  const h = harness([fixture(1), fixture(2)]);
  const stopped = await executeTaskBatch({ ...h.options, shouldStop: () => true });
  assert.equal(h.calls.length, 0);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.unstarted, 2);
});

test("read-only, not-yet-loaded and loading gates send no resource/account/HTTP requests", async () => {
  for (const access of [
    { ...writable(), readOnly: true }, { ...writable(), hasSnapshot: false }, { ...writable(), loading: true },
  ]) {
    assert.equal(taskBatchWritable(access), false);
    const h = harness([fixture(1), fixture(2)], "delete");
    const result = await executeTaskBatch({ ...h.options, confirmed: true, getAccess: () => access });
    assert.equal(h.calls.length, 0);
    assert.equal(result.unstarted, 2);
    assert.ok(result.items.every((item) => item.reason === "read_only"));
    assert.equal(result.allSucceeded, false);
  }
  assert.equal(taskBatchWritable(writable()), true);
});

test("read-only/snapshot loss during execution prevents queued starts without cancelling in-flight operations", async () => {
  for (const changedAccess of [{ ...writable(), readOnly: true }, { ...writable(), hasSnapshot: false }]) {
    const h = harness(Array.from({ length: 4 }, (_, index) => fixture(index + 1)));
    const first = deferred(), second = deferred();
    let access = writable();
    h.callbacks.onPauseTask = (id) => {
      h.calls.push({ action: "pause", id });
      return id === h.tasks[0].id ? first.promise : second.promise;
    };
    const run = executeTaskBatch({ ...h.options, getAccess: () => access });
    await flush(); assert.equal(h.calls.length, 2);
    access = changedAccess;
    first.resolve(); await flush(); assert.equal(h.calls.length, 2);
    second.reject(new Error("PRIVATE_ERROR_PROBE"));
    const result = await run;
    assert.deepEqual(result.items.map((item) => item.outcome), ["success", "failed", "unstarted", "unstarted"]);
    assert.ok(result.items.slice(2).every((item) => item.reason === "read_only"));
    assert.equal(result.allSucceeded, false);
    assert.equal(selectionAfterTaskBatch(new Set(h.tasks.map((task) => task.id)), h.tasks, result).size, 3);
  }
});

test("an observed read-only interruption is latched across workers and never auto-resumes the same batch", async () => {
  const h = harness(Array.from({ length: 4 }, (_, index) => fixture(index + 1)));
  const first = deferred(), second = deferred();
  let access = writable();
  h.callbacks.onPauseTask = (id) => {
    h.calls.push({ action: "pause", id });
    return id === h.tasks[0].id ? first.promise : second.promise;
  };
  const run = executeTaskBatch({ ...h.options, getAccess: () => access });
  await flush(); assert.equal(h.calls.length, 2);
  access = { ...writable(), readOnly: true };
  first.resolve(); await flush();
  access = writable();
  second.resolve();
  const result = await run;
  assert.equal(h.calls.length, 2, "automatic recovery must not restart queued requests");
  assert.equal(result.unstarted, 2);
  assert.ok(result.items.slice(2).every((item) => item.reason === "read_only"));
  assert.equal(result.allSucceeded, false);
});

test("queued eligibility reads the latest tasks and skips changed or disappeared rows instead of using the plan", async () => {
  const initial = Array.from({ length: 5 }, (_, index) => fixture(index + 1));
  const h = harness(initial);
  const flight = deferred();
  let current = initial;
  h.callbacks.onPauseTask = async (id) => { h.calls.push({ action: "pause", id }); await flight.promise; };
  const run = executeTaskBatch({ ...h.options, getTasks: () => current });
  await flush(); assert.equal(h.calls.length, 2);
  current = [initial[0], initial[1], { ...initial[2], status: "completed" }, initial[4]];
  flight.resolve();
  const result = await run;
  assert.deepEqual(h.calls.map((call) => call.id), [initial[0].id, initial[1].id, initial[4].id]);
  assert.deepEqual(result.items.map((item) => item.outcome), ["success", "success", "skipped", "skipped", "success"]);
  assert.equal(result.items[2].reason, "not_applicable");
  assert.equal(result.items[3].reason, "missing");
  assert.deepEqual([...selectionAfterTaskBatch(new Set(initial.map((task) => task.id)), current, result)], [initial[2].id]);
});

test("retry uses the existing reset_upload callback for both failure statuses and never an invented action", async () => {
  const h = harness([fixture(1, "failed"), fixture(2, "upload_failed"), fixture(3, "completed")], "reset_upload");
  const result = await executeTaskBatch({ ...h.options, confirmed: true });
  assert.deepEqual(h.calls, [
    { action: "reset_upload", id: h.tasks[0].id }, { action: "reset_upload", id: h.tasks[1].id },
  ]);
  assert.equal(result.succeeded, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.allSucceeded, false);
});

test("delete accepts every selected status, defaults to task-only, and remote deletion requires explicit true", async () => {
  for (const deleteRemote of [undefined, false, true]) {
    const h = harness(statuses.map((status, index) => fixture(index + 1, status)), "delete");
    const result = await executeTaskBatch({ ...h.options, confirmed: true, deleteRemote });
    assert.equal(h.calls.length, statuses.length);
    assert.ok(h.calls.every((call) => call.action === "delete" && call.deleteRemote === (deleteRemote === true)));
    assert.equal(result.allSucceeded, true);
  }
});

test("an empty/no-eligible batch is not success; progress snapshots are independent and observers cannot retry work", async () => {
  const h = harness([fixture(1, "completed")]);
  const skipped = await executeTaskBatch(h.options);
  assert.equal(skipped.skipped, 1);
  assert.equal(skipped.allSucceeded, false);
  assert.equal(h.calls.length, 0);
  const empty = await executeTaskBatch({ ...h.options, ids: [] });
  assert.equal(empty.total, 0);
  assert.equal(empty.allSucceeded, false);
  const successful = harness([fixture(2)]);
  const result = await executeTaskBatch({ ...successful.options, onProgress: (value) => {
    value.items.length = 0;
    throw new Error("observer-only failure");
  } });
  assert.equal(successful.calls.length, 1);
  assert.equal(result.succeeded, 1);
  assert.equal(result.items.length, 1);
});

test("untrusted errors are fixed-size messages, not raw strings or reflected server objects", () => {
  const privateContent = `<img src=x onerror=alert(1)>${"PRIVATE_ERROR_PROBE".repeat(10000)}`;
  for (const reason of [new Error(privateContent), privateContent, { message: privateContent }, null, undefined]) {
    const message = taskBatchError(reason);
    assert.ok(message.length < 120);
    assert.ok(!message.includes("PRIVATE_ERROR_PROBE"));
    assert.ok(!message.includes("<img"));
  }
  assert.match(taskBatchError(new TypeError(privateContent)), /连接异常/);
  const aborted = new Error(privateContent); aborted.name = "AbortError";
  assert.match(taskBatchError(aborted), /中断或超时/);
});

test("the executor itself also bounds an oversized duplicate-free input at 200 starts", async () => {
  const h = harness(Array.from({ length: 230 }, (_, index) => fixture(index + 1)));
  const result = await executeTaskBatch(h.options);
  assert.equal(h.calls.length, TASK_BATCH_LIMIT);
  assert.equal(result.total, TASK_BATCH_LIMIT);
  assert.equal(result.allSucceeded, true);
  assert.deepEqual(h.calls.map((call) => call.id), h.tasks.slice(0, TASK_BATCH_LIMIT).map((task) => task.id));
});
