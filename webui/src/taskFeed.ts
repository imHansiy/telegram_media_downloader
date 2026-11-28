import type { MediaType, SyncTask } from "./types";
import { backendProgress, statusFromBackendState } from "./taskModel";

export type TaskFeedConnection = "connecting" | "connected" | "reconnecting";
type ListName = "live" | "history";
type FeedSource = "sse" | "snapshot";
type Timer = unknown;
type EventSourceLike = Pick<EventSource, "onopen" | "onmessage" | "onerror" | "close">;

export interface TaskFeedState {
  liveTasks: SyncTask[];
  terminalTasks: SyncTask[];
  connection: TaskFeedConnection;
  loading: boolean;
  hasSnapshot: boolean;
  readOnly: boolean;
  error: string;
  sourceInfo: string;
  lastUpdate: number | null;
}

export function initialTaskFeedState(): TaskFeedState {
  return {
    liveTasks: [], terminalTasks: [], connection: "connecting", loading: true,
    hasSnapshot: false, readOnly: true, error: "",
    sourceInfo: "正在读取活动任务和历史快照", lastUpdate: null,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
const text = (value: unknown): string => typeof value === "string" ? value : "";
function identity(value: unknown): string {
  const result = typeof value === "string" ? value.trim()
    : typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "";
  // The task-control route uses colon-separated profile/chat/message identities.
  return result && !/[:\u0000-\u001f]/.test(result) ? result : "";
}

/** Unknown dates stay unknown, rather than becoming a new task on every tick. */
export function backendDateToIso(value: unknown, timestamp?: unknown): string {
  let milliseconds = NaN;
  if (typeof timestamp === "number" || (typeof timestamp === "string" && timestamp.trim())) {
    const number = Number(timestamp);
    if (Number.isFinite(number)) {
      milliseconds = Math.abs(number) >= 100_000_000_000 ? number : number * 1000;
    }
  }
  if (!Number.isFinite(milliseconds) && typeof value === "string") {
    let normalized = value.trim().replace(" ", "T");
    if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) normalized += "T00:00:00";
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(normalized)) {
      if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) normalized += "+08:00";
      milliseconds = Date.parse(normalized);
    }
  }
  if (!Number.isFinite(milliseconds)) return "";
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return "";
  return date.toISOString();
}

function humanBytes(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? Math.max(0, value) : 0;
  const match = text(value).trim().match(/^(\d+(?:\.\d+)?)\s*([a-zA-Z]+)?/);
  if (!match) return 0;
  const factors: Record<string, number> = {
    B: 1, KB: 1024, KIB: 1024, MB: 1024 ** 2, MIB: 1024 ** 2,
    GB: 1024 ** 3, GIB: 1024 ** 3, TB: 1024 ** 4, TIB: 1024 ** 4,
  };
  const bytes = Number(match[1]) * (factors[(match[2] || "B").toUpperCase()] || 1);
  return Number.isFinite(bytes) ? Math.max(0, Math.round(bytes)) : 0;
}
function mediaType(filename: string): MediaType {
  const extension = filename.split(".").pop()?.toLowerCase() || "";
  if (["jpg", "jpeg", "png", "gif", "webp", "heic"].includes(extension)) return "photo";
  if (["mp4", "mkv", "avi", "mov", "webm", "m4v"].includes(extension)) return "video";
  if (["mp3", "wav", "flac", "aac", "m4a", "ogg"].includes(extension)) return "audio";
  return extension === "opus" ? "voice" : "document";
}

/** A malformed row must not throw out all the other rows in a snapshot. */
export function taskFromBackend(value: unknown): SyncTask | null {
  const item = record(value);
  if (!item) return null;
  const chat = identity(item.chat), message = identity(item.id);
  const rawProfile = item.profile_id || item.profileId;
  const profile = identity(rawProfile);
  if (!chat || !message || (rawProfile != null && rawProfile !== "" && !profile)) return null;
  const filename = text(item.filename).trim() || "文件名未知";
  const status = statusFromBackendState({
    phase: text(item.phase), state: text(item.state), status: text(item.status),
    upload_progress: typeof item.upload_progress === "number" || typeof item.upload_progress === "string"
      ? item.upload_progress : undefined,
  });
  return {
    id: profile ? `${profile}:${chat}:${message}` : `${chat}:${message}`,
    profileId: profile || undefined, type: mediaType(filename), sourceId: chat, sourceName: chat,
    filename, sizeBytes: humanBytes(item.total_size),
    createdAt: backendDateToIso(item.created_at, item.created_ts),
    downloadProgress: backendProgress(item.download_progress, status === "completed"),
    uploadProgress: backendProgress(item.upload_progress, status === "completed"),
    status, phase: text(item.phase) || undefined, phaseLabel: text(item.phase_label) || undefined,
    aiStatus: text(item.ai_status) || undefined, aiSummary: text(item.ai_summary) || undefined,
    aiTags: Array.isArray(item.ai_tags) ? item.ai_tags.filter((tag): tag is string => typeof tag === "string") : undefined,
    speedKb: ["downloading", "uploading"].includes(status)
      ? Math.max(humanBytes(item.download_speed), humanBytes(item.upload_speed)) / 1024 : 0,
    remotePath: text(item.remote_path) || text(item.save_path), errorMsg: text(item.error) || undefined,
  };
}

export function parseTaskSnapshot(value: unknown, previous: SyncTask[] = []) {
  if (!Array.isArray(value)) return { accepted: false, tasks: previous, invalidRows: 0 };
  const valid: SyncTask[] = [];
  let invalidRows = 0;
  for (const item of value) {
    try {
      const task = taskFromBackend(item);
      if (task) valid.push(task); else invalidRows += 1;
    } catch { invalidRows += 1; }
  }
  if (value.length > 0 && valid.length === 0) return { accepted: false, tasks: previous, invalidRows };
  // A partial malformed snapshot is not evidence that an old row was deleted.
  const tasks = new Map<string, SyncTask>((invalidRows ? previous : []).map((task) => [task.id, task]));
  valid.forEach((task) => tasks.set(task.id, task));
  return { accepted: true, tasks: [...tasks.values()], invalidRows };
}

export function botReceiverConflictNotice(pollError: unknown): string {
  return typeof pollError === "string" && /conflict|other\s*getupdates|terminated.*getupdates/i.test(pollError)
    ? "Bot 接收存在争用：相同 Token 的其他实例正在轮询。当前下载继续运行，请检查重复实例。" : "";
}

interface TaskFeedOptions {
  onChange: (state: TaskFeedState) => void;
  transport?: typeof fetch;
  createEventSource?: (url: string) => EventSourceLike | null;
  pollIntervalMs?: number;
  requestTimeoutMs?: number;
  polling?: boolean;
  now?: () => number;
  setTimer?: (callback: () => void, milliseconds: number) => Timer;
  clearTimer?: (timer: Timer) => void;
}
export interface TaskFeedController {
  stop: () => void;
  refresh: () => void;
  removeTask: (id: string) => void;
  setPolling: (enabled: boolean) => void;
}
interface ListState {
  tasks: SyncTask[];
  loaded: boolean;
  version: number;
  updatedAt: number | null;
  source: FeedSource | null;
  error: string;
  controller: AbortController | null;
}
class SnapshotError extends Error {
  constructor(readonly kind: "timeout" | "auth" | "response" | "aborted") { super(kind); }
}

/** Two independent, bounded JSON readers; SSE versions fence off late responses. */
export function startTaskFeed(options: TaskFeedOptions): TaskFeedController {
  const transport = options.transport || fetch;
  const now = options.now || Date.now;
  const setTimer = options.setTimer || ((callback, milliseconds) => setTimeout(callback, milliseconds));
  const clearTimer = options.clearTimer || ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const interval = options.pollIntervalMs ?? 5000, timeout = options.requestTimeoutMs ?? 10000;
  const emptyList = (): ListState => ({ tasks: [], loaded: false, version: 0, updatedAt: null, source: null, error: "", controller: null });
  const lists: Record<ListName, ListState> = { live: emptyList(), history: emptyList() };
  let stopped = false, connection: TaskFeedConnection = "connecting", streamIssue = "";
  let polling = options.polling ?? true, pollGeneration = 0;
  let pollTimer: Timer | null = null, source: EventSourceLike | null = null;
  const label = (name: ListName) => name === "live" ? "活动任务" : "历史任务";
  const emit = () => {
    if (stopped) return;
    const values = Object.values(lists);
    const issues = values.map((list) => list.error).filter(Boolean);
    const stale = values.some((list) => list.updatedAt !== null && now() - list.updatedAt > interval + timeout);
    if (stale) issues.push("任务快照暂未更新，当前显示最后成功快照。");
    if (streamIssue) issues.push(streamIssue);
    const hasSnapshot = values.every((list) => list.loaded);
    const sources = new Set(values.map((list) => list.source).filter(Boolean));
    const sourceInfo = !sources.size ? "正在读取活动任务和历史快照"
      : sources.size > 1 ? "实时流与 JSON 快照共同更新 · 每5秒快照兜底"
      : sources.has("sse") ? "实时流更新 · 每5秒 JSON 快照兜底"
      : "JSON 快照更新 · 每5秒自动读取";
    const updates = values.map((list) => list.updatedAt).filter((value): value is number => value !== null);
    options.onChange({
      liveTasks: lists.live.tasks, terminalTasks: lists.history.tasks, connection,
      loading: !hasSnapshot && !values.some((list) => list.error), hasSnapshot,
      readOnly: !hasSnapshot || stale || values.some((list) => Boolean(list.error)),
      error: [...new Set(issues)].join(" "), sourceInfo,
      lastUpdate: updates.length ? Math.max(...updates) : null,
    });
  };
  const accept = (name: ListName, value: unknown, from: FeedSource): boolean => {
    const list = lists[name], parsed = parseTaskSnapshot(value, list.tasks);
    if (!parsed.accepted) {
      list.error = `${label(name)}快照格式异常，已保留最后成功记录。`;
      return false;
    }
    list.tasks = parsed.tasks;
    list.loaded = true;
    list.version += 1;
    list.updatedAt = now();
    list.source = from;
    list.error = parsed.invalidRows ? `${label(name)}部分条目格式异常，已隔离并保留此前记录。` : "";
    return true;
  };
  const request = async (name: ListName, controller: AbortController): Promise<unknown> => {
    let timer: Timer | null = null;
    let onAbort = () => undefined;
    const deadline = new Promise<never>((_, reject) => {
      onAbort = () => reject(new SnapshotError("aborted"));
      controller.signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimer(() => {
        reject(new SnapshotError("timeout"));
        controller.abort();
      }, timeout);
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await transport(`/get_download_list?already_down=${name === "history" ? "true" : "false"}`, {
            signal: controller.signal, cache: "no-store", credentials: "same-origin",
          });
          if (response.status === 401 || response.status === 403) throw new SnapshotError("auth");
          if (!response.ok || !/application\/json|\+json/i.test(response.headers.get("content-type") || "")) throw new SnapshotError("response");
          return await response.json();
        })(), deadline,
      ]);
    } finally {
      if (timer !== null) clearTimer(timer);
      controller.signal.removeEventListener("abort", onAbort);
    }
  };
  const poll = async (name: ListName) => {
    const list = lists[name];
    if (stopped || !polling || list.controller) return;
    const controller = new AbortController(), version = list.version, generation = pollGeneration;
    list.controller = controller;
    try {
      const snapshot = await request(name, controller);
      if (!stopped && polling && generation === pollGeneration && list.version === version) { accept(name, snapshot, "snapshot"); emit(); }
    } catch (error) {
      const freshStream = list.source === "sse" && list.updatedAt !== null && now() - list.updatedAt <= interval + timeout;
      if (!stopped && polling && generation === pollGeneration && list.version === version && !freshStream) {
        list.error = error instanceof SnapshotError && error.kind === "auth"
          ? `${label(name)}快照读取需要重新登录，当前保留最后成功记录。`
          : error instanceof SnapshotError && error.kind === "timeout"
            ? `${label(name)}快照读取超时，当前保留最后成功记录。`
            : `${label(name)}快照读取失败，当前保留最后成功记录。`;
        emit();
      }
    } finally { if (list.controller === controller) list.controller = null; }
  };
  const refresh = () => { if (!stopped && polling) { void poll("live"); void poll("history"); } };
  const schedule = () => {
    pollTimer = setTimer(() => {
      pollTimer = null;
      if (stopped || !polling) return;
      refresh(); emit(); schedule();
    }, interval);
  };
  const cancelPolling = () => {
    pollGeneration += 1;
    if (pollTimer !== null) { clearTimer(pollTimer); pollTimer = null; }
    for (const list of Object.values(lists)) { list.controller?.abort(); list.controller = null; }
  };
  emit();
  try {
    source = options.createEventSource ? options.createEventSource("/stream")
      : typeof EventSource === "undefined" ? null : new EventSource("/stream");
    if (source) {
      source.onopen = () => { if (!stopped) emit(); }; // An open transport is not a task snapshot.
      source.onmessage = (event) => {
        if (stopped) return;
        let payload: Record<string, unknown> | null;
        try { payload = record(JSON.parse(event.data)); }
        catch { streamIssue = "实时数据格式异常，正在使用 JSON 快照兜底。"; emit(); return; }
        if (!payload || payload.type !== "update") return;
        let accepted = false;
        if (Object.hasOwn(payload, "tasks")) accepted = accept("live", payload.tasks, "sse") || accepted;
        if (Object.hasOwn(payload, "history")) accepted = accept("history", payload.history, "sse") || accepted;
        if (accepted) { connection = "connected"; streamIssue = ""; }
        else streamIssue = "实时任务快照尚未有效读取，正在使用 JSON 快照兜底。";
        emit();
      };
      source.onerror = () => {
        if (!stopped) { connection = "reconnecting"; streamIssue = "实时流正在重连，任务由 JSON 快照兜底。"; emit(); }
      };
    }
  } catch { connection = "reconnecting"; streamIssue = "实时流暂未连接，任务由 JSON 快照兜底。"; emit(); }
  if (polling) { refresh(); schedule(); }
  return {
    refresh,
    setPolling(enabled) {
      if (stopped || polling === enabled) return;
      polling = enabled;
      cancelPolling();
      if (polling) { refresh(); schedule(); }
    },
    removeTask(id) {
      if (stopped) return;
      for (const list of Object.values(lists)) {
        list.tasks = list.tasks.filter((task) => task.id !== id);
        list.version += 1; // Fence a snapshot that started before the successful deletion.
      }
      emit();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      polling = false;
      cancelPolling();
      if (source) { source.onopen = source.onmessage = source.onerror = null; source.close(); }
    },
  };
}
