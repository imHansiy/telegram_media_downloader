import assert from "node:assert/strict";
import test from "node:test";
import {
  backendDateToIso, botReceiverConflictNotice, initialTaskFeedState,
  parseTaskSnapshot, startTaskFeed, taskFromBackend,
} from "../../webui/src/taskFeed";
import { buildDashboardTasks, countDashboardStatuses } from "../../webui/src/taskModel";

const fixture = (id = 1, extra: Record<string, unknown> = {}) => ({
  chat: "-1001", id: String(id), profile_id: "fixture", filename: `fixture-${id}.mp4`,
  total_size: "100 MB", download_progress: "40", upload_progress: "0",
  phase: "downloading", state: "running", status: "下载中", created_ts: 1795670400,
  ...extra,
});
const flush = async () => { for (let index = 0; index < 16; index++) await Promise.resolve(); };
const deferred = <T>() => {
  let resolve!: (value: T) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
};
class Clock {
  time = 1000;
  sequence = 0;
  timers = new Map<number, { at: number; callback: () => void }>();
  set = (callback: () => void, milliseconds: number) => {
    const id = ++this.sequence;
    this.timers.set(id, { at: this.time + milliseconds, callback });
    return id;
  };
  clear = (id: unknown) => { this.timers.delete(id as number); };
  tick(milliseconds: number) {
    const end = this.time + milliseconds;
    for (;;) {
      const first = [...this.timers].filter(([, timer]) => timer.at <= end)
        .sort((left, right) => left[1].at - right[1].at || left[0] - right[0])[0];
      if (!first) break;
      this.time = first[1].at;
      this.timers.delete(first[0]);
      first[1].callback();
    }
    this.time = end;
  }
}
function harness(polling = true) {
  const clock = new Clock();
  const states: ReturnType<typeof initialTaskFeedState>[] = [];
  const calls: { url: string; signal: AbortSignal; response: ReturnType<typeof deferred<Response>> }[] = [];
  const source = {
    onopen: null as EventSource["onopen"], onmessage: null as EventSource["onmessage"],
    onerror: null as EventSource["onerror"], closed: false,
    close() { this.closed = true; },
  };
  const transport = ((url: string, options: RequestInit) => {
    const response = deferred<Response>();
    calls.push({ url, signal: options.signal as AbortSignal, response });
    return response.promise;
  }) as typeof fetch;
  const controller = startTaskFeed({
    onChange: (state) => states.push(state), transport, createEventSource: () => source,
    polling, now: () => clock.time, setTimer: clock.set, clearTimer: clock.clear,
  });
  const message = (data: unknown) => {
    const handler = source.onmessage as ((event: MessageEvent) => unknown) | null;
    handler?.(new MessageEvent("message", { data: typeof data === "string" ? data : JSON.stringify(data) }));
  };
  const open = () => { (source.onopen as (() => unknown) | null)?.(); };
  const error = () => { (source.onerror as (() => unknown) | null)?.(); };
  const respond = (index: number, payload: unknown, status = 200) => calls[index].response.resolve(
    new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } }),
  );
  return { clock, states, calls, source, controller, message, open, error, respond, state: () => states.at(-1)! };
}

test("safe mapper keeps real identities with unknown filename/date and finite progress", () => {
  assert.equal(taskFromBackend(null), null);
  assert.equal(taskFromBackend({ filename: "fixture.mp4" }), null);
  assert.equal(taskFromBackend(fixture(1, { profile_id: {} })), null);
  const row = taskFromBackend(fixture(1, { filename: null, created_ts: Infinity, created_at: null,
    download_progress: Infinity, upload_progress: -5, download_speed: null, ai_tags: ["fixture", null, {}] }))!;
  assert.equal(row.id, "fixture:-1001:1");
  assert.equal(row.filename, "文件名未知");
  assert.equal(row.createdAt, "");
  assert.equal(row.downloadProgress, 0);
  assert.equal(row.uploadProgress, 0);
  assert.equal(row.speedKb, 0);
  assert.deepEqual(row.aiTags, ["fixture"]);
});

test("dates accept seconds/milliseconds and legacy +08 text without a moving now fallback", () => {
  const expected = new Date(1795670400 * 1000).toISOString();
  assert.equal(backendDateToIso(null, 1795670400), expected);
  assert.equal(backendDateToIso(null, "1795670400"), expected);
  assert.equal(backendDateToIso(null, 1795670400000), expected);
  assert.equal(backendDateToIso("2026-11-26 08:00:00"), "2026-11-26T00:00:00.000Z");
  assert.equal(backendDateToIso("2026-11-26T00:00:00.000Z"), "2026-11-26T00:00:00.000Z");
  assert.equal(backendDateToIso(null, 0), "1970-01-01T00:00:00.000Z");
  for (const value of [null, undefined, Infinity, NaN, "bad", 1e100]) {
    assert.equal(backendDateToIso(null, value), "");
  }
  assert.equal(backendDateToIso({}, {}), "");
});

test("bad rows are isolated; a partial snapshot cannot delete last-good rows", () => {
  const old = [taskFromBackend(fixture(1))!, taskFromBackend(fixture(2))!];
  const partial = parseTaskSnapshot([fixture(1, { download_progress: "80" }), null, {}], old);
  assert.equal(partial.invalidRows, 2);
  assert.equal(partial.tasks.length, 2);
  assert.equal(partial.tasks[0].downloadProgress, 80);
  assert.equal(parseTaskSnapshot([null], old).accepted, false);
  assert.deepEqual(parseTaskSnapshot([null], old).tasks, old);
  assert.deepEqual(parseTaskSnapshot([], old).tasks, []);
  assert.equal(parseTaskSnapshot({ tasks: [] }, old).accepted, false);
});

test("original task phases, failure separation and all-account merging survive", () => {
  const expected = {
    pending: "pending", downloading: "downloading", analyzing: "syncing", waiting_upload: "syncing",
    uploading: "uploading", finalizing: "syncing", completed: "completed", paused: "paused",
    failed: "failed", upload_failed: "upload_failed",
  };
  for (const [phase, status] of Object.entries(expected)) {
    assert.equal(taskFromBackend(fixture(1, { phase, state: "running", status: "", upload_progress: "100" }))!.status, status);
  }
  const live = taskFromBackend(fixture(1, { created_ts: Infinity }))!;
  const other = taskFromBackend(fixture(1, { profile_id: "other", phase: "completed" }))!;
  const tasks = buildDashboardTasks([live], [other, { ...live, status: "completed" }]);
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].id, live.id);
  assert.equal(countDashboardStatuses(tasks).completed, 1);
});

test("SSE open without a message is loading; first GET displays real tasks independently", async (t) => {
  const h = harness(); t.after(() => h.controller.stop());
  h.open();
  assert.equal(h.state().connection, "connecting");
  assert.equal(h.state().hasSnapshot, false);
  assert.equal(h.state().loading, true);
  assert.deepEqual(h.calls.map((call) => call.url), ["/get_download_list?already_down=false", "/get_download_list?already_down=true"]);
  h.respond(0, [fixture()]); await flush();
  assert.equal(h.state().liveTasks.length, 1);
  assert.equal(h.state().hasSnapshot, false);
  h.respond(1, [fixture(2, { phase: "completed" })]); await flush();
  assert.equal(h.state().terminalTasks.length, 1);
  assert.equal(h.state().hasSnapshot, true);
  assert.equal(h.state().loading, false);
  assert.equal(h.state().readOnly, false);
  assert.match(h.state().sourceInfo, /JSON/);
});

test("history failure never blocks the independently settled active response", async (t) => {
  const h = harness(); t.after(() => h.controller.stop());
  h.respond(1, { error: "PRIVATE_ERROR_PROBE" }, 500); await flush();
  h.respond(0, [fixture()]); await flush();
  assert.equal(h.state().liveTasks.length, 1);
  assert.equal(h.state().terminalTasks.length, 0);
  assert.equal(h.state().hasSnapshot, false);
  assert.match(h.state().error, /历史任务/);
  assert.ok(!h.state().error.includes("PRIVATE_ERROR_PROBE"));
});

test("initial request failures do not certify an empty task list", async (t) => {
  const h = harness(); t.after(() => h.controller.stop());
  h.calls.forEach((call) => call.response.reject(new Error("PRIVATE_ERROR_PROBE")));
  await flush();
  assert.equal(h.state().hasSnapshot, false);
  assert.equal(h.state().readOnly, true);
  assert.ok(h.state().error);
  assert.ok(!h.state().error.includes("PRIVATE_ERROR_PROBE"));
});

test("valid SSE versions fence late GET data and errors for both lists", async (t) => {
  const h = harness(); t.after(() => h.controller.stop());
  h.message({ type: "update", tasks: [fixture(1, { download_progress: "80" })], history: [fixture(2, { phase: "completed" })] });
  h.respond(0, [fixture(1, { download_progress: "10" })]);
  h.respond(1, [], 500); await flush();
  assert.equal(h.state().liveTasks[0].downloadProgress, 80);
  assert.equal(h.state().terminalTasks.length, 1);
  assert.equal(h.state().connection, "connected");
  assert.equal(h.state().error, "");
});

test("5-second snapshot failures keep last-good rows; only successful empty responses clear them", async (t) => {
  const h = harness(); t.after(() => h.controller.stop());
  h.respond(0, [fixture()]); h.respond(1, [fixture(2, { phase: "completed" })]); await flush();
  h.clock.tick(5000);
  assert.equal(h.calls.length, 4);
  h.respond(2, {}, 500); h.respond(3, {}, 500); await flush();
  assert.equal(h.state().liveTasks.length, 1);
  assert.equal(h.state().terminalTasks.length, 1);
  assert.equal(h.state().readOnly, true);
  h.clock.tick(5000); h.respond(4, []); h.respond(5, []); await flush();
  assert.equal(h.state().liveTasks.length + h.state().terminalTasks.length, 0);
  assert.equal(h.state().hasSnapshot, true);
  assert.equal(h.state().readOnly, false);
  assert.equal(h.state().error, "");
});

test("malformed JSON and bad SSE rows preserve existing data and fixed diagnostics", async (t) => {
  const h = harness(); t.after(() => h.controller.stop());
  h.message({ type: "update", tasks: [fixture(1), fixture(2)], history: [] });
  h.message("PRIVATE_ERROR_PROBE not json");
  assert.equal(h.state().liveTasks.length, 2);
  assert.ok(!h.state().error.includes("PRIVATE_ERROR_PROBE"));
  h.message({ type: "update", tasks: [fixture(1, { download_progress: "90" }), null] });
  assert.equal(h.state().liveTasks.length, 2);
  assert.equal(h.state().liveTasks[0].downloadProgress, 90);
  h.message({ type: "update", tasks: [null] });
  assert.equal(h.state().liveTasks.length, 2);
  h.message({ type: "update", tasks: [], history: [] });
  assert.equal(h.state().liveTasks.length, 0);
  assert.equal(h.state().readOnly, false);
});

test("headers and response-body share the 10-second timeout; polling never overlaps a reader", async (t) => {
  const h = harness(); t.after(() => h.controller.stop());
  const body = deferred<unknown>();
  h.calls[0].response.resolve({ ok: true, status: 200, headers: new Headers({ "Content-Type": "application/json" }), json: () => body.promise } as Response);
  h.respond(1, []); await flush();
  h.clock.tick(5000); await flush();
  assert.equal(h.calls.filter((call) => call.url.endsWith("false")).length, 1);
  h.clock.tick(5000); await flush();
  assert.equal(h.calls[0].signal.aborted, true);
  assert.match(h.state().error, /活动任务.*超时/);
  body.resolve([fixture()]); await flush();
  assert.equal(h.state().liveTasks.length, 0);
  assert.equal(h.state().hasSnapshot, false);
});

test("unmount aborts requests, clears all timers, closes SSE and ignores late callbacks", async () => {
  const h = harness();
  h.controller.stop(); await flush();
  const count = h.states.length;
  assert.ok(h.calls.every((call) => call.signal.aborted));
  assert.equal(h.clock.timers.size, 0);
  assert.equal(h.source.closed, true);
  h.respond(0, [fixture()]); h.respond(1, []);
  h.open(); h.message({ type: "update", tasks: [fixture()], history: [] });
  h.clock.tick(60000); await flush();
  assert.equal(h.states.length, count);
  assert.equal(h.calls.length, 2);
});

test("JSON readers are gated to Tasks; SSE remains global and re-entry starts fresh requests", async (t) => {
  const h = harness(false); t.after(() => h.controller.stop());
  h.clock.tick(10000);
  assert.equal(h.calls.length, 0);
  h.message({ type: "update", tasks: [fixture(1)], history: [] });
  assert.equal(h.state().liveTasks.length, 1);
  h.controller.setPolling(true);
  assert.equal(h.calls.length, 2);
  h.controller.setPolling(false); await flush();
  assert.ok(h.calls.every((call) => call.signal.aborted));
  assert.equal(h.clock.timers.size, 0);
  assert.equal(h.source.closed, false);
  h.controller.setPolling(true);
  assert.equal(h.calls.length, 4);
  h.respond(0, [fixture(9)]); h.respond(1, []);
  h.respond(2, [fixture(2)]); h.respond(3, []); await flush();
  assert.equal(h.state().liveTasks[0].id, "fixture:-1001:2");
});

test("authenticated JSON empty snapshots certify empty; login HTML never does", async (t) => {
  const h = harness(); t.after(() => h.controller.stop());
  h.calls[0].response.resolve(new Response("PRIVATE_ERROR_PROBE", { headers: { "Content-Type": "text/html" } }));
  h.respond(1, []); await flush();
  assert.equal(h.state().hasSnapshot, false);
  assert.ok(!h.state().error.includes("PRIVATE_ERROR_PROBE"));
  h.clock.tick(5000); h.respond(2, []); h.respond(3, []); await flush();
  assert.equal(h.state().hasSnapshot, true);
  assert.equal(h.state().readOnly, false);
  assert.equal(h.state().liveTasks.length, 0);
});

test("successful deletion fences in-flight snapshots and does not resurrect the cached row", async (t) => {
  const h = harness(); t.after(() => h.controller.stop());
  h.message({ type: "update", tasks: [fixture()], history: [] });
  h.clock.tick(5000); // Initial readers are still in flight, so there are still only two.
  h.controller.removeTask("fixture:-1001:1");
  h.respond(0, [fixture()]); h.respond(1, []); await flush();
  assert.equal(h.state().liveTasks.length, 0);
});

test("healthy SSE remains usable when a later fallback GET fails", async (t) => {
  const h = harness(false); t.after(() => h.controller.stop());
  h.message({ type: "update", tasks: [fixture()], history: [] });
  h.controller.setPolling(true);
  h.respond(0, {}, 404); h.respond(1, {}, 404); await flush();
  assert.equal(h.state().liveTasks.length, 1);
  assert.equal(h.state().readOnly, false);
  assert.equal(h.state().error, "");
  h.clock.tick(20000); await flush();
  assert.equal(h.state().readOnly, true);
});

test("receiver conflict is a fixed notice, never a reflection of the upstream error", () => {
  const notice = botReceiverConflictNotice("Conflict: othergetUpdates PRIVATE_ERROR_PROBE");
  assert.match(notice, /其他实例/);
  assert.ok(!notice.includes("PRIVATE_ERROR_PROBE"));
  assert.equal(botReceiverConflictNotice("WebDAV HTTP 429"), "");
  assert.equal(botReceiverConflictNotice(null), "");
});
