import type { SyncTask } from "./types";

/** Selection keys are the complete, profile-qualified task.id, never message IDs. */
export const TASK_BATCH_LIMIT = 200;
export const TASK_BATCH_CONCURRENCY = 2;
export type TaskBatchAction = "pause" | "resume" | "reset_upload" | "delete";
export type TaskSelectionScope = "page" | "filtered";
export type BatchTask = Pick<SyncTask, "id" | "filename" | "status">;

export interface TaskBatchAccess {
  readOnly: boolean;
  hasSnapshot: boolean;
  loading: boolean;
}

export function taskBatchWritable(access: TaskBatchAccess): boolean {
  return !access.readOnly && access.hasSnapshot && !access.loading;
}

export function isTaskBatchEligible(
  task: Pick<SyncTask, "status"> | null | undefined,
  action: TaskBatchAction,
): boolean {
  if (!task) return false;
  switch (action) {
    case "pause":
      return ["pending", "downloading", "uploading", "syncing"].includes(task.status);
    case "resume":
      return task.status === "paused";
    case "reset_upload":
      return task.status === "failed" || task.status === "upload_failed";
    case "delete":
      return true;
  }
}

export function requiresTaskBatchConfirmation(action: TaskBatchAction): boolean {
  return action === "reset_upload" || action === "delete";
}

function uniqueTaskIds(ids: Iterable<string>): string[] {
  return [...new Set(ids)].filter((id) => typeof id === "string" && id.length > 0);
}

export function pruneTaskSelection(
  selected: ReadonlySet<string>,
  tasks: readonly Pick<SyncTask, "id">[],
): Set<string> {
  const present = new Set(tasks.map((task) => task.id));
  return new Set(uniqueTaskIds(selected).filter((id) => present.has(id)).slice(0, TASK_BATCH_LIMIT));
}

/** Adds to the selection without dropping existing choices to make room. */
export function addTaskSelection(
  selected: ReadonlySet<string>,
  ids: Iterable<string>,
  tasks: readonly Pick<SyncTask, "id">[],
): Set<string> {
  const next = pruneTaskSelection(selected, tasks);
  const present = new Set(tasks.map((task) => task.id));
  for (const id of ids) {
    if (next.size >= TASK_BATCH_LIMIT) break;
    if (present.has(id)) next.add(id);
  }
  return next;
}

/** The filtered scope crosses pagination, but no selection range exceeds 200. */
export function taskSelectionRange(
  filteredTasks: readonly Pick<SyncTask, "id">[],
  scope: TaskSelectionScope,
  page = 1,
  pageSize = 15,
): string[] {
  const size = Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) || 1 : 15;
  const pages = Math.max(1, Math.ceil(filteredTasks.length / size));
  const currentPage = Number.isFinite(page) ? Math.min(pages, Math.max(1, Math.floor(page))) : 1;
  const range = scope === "page"
    ? filteredTasks.slice((currentPage - 1) * size, currentPage * size)
    : filteredTasks;
  return uniqueTaskIds(range.map((task) => task.id)).slice(0, TASK_BATCH_LIMIT);
}

/** Only task labels are shortened; protocol IDs and callback arguments stay exact. */
export function taskBatchDisplayName(value: string): string {
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  return clean ? clean.length > 160 ? `${clean.slice(0, 160)}…` : clean : "文件名未知";
}

export interface TaskBatchCandidate {
  id: string;
  filename: string;
  eligible: boolean;
  message: string;
}

export function planTaskBatch(
  ids: Iterable<string>,
  tasks: readonly BatchTask[],
  action: TaskBatchAction,
): TaskBatchCandidate[] {
  const current = new Map(tasks.map((task) => [task.id, task]));
  return uniqueTaskIds(ids).slice(0, TASK_BATCH_LIMIT).map((id) => {
    const task = current.get(id);
    const eligible = isTaskBatchEligible(task, action);
    return {
      id,
      filename: task ? taskBatchDisplayName(task.filename) : "任务已从列表移除",
      eligible,
      message: !task ? "任务已移除，跳过。" : eligible ? "将执行" : "当前状态不适用，跳过。",
    };
  });
}

export type TaskBatchOutcome = "success" | "failed" | "skipped" | "unstarted";
export type TaskBatchReason = "request_failed" | "not_applicable" | "missing"
  | "stopped" | "read_only" | "confirmation_required";
export interface TaskBatchItem {
  id: string;
  filename: string;
  outcome: TaskBatchOutcome;
  reason?: TaskBatchReason;
  message: string;
}
export interface TaskBatchProgress {
  action: TaskBatchAction;
  total: number;
  done: number;
  active: number;
  succeeded: number;
  failed: number;
  skipped: number;
  unstarted: number;
  finished: boolean;
  stopped: boolean;
  allSucceeded: boolean;
  items: TaskBatchItem[];
}
export interface TaskBatchCallbacks {
  onPauseTask: (id: string) => Promise<void> | void;
  onResumeTask: (id: string) => Promise<void> | void;
  onResetUpload: (id: string) => Promise<void> | void;
  onDeleteTask: (id: string, deleteRemote: boolean) => Promise<void> | void;
}
export interface TaskBatchOptions {
  ids: Iterable<string>;
  action: TaskBatchAction;
  getTasks: () => readonly BatchTask[];
  getAccess: () => TaskBatchAccess;
  callbacks: TaskBatchCallbacks;
  confirmed?: boolean;
  deleteRemote?: boolean;
  shouldStop?: () => boolean;
  onProgress?: (progress: TaskBatchProgress) => void;
}

/** Unknown server errors are not echoed, stringified or automatically retried. */
export function taskBatchError(reason: unknown): string {
  if (reason instanceof Error && reason.name === "TypeError") {
    return "连接异常，结果尚未确认；请核对最新任务状态后再操作。";
  }
  if (reason instanceof Error && (reason.name === "AbortError" || reason.name === "TimeoutError")) {
    return "请求中断或超时，结果尚未确认；请核对最新任务状态后再操作。";
  }
  return "操作失败或结果尚未确认；请核对最新任务状态后再操作。";
}

/**
 * A finite, one-shot executor with two workers. It dispatches only supplied
 * callbacks, rechecks the live task/access readers before each start, and never
 * aborts, retries, changes task data or rolls back an already issued request.
 */
export async function executeTaskBatch(options: TaskBatchOptions): Promise<TaskBatchProgress> {
  const ids = uniqueTaskIds(options.ids).slice(0, TASK_BATCH_LIMIT);
  const initialNames = new Map(options.getTasks().map((task) => [task.id, taskBatchDisplayName(task.filename)]));
  const outcomes: (TaskBatchItem | undefined)[] = new Array(ids.length);
  let cursor = 0;
  let active = 0;
  let finished = false;
  let stopped = false;
  let blocked: "read_only" | "confirmation_required" | undefined;
  const snapshot = (): TaskBatchProgress => {
    const items = outcomes.filter((item): item is TaskBatchItem => Boolean(item)).map((item) => ({ ...item }));
    const succeeded = items.filter((item) => item.outcome === "success").length;
    const failed = items.filter((item) => item.outcome === "failed").length;
    const skipped = items.filter((item) => item.outcome === "skipped").length;
    const unstarted = items.filter((item) => item.outcome === "unstarted").length;
    return {
      action: options.action, total: ids.length, done: succeeded + failed + skipped,
      active, succeeded, failed, skipped, unstarted, finished, stopped,
      allSucceeded: finished && ids.length > 0 && succeeded === ids.length,
      items,
    };
  };
  const publish = () => {
    // A rendering observer cannot change the result of an issued operation.
    try { options.onProgress?.(snapshot()); } catch { /* Observer-only failure. */ }
  };
  const record = (index: number, outcome: TaskBatchOutcome, message: string, reason?: TaskBatchReason) => {
    outcomes[index] = {
      id: ids[index], filename: initialNames.get(ids[index]) || "任务已从列表移除",
      outcome, message, ...(reason ? { reason } : {}),
    };
  };
  const worker = async () => {
    while (cursor < ids.length) {
      if (blocked) break;
      if (stopped || options.shouldStop?.()) { stopped = true; break; }
      if (!taskBatchWritable(options.getAccess())) { blocked = "read_only"; break; }
      const index = cursor++;
      // The frozen selection is not a frozen status snapshot.
      const task = options.getTasks().find((candidate) => candidate.id === ids[index]);
      if (!task) {
        record(index, "skipped", "任务已从最新列表移除，已跳过。", "missing");
        publish();
        continue;
      }
      if (!isTaskBatchEligible(task, options.action)) {
        record(index, "skipped", "当前任务状态不适用，已跳过。", "not_applicable");
        publish();
        continue;
      }
      active += 1;
      try {
        let request: Promise<void> | void;
        switch (options.action) {
          case "pause": request = options.callbacks.onPauseTask(task.id); break;
          case "resume": request = options.callbacks.onResumeTask(task.id); break;
          case "reset_upload": request = options.callbacks.onResetUpload(task.id); break;
          case "delete": request = options.callbacks.onDeleteTask(task.id, options.deleteRemote === true); break;
        }
        // Publish active only after the callback has actually issued its request.
        publish();
        await request;
        record(index, "success", "已完成。");
      } catch (reason) {
        record(index, "failed", taskBatchError(reason), "request_failed");
      } finally {
        active -= 1;
        publish();
      }
    }
  };
  publish();
  if (requiresTaskBatchConfirmation(options.action) && options.confirmed !== true) {
    blocked = "confirmation_required";
  } else {
    await Promise.all(Array.from({ length: Math.min(TASK_BATCH_CONCURRENCY, ids.length) }, worker));
  }
  // Do not mark stopped work as successful or as a cancelled/rolled-back request.
  for (let index = 0; index < ids.length; index++) {
    if (outcomes[index]) continue;
    const reason = stopped ? "stopped" : blocked || "stopped";
    record(index, "unstarted", reason === "read_only"
      ? "任务快照现为只读或尚未就绪，未发送请求。"
      : reason === "confirmation_required"
        ? "尚未确认，未发送请求。"
        : "已停止后续，未发送请求。", reason);
  }
  finished = true;
  publish();
  return snapshot();
}

/** Successes are removed, while failures/skips/unstarted choices remain for review. */
export function selectionAfterTaskBatch(
  selected: ReadonlySet<string>,
  tasks: readonly Pick<SyncTask, "id">[],
  result: TaskBatchProgress,
): Set<string> {
  const next = pruneTaskSelection(selected, tasks);
  result.items.forEach((item) => { if (item.outcome === "success") next.delete(item.id); });
  return next;
}
