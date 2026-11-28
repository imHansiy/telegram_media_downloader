import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileText,
  HelpCircle,
  Image,
  Loader2,
  Music,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  Video,
} from "lucide-react";
import { SyncTask } from "../types";
import { formatSize } from "../library/model";
import { buildWebdavResourceUrl, isPdfFile } from "../webdavPreview";
import { Modal } from "./ui/Modal";
import {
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
  type TaskBatchAction,
  type TaskBatchCallbacks,
  type TaskBatchProgress,
  type TaskSelectionScope,
} from "../taskBatch";

type SingleConfirmation = { task: SyncTask; action: "delete" | "reset" };
type BatchConfirmation = {
  action: "reset_upload" | "delete";
  ids: string[];
  deleteRemote: boolean;
};
const batchLabels: Record<TaskBatchAction, string> = {
  pause: "批量暂停",
  resume: "批量继续",
  reset_upload: "批量重试失败",
  delete: "批量删除任务",
};
function matchesTaskFilter(task: SyncTask, query: string, filter: string): boolean {
  const matches = [task.filename, task.sourceName, task.sourceId]
    .join(" ").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  return matches && (filter === "all" || (filter === "syncing"
    ? transferring(task) : filter === "failed" ? failed(task) : task.status === filter));
}

interface TaskTableProps {
  tasks: SyncTask[];
  loading?: boolean;
  hasSnapshot?: boolean;
  readOnly?: boolean;
  loadError?: string;
  sourceInfo?: string;
  lastUpdate?: number | null;
  receiverNotice?: string;
  onRetryLoad?: () => void;
  onPauseTask: (id: string) => Promise<void> | void;
  onResumeTask: (id: string) => Promise<void> | void;
  onResetUpload: (id: string) => Promise<void> | void;
  onDeleteTask: (id: string, deleteRemote: boolean) => Promise<void>;
  onOpenAccounts: () => void;
}
const labels: Record<SyncTask["status"], string> = {
  pending: "等待中",
  downloading: "下载中",
  uploading: "上传中",
  syncing: "处理中",
  completed: "已完成",
  paused: "已暂停",
  failed: "下载失败",
  upload_failed: "上传失败",
};
const transferring = (task: SyncTask) =>
  ["downloading", "uploading", "syncing"].includes(task.status);
const failed = (task: SyncTask) =>
  ["failed", "upload_failed"].includes(task.status);
const speedLabel = (speed: number) =>
  speed >= 1024
    ? `${(speed / 1024).toFixed(1)} MB/s`
    : `${Math.max(0, speed).toFixed(0)} KB/s`;
function Progress({
  value,
  label,
  upload = false,
  statusText,
}: {
  value: number;
  label: string;
  upload?: boolean;
  statusText?: string;
}) {
  const progress = Number.isFinite(value)
    ? Math.max(0, Math.min(100, value))
    : 0;
  return (
    <div className={`transfer-progress ${upload ? "upload" : ""}`}>
      <span>
        {upload ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
        {label}
        <b>{statusText || `${Math.round(progress)}%`}</b>
      </span>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(progress)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={statusText || `${Math.round(progress)}%`}
      >
        <i style={{ width: `${progress}%` }} />
      </div>
    </div>
  );
}

export function TaskTable({
  tasks,
  loading = false,
  hasSnapshot = true,
  readOnly = false,
  loadError = "",
  receiverNotice = "",
  onRetryLoad,
  onPauseTask,
  onResumeTask,
  onResetUpload,
  onDeleteTask,
  onOpenAccounts,
}: TaskTableProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [expanded, setExpanded] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [help, setHelp] = useState(false);
  const [preview, setPreview] = useState<SyncTask | null>(null);
  const [confirm, setConfirm] = useState<SingleConfirmation | null>(null);
  const confirmRef = useRef<SingleConfirmation | null>(null);
  const [confirmError, setConfirmError] = useState("");
  const [selectionMode, setSelectionMode] = useState(false);
  const selectionRef = useRef(new Set<string>());
  const [selection, setSelection] = useState(selectionRef.current);
  const [selectionNotice, setSelectionNotice] = useState("");
  const [batchConfirm, setBatchConfirm] = useState<BatchConfirmation | null>(null);
  const batchConfirmRef = useRef<BatchConfirmation | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchResult, setBatchResult] = useState<TaskBatchProgress | null>(null);
  const [stopRequested, setStopRequested] = useState(false);
  const stopRef = useRef(false);
  const mounted = useRef(true);
  const listScroll = useRef<HTMLDivElement>(null);
  // A synchronous lock protects the interval before React renders disabled buttons.
  const operationRef = useRef<"single" | "single-confirm" | "batch" | "batch-confirm" | null>(null);
  const tasksRef = useRef(tasks);
  const accessRef = useRef({ readOnly, hasSnapshot, loading });
  const batchAccessLost = useRef(false);
  const callbacksRef = useRef<TaskBatchCallbacks>({ onPauseTask, onResumeTask, onResetUpload, onDeleteTask });
  tasksRef.current = tasks;
  accessRef.current = { readOnly, hasSnapshot, loading };
  if (operationRef.current === "batch" && !taskBatchWritable(accessRef.current)) batchAccessLost.current = true;
  callbacksRef.current = { onPauseTask, onResumeTask, onResetUpload, onDeleteTask };
  const executionFrozen = !!busy || batchRunning;
  const actionsDisabled = !taskBatchWritable(accessRef.current) || executionFrozen || !!confirm || !!batchConfirm;
  const writeSelection = (next: Set<string>) => { selectionRef.current = next; setSelection(next); };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; stopRef.current = true; };
  }, []);
  useEffect(() => {
    const next = pruneTaskSelection(selectionRef.current, tasksRef.current);
    if (next.size !== selectionRef.current.size || [...next].some((id) => !selectionRef.current.has(id))) {
      writeSelection(next);
    }
  }, [tasks]);
  const selected = useMemo(() => pruneTaskSelection(selection, tasks), [selection, tasks]);
  const counts = {
    all: tasks.length,
    syncing: tasks.filter(transferring).length,
    pending: tasks.filter((task) => task.status === "pending").length,
    failed: tasks.filter(failed).length,
    completed: tasks.filter((task) => task.status === "completed").length,
    paused: tasks.filter((task) => task.status === "paused").length,
  };
  const filtered = useMemo(() => tasks.filter((task) => matchesTaskFilter(task, query, filter)), [tasks, query, filter]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pages);
  const visibleTasks = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const viewRef = useRef({ query, filter, page: currentPage, pageSize });
  viewRef.current = { query, filter, page: currentPage, pageSize };
  const eligibleCounts = {
    pause: tasks.filter((task) => selected.has(task.id) && isTaskBatchEligible(task, "pause")).length,
    resume: tasks.filter((task) => selected.has(task.id) && isTaskBatchEligible(task, "resume")).length,
    reset_upload: tasks.filter((task) => selected.has(task.id) && isTaskBatchEligible(task, "reset_upload")).length,
    delete: selected.size,
  };
  const batchPlan = batchConfirm ? planTaskBatch(batchConfirm.ids, tasks, batchConfirm.action) : [];
  const plannedEligible = batchPlan.filter((item) => item.eligible).length;
  useEffect(() => setPage(1), [query, filter, pageSize]);

  const toggleSelectionMode = () => {
    if (operationRef.current || !taskBatchWritable(accessRef.current)) return;
    if (!selectionMode && listScroll.current) listScroll.current.scrollTop = 0;
    setSelectionMode(!selectionMode);
    setSelectionNotice("");
  };
  const selectRange = (scope: TaskSelectionScope) => {
    if (operationRef.current || !taskBatchWritable(accessRef.current)) return;
    const view = viewRef.current;
    const latestFiltered = tasksRef.current.filter((task) => matchesTaskFilter(task, view.query, view.filter));
    const ids = taskSelectionRange(latestFiltered, scope, view.page, view.pageSize);
    const before = pruneTaskSelection(selectionRef.current, tasksRef.current);
    const next = addTaskSelection(before, ids, tasksRef.current);
    const requested = new Set([...before, ...ids]).size;
    const matches = scope === "filtered" ? new Set(latestFiltered.map((task) => task.id)).size : ids.length;
    writeSelection(next);
    setSelectionNotice(matches > ids.length || requested > TASK_BATCH_LIMIT
      ? `${scope === "filtered" ? `筛选结果 ${matches} 个；` : ""}已选 ${next.size} 个，最多选择 ${TASK_BATCH_LIMIT} 个；已有选择保留，其余未选中。`
      : "");
  };
  const selectTask = (id: string, checked: boolean) => {
    if (operationRef.current || !taskBatchWritable(accessRef.current)) return;
    const before = pruneTaskSelection(selectionRef.current, tasksRef.current);
    const next = checked ? addTaskSelection(before, [id], tasksRef.current) : new Set(before);
    if (!checked) next.delete(id);
    writeSelection(next);
    setSelectionNotice(checked && !next.has(id)
      ? `最多选择 ${TASK_BATCH_LIMIT} 个任务；请先取消部分选择。` : "");
  };
  const clearSelection = () => {
    if (operationRef.current || !taskBatchWritable(accessRef.current)) return;
    writeSelection(new Set());
    setSelectionNotice("");
  };
  const runAction = async (id: string, action: "pause" | "resume") => {
    if (operationRef.current || !taskBatchWritable(accessRef.current)) return;
    const task = tasksRef.current.find((candidate) => candidate.id === id);
    if (!isTaskBatchEligible(task, action)) { setError("任务状态已变化，请核对最新列表后再操作。"); return; }
    operationRef.current = "single";
    setBusy(id);
    setError("");
    try {
      if (action === "pause") await callbacksRef.current.onPauseTask(id);
      else await callbacksRef.current.onResumeTask(id);
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : "操作失败，请重试。");
    } finally {
      operationRef.current = null;
      if (mounted.current) setBusy("");
    }
  };
  const closeSingleConfirm = () => {
    if (operationRef.current !== "single-confirm") return;
    operationRef.current = null;
    confirmRef.current = null;
    setConfirm(null);
  };
  const confirmAction = async (deleteRemote = false) => {
    const pending = confirmRef.current;
    if (!pending || operationRef.current !== "single-confirm" || !taskBatchWritable(accessRef.current)) return;
    const task = tasksRef.current.find((candidate) => candidate.id === pending.task.id);
    if (!isTaskBatchEligible(task, pending.action === "reset" ? "reset_upload" : "delete")) {
      setConfirmError("任务已移除或状态已变化，请取消并核对最新列表。"); return;
    }
    operationRef.current = "single";
    setBusy(pending.task.id);
    setConfirmError("");
    try {
      if (pending.action === "reset") await callbacksRef.current.onResetUpload(pending.task.id);
      else await callbacksRef.current.onDeleteTask(pending.task.id, deleteRemote);
      confirmRef.current = null;
      if (mounted.current) setConfirm(null);
    } catch (reason) {
      if (mounted.current) setConfirmError(reason instanceof Error ? reason.message : "操作失败，请重试。");
    } finally {
      operationRef.current = confirmRef.current ? "single-confirm" : null;
      if (mounted.current) setBusy("");
    }
  };
  const ask = (task: SyncTask, action: "delete" | "reset") => {
    if (operationRef.current || !taskBatchWritable(accessRef.current)) return;
    const latest = tasksRef.current.find((candidate) => candidate.id === task.id);
    if (!latest || !isTaskBatchEligible(latest, action === "reset" ? "reset_upload" : "delete")) return;
    operationRef.current = "single-confirm";
    confirmRef.current = { task: latest, action };
    setConfirmError("");
    setConfirm(confirmRef.current);
  };
  const closeBatchConfirm = () => {
    if (operationRef.current !== "batch-confirm") return;
    operationRef.current = null;
    batchConfirmRef.current = null;
    setBatchConfirm(null);
  };
  const runBatch = async (action: TaskBatchAction, ids: string[], deleteRemote = false, confirmed = false) => {
    const expectedLock = requiresTaskBatchConfirmation(action) ? "batch-confirm" : null;
    if (operationRef.current !== expectedLock || !taskBatchWritable(accessRef.current) || !ids.length) return;
    if (requiresTaskBatchConfirmation(action) && !confirmed) return;
    operationRef.current = "batch";
    batchAccessLost.current = false;
    stopRef.current = false;
    setStopRequested(false);
    setBatchRunning(true);
    setBatchResult(null);
    setError("");
    setSelectionNotice("");
    batchConfirmRef.current = null;
    setBatchConfirm(null);
    if (listScroll.current) listScroll.current.scrollTop = 0;
    try {
      const result = await executeTaskBatch({
        ids: [...ids], action, confirmed, deleteRemote,
        getTasks: () => tasksRef.current,
        getAccess: () => batchAccessLost.current ? { ...accessRef.current, readOnly: true } : accessRef.current,
        shouldStop: () => stopRef.current || !mounted.current,
        callbacks: {
          onPauseTask: (id) => callbacksRef.current.onPauseTask(id),
          onResumeTask: (id) => callbacksRef.current.onResumeTask(id),
          onResetUpload: (id) => callbacksRef.current.onResetUpload(id),
          onDeleteTask: (id, remote) => callbacksRef.current.onDeleteTask(id, remote),
        },
        onProgress: (progress) => { if (mounted.current) setBatchResult(progress); },
      });
      if (mounted.current) writeSelection(selectionAfterTaskBatch(selectionRef.current, tasksRef.current, result));
    } catch (reason) {
      if (mounted.current) setError(taskBatchError(reason));
    } finally {
      operationRef.current = null;
      if (mounted.current) setBatchRunning(false);
    }
  };
  const requestBatch = (action: TaskBatchAction) => {
    if (operationRef.current || !selectionMode || !taskBatchWritable(accessRef.current)) return;
    const next = pruneTaskSelection(selectionRef.current, tasksRef.current);
    writeSelection(next);
    const ids = [...next];
    if (!ids.length || !planTaskBatch(ids, tasksRef.current, action).some((item) => item.eligible)) return;
    if (action === "reset_upload" || action === "delete") {
      operationRef.current = "batch-confirm";
      batchConfirmRef.current = { action, ids, deleteRemote: false };
      setBatchConfirm(batchConfirmRef.current);
    } else {
      void runBatch(action, ids);
    }
  };
  const confirmBatch = () => {
    const pending = batchConfirmRef.current;
    if (!pending || operationRef.current !== "batch-confirm") return;
    void runBatch(pending.action, pending.ids, pending.deleteRemote, true);
  };
  const stopBatch = () => {
    if (operationRef.current !== "batch" || !taskBatchWritable(accessRef.current)) return;
    stopRef.current = true;
    setStopRequested(true);
  };

  return (
    <div className={`task-workspace ${selectionMode ? "task-selection-mode" : ""}`}>
      <header className="workspace-page-header">
        <div className="page-heading">
          <div>
            <div className="eyebrow">同步工作流</div>
            <h1>传输任务</h1>
            <p>从 Telegram 下载到本地，再同步到云盘。</p>
          </div>
          <div className="button-row task-heading-actions">
            <button
              type="button"
              className={`button ${selectionMode ? "primary" : ""}`}
              aria-label="批量操作"
              aria-pressed={selectionMode}
              disabled={actionsDisabled}
              onClick={toggleSelectionMode}
            >
              <Check size={17} />
              批量操作
            </button>
            <button className="button" disabled={executionFrozen} onClick={() => setHelp(true)}>
              <HelpCircle size={18} />
              如何添加任务
            </button>
          </div>
        </div>
        <div className="task-overview">
          {[
            ["syncing", "进行中", Activity],
            ["pending", "等待中", Loader2],
            ["failed", "需要处理", AlertCircle],
            ["completed", "已完成", Check],
          ].map(([id, label, Icon]: any[]) => (
            <button
              key={id}
              className={`task-stat ${id} ${filter === id ? "active" : ""}`}
              onClick={() => setFilter(filter === id ? "all" : id)}
              aria-pressed={filter === id}
              disabled={executionFrozen}
            >
              <Icon size={20} />
              <span>{label}</span>
              <strong>{counts[id as keyof typeof counts]}</strong>
            </button>
          ))}
          <div className="transfer-speed">
            <span>总传输速度</span>
            <strong>
              {speedLabel(
                tasks
                  .filter(transferring)
                  .reduce((sum, task) => sum + task.speedKb, 0),
              )}
            </strong>
          </div>
        </div>
      </header>
      {loading && (
        <div className="notice" role="status">正在读取传输任务…</div>
      )}
      {loadError && readOnly && !loading && (
        <div className="notice error" role="alert">
          {loadError}
          {onRetryLoad && <button className="text-button" disabled={executionFrozen} onClick={onRetryLoad}>重新读取</button>}
        </div>
      )}
      {receiverNotice && (
        <details className="task-connection-diagnostics">
          <summary>机器人连接诊断</summary>
          <div className="notice">{receiverNotice}</div>
        </details>
      )}
      <div className="task-toolbar">
        <div className="filter-tabs" aria-label="任务状态筛选">
          {[
            ["all", "全部"],
            ["syncing", "进行中"],
            ["pending", "等待"],
            ["paused", "暂停"],
            ["completed", "完成"],
            ["failed", "失败"],
          ].map(([id, label]) => (
            <button
              key={id}
              id={`tab-filter-${id}`}
              aria-pressed={filter === id}
              disabled={executionFrozen}
              onClick={() => setFilter(id)}
            >
              {label}
              <span>{counts[id as keyof typeof counts]}</span>
            </button>
          ))}
        </div>
        <label className="search-field">
          <Search size={18} />
          <input
            id="search-tasks-input"
            aria-label="搜索任务"
            disabled={executionFrozen}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索文件或来源…"
          />
        </label>
      </div>
      {error && (
        <div className="notice error" role="alert">
          {error}
          <button className="text-button" disabled={executionFrozen} onClick={() => setError("")}>
            关闭
          </button>
        </div>
      )}
      <div className="task-list-scroll" ref={listScroll}>
        {selectionMode && (
          <section className="task-bulk-panel" aria-label="批量任务操作">
            <div className="task-bulk-selection">
              <strong>已选 {selected.size} 个任务</strong>
              <div className="button-row">
                <button type="button" className="button" data-bulk-select="page"
                  disabled={actionsDisabled || !visibleTasks.length} onClick={() => selectRange("page")}>
                  选本页
                </button>
                <button type="button" className="button" data-bulk-select="filtered"
                  disabled={actionsDisabled || !filtered.length} onClick={() => selectRange("filtered")}>
                  选筛选结果<span className="task-bulk-count">最多 {TASK_BATCH_LIMIT}</span>
                </button>
                <button type="button" className="button quiet" data-bulk-select="clear"
                  disabled={actionsDisabled || !selected.size} onClick={clearSelection}>
                  清选择
                </button>
              </div>
            </div>
            {selectionNotice && <p role="status" className="task-bulk-hint">{selectionNotice}</p>}
            <div className="button-row task-bulk-actions">
              {([
                ["pause", Pause], ["resume", Play], ["reset_upload", RotateCcw], ["delete", Trash2],
              ] as const).map(([action, Icon]) => (
                <button key={action} type="button"
                  className={`button ${action === "delete" ? "danger" : ""}`}
                  data-bulk-action={action} aria-label={batchLabels[action]}
                  disabled={actionsDisabled || !selected.size || eligibleCounts[action] === 0}
                  onClick={() => requestBatch(action)}>
                  <Icon size={16} />{batchLabels[action]}
                  <span className="task-bulk-count" aria-hidden="true">{eligibleCounts[action]}</span>
                </button>
              ))}
            </div>
            <p className="task-bulk-hint">按钮数字为当前适用数量；不适用任务将跳过。每次最多 {TASK_BATCH_LIMIT} 个，最多同时处理 2 个。</p>
            {batchResult && (
              <section role="status" aria-live="polite" data-bulk-progress
                className={`task-bulk-progress ${batchResult.allSucceeded ? "task-bulk-success" : ""}`}>
                <div className="task-bulk-progress-heading">
                  <strong>{batchLabels[batchResult.action]}{batchRunning
                    ? "处理中" : batchResult.allSucceeded ? "全部成功" : "处理结束"}</strong>
                  {batchRunning && <button type="button" className="button" data-bulk-stop
                    disabled={stopRequested || !taskBatchWritable(accessRef.current)} onClick={stopBatch}>
                    {stopRequested ? "已停止后续" : "停止后续"}
                  </button>}
                </div>
                <p>已处理 {batchResult.done} / {batchResult.total} · 成功 {batchResult.succeeded} · 失败 {batchResult.failed} · 跳过 {batchResult.skipped}
                  {batchResult.unstarted > 0 && ` · 未执行 ${batchResult.unstarted}`}
                  {batchRunning && ` · 处理中 ${batchResult.active}`}
                </p>
                {stopRequested && <p className="task-bulk-hint">仅停止尚未启动的项；已发出的请求继续等待结果，不取消也不回滚。</p>}
                {!batchRunning && !batchResult.allSucceeded && <p className="task-bulk-hint">失败、跳过和未执行项仍保持选择；请核对最新任务状态后再决定操作，不会自动重试。</p>}
                {batchResult.items.some((item) => item.outcome !== "success") && (
                  <div className="task-bulk-results">
                    {batchResult.failed > 0 && <ul data-bulk-failures aria-label="批量失败任务">
                      {batchResult.items.filter((item) => item.outcome === "failed").map((item) => (
                        <li key={item.id}><strong>{item.filename}</strong><small>{taskBatchDisplayName(item.id)}</small><span>失败：{item.message}</span></li>
                      ))}
                    </ul>}
                    {batchResult.items.some((item) => item.outcome === "skipped" || item.outcome === "unstarted") &&
                      <ul aria-label="批量跳过和未执行任务">
                        {batchResult.items.filter((item) => item.outcome === "skipped" || item.outcome === "unstarted").map((item) => (
                          <li key={item.id}><strong>{item.filename}</strong><small>{taskBatchDisplayName(item.id)}</small><span>{item.outcome === "skipped" ? "跳过" : "未执行"}：{item.message}</span></li>
                        ))}
                      </ul>}
                  </div>
                )}
              </section>
            )}
          </section>
        )}
        <div className="task-column-head" aria-hidden="true">
          <span>文件 / 来源</span>
          <span>传输进度</span>
          <span>速度</span>
          <span>状态</span>
          <span>操作</span>
        </div>
        <section aria-label="任务列表" className="task-list">
          {visibleTasks.map((task) => {
              const Icon = {
                photo: Image,
                video: Video,
                document: FileText,
                audio: Music,
                voice: Music,
              }[task.type];
              const previewable =
                task.status === "completed" && Boolean(task.remotePath?.trim());
              return (
                <article
                  key={task.id}
                  id={`task-row-${task.id}`}
                  className={`task-record ${failed(task) ? "task-failed" : ""} ${selectionMode && selected.has(task.id) ? "task-selected" : ""}`}
                  aria-label={task.filename}
                >
                  <div className="task-row">
                    <div className="task-file">
                      {selectionMode && <label className="task-selection-control">
                        <input type="checkbox" data-task-selection-id={task.id}
                          aria-label={`选择任务${task.filename}`} checked={selected.has(task.id)}
                          disabled={actionsDisabled || (!selected.has(task.id) && selected.size >= TASK_BATCH_LIMIT)}
                          onChange={(event) => selectTask(task.id, event.target.checked)} />
                      </label>}
                      <span className={`resource-icon kind-${task.type}`}>
                        <Icon size={22} />
                      </span>
                      <div>
                        <button
                          className="task-name"
                          title={task.filename}
                          aria-expanded={expanded === task.id}
                          disabled={executionFrozen}
                          onClick={() =>
                            setExpanded(expanded === task.id ? "" : task.id)
                          }
                        >
                          <span>{task.filename}</span>
                          <ChevronDown size={15} />
                        </button>
                        <p className="resource-meta">
                          <span title={task.sourceName || task.sourceId}>
                            {task.sourceName || task.sourceId || "来源未知"}
                          </span>
                          <span>{formatSize(task.sizeBytes)}</span>
                        </p>
                      </div>
                    </div>
                    <div className="task-progress">
                      <Progress
                        label="下载"
                        value={
                          task.status === "completed"
                            ? 100
                            : task.downloadProgress
                        }
                      />
                      <Progress
                        label="上传"
                        upload
                        statusText={task.uploadProgress === 0 && ["pending", "downloading", "analyzing", "waiting_upload"].includes(task.phase || "") ? "待上传" : undefined}
                        value={
                          task.status === "completed"
                            ? 100
                            : task.uploadProgress
                        }
                      />
                    </div>
                    <div className="task-speed">
                      {transferring(task) && task.speedKb > 0
                        ? speedLabel(task.speedKb)
                        : "—"}
                    </div>
                    <div className="task-status">
                      <span className={`status-pill ${task.status}`}>
                        {transferring(task) && (
                          <Loader2 size={14} className="spin" />
                        )}
                        {task.phaseLabel || labels[task.status]}
                      </span>
                      {task.aiStatus && (
                        <span className="task-ai-state" title={task.aiStatus}>
                          {task.aiStatus}
                        </span>
                      )}
                    </div>
                    <div className="task-actions">
                      {previewable && (
                        <button
                          id={`btn-preview-${task.id}`}
                          className="icon-button"
                          aria-label="预览已完成文件"
                          disabled={executionFrozen}
                          onClick={() => setPreview(task)}
                        >
                          <Eye size={18} />
                        </button>
                      )}
                      {task.status === "paused" && (
                        <button
                          className="icon-button"
                          aria-label="继续传输"
                          disabled={actionsDisabled}
                          onClick={() => runAction(task.id, "resume")}
                        >
                          <Play size={18} />
                        </button>
                      )}
                      {["downloading", "uploading", "pending"].includes(task.status) && (
                        <button
                          className="icon-button"
                          aria-label="暂停传输"
                          disabled={actionsDisabled}
                          onClick={() => runAction(task.id, "pause")}
                        >
                          <Pause size={18} />
                        </button>
                      )}
                      {failed(task) && (
                        <button
                          className="icon-button"
                          aria-label="重置上传"
                          disabled={actionsDisabled}
                          onClick={() => ask(task, "reset")}
                        >
                          <RotateCcw size={18} />
                        </button>
                      )}
                      <button
                        className="icon-button danger-text"
                        aria-label="删除任务"
                        disabled={actionsDisabled}
                        onClick={() => ask(task, "delete")}
                      >
                        <Trash2 size={17} />
                      </button>
                    </div>
                  </div>
                  {task.errorMsg && (
                    <button
                      className="task-error"
                      disabled={executionFrozen}
                      onClick={() =>
                        setExpanded(expanded === task.id ? "" : task.id)
                      }
                    >
                      <AlertCircle size={15} />
                      <span>{task.errorMsg}</span>
                      <span>查看详情</span>
                    </button>
                  )}
                  {expanded === task.id && (
                    <div className="task-expanded">
                      <h3>任务详情</h3>
                      {task.aiSummary && (
                        <p className="task-summary">{task.aiSummary}</p>
                      )}
                      {task.errorMsg && (
                        <p className="notice error">{task.errorMsg}</p>
                      )}
                      <dl>
                        <div>
                          <dt>完整文件名</dt>
                          <dd>{task.filename}</dd>
                        </div>
                        <div>
                          <dt>来源</dt>
                          <dd>
                            {task.sourceName} {task.sourceId}
                          </dd>
                        </div>
                        <div>
                          <dt>云端路径</dt>
                          <dd>{task.remotePath || "尚未生成"}</dd>
                        </div>
                        <div>
                          <dt>创建时间</dt>
                          <dd>
                            {task.createdAt &&
                            !Number.isNaN(Date.parse(task.createdAt))
                              ? new Date(task.createdAt).toLocaleString()
                              : "未知"}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  )}
                </article>
              );
            })}
          {filtered.length === 0 && (
            <div className="empty-state">
              <Activity size={38} />
              <h2>{tasks.length ? "没有符合条件的任务" : loading ? "正在读取任务快照" : !hasSnapshot || readOnly ? "任务快照暂未读取" : "还没有传输任务"}</h2>
              <p>
                {tasks.length
                  ? "试试其他状态或关键词。"
                  : !hasSnapshot || loading || readOnly
                    ? "尚未确认当前任务列表；读取失败不代表没有任务。正在自动重试并保留最后成功快照。"
                    : "连接 Telegram 账号后，通过监控会话或 Bot 投递资源。任务进度会在这里实时显示。"}
              </p>
              <button
                className="button primary"
                disabled={executionFrozen}
                onClick={
                  tasks.length
                    ? () => {
                        setFilter("all");
                        setQuery("");
                      }
                    : !hasSnapshot || loading || readOnly ? onRetryLoad : onOpenAccounts
                }
              >
                {tasks.length ? "清除筛选" : !hasSnapshot || loading || readOnly ? "重新读取" : "前往账号管理"}
              </button>
            </div>
          )}
        </section>
      </div>
      <footer className="table-footer">
        <span>{filtered.length} 个任务</span>
        <div className="button-row">
          <select
            aria-label="每页任务数"
            disabled={executionFrozen}
            value={pageSize}
            onChange={(event) => setPageSize(Number(event.target.value))}
          >
            {[15, 30, 60].map((size) => (
              <option key={size} value={size}>
                {size} 条 / 页
              </option>
            ))}
          </select>
          <button
            className="icon-button"
            aria-label="上一页任务"
            disabled={executionFrozen || currentPage <= 1}
            onClick={() => setPage(currentPage - 1)}
          >
            <ChevronLeft size={18} />
          </button>
          <span>
            {currentPage} / {pages}
          </span>
          <button
            className="icon-button"
            aria-label="下一页任务"
            disabled={executionFrozen || currentPage >= pages}
            onClick={() => setPage(currentPage + 1)}
          >
            <ChevronRight size={18} />
          </button>
        </div>
      </footer>
      {help && (
        <Modal title="添加同步任务" onClose={() => setHelp(false)}>
          <p>当前任务来自真实的 Telegram 监控会话或 Bot 投递。</p>
          <ol className="help-steps">
            <li>在「账号」中登录并启动 Telegram 会话。</li>
            <li>通过已配置的监控会话接收媒体，或向 Bot 发送资源链接。</li>
            <li>返回此页查看下载、分析与上传状态。</li>
          </ol>
          <div className="dialog-actions">
            <button className="button primary" disabled={executionFrozen} onClick={onOpenAccounts}>
              管理账号
            </button>
          </div>
        </Modal>
      )}
      {batchConfirm && (
        <Modal title={batchConfirm.action === "reset_upload" ? "确认批量重试" : "确认批量删除"}
          onClose={closeBatchConfirm} busy={batchRunning}>
          <p>已选 {batchPlan.length} 个任务 · 本次适用 {plannedEligible} 个 · 跳过不适用 {batchPlan.length - plannedEligible} 个</p>
          <p>{batchConfirm.action === "reset_upload"
            ? "将通过现有重置上传操作重试下载失败或上传失败的任务：可能清理云端异常目标，完整本地文件用于重传，必要时重新下载。其余状态将跳过。"
            : "默认仅删除任务记录，不请求删除云盘文件。服务器会再核验每项请求；请核对下方名单。"}</p>
          <ul className="task-bulk-confirm-list" aria-label="批量确认任务名单">
            {batchPlan.map((item) => <li key={item.id}>
              <strong>{item.filename}</strong><small>{taskBatchDisplayName(item.id)}</small>
              <span className={item.eligible ? "" : "muted"}>{item.message}</span>
            </li>)}
          </ul>
          {batchConfirm.action === "delete" && <>
            <label className="checkbox-line task-bulk-remote-option">
              <input type="checkbox" aria-label="同时删除云盘文件" checked={batchConfirm.deleteRemote}
                disabled={batchRunning || !taskBatchWritable(accessRef.current)}
                onChange={(event) => {
                  const pending = batchConfirmRef.current;
                  if (!pending || operationRef.current !== "batch-confirm" || !taskBatchWritable(accessRef.current)) return;
                  batchConfirmRef.current = { ...pending, deleteRemote: event.target.checked };
                  setBatchConfirm(batchConfirmRef.current);
                }} />
              同时删除云盘文件
            </label>
            <p className={batchConfirm.deleteRemote ? "danger-text" : "muted"}>{batchConfirm.deleteRemote
              ? `已勾选：将请求删除 ${plannedEligible} 个任务及对应的云盘文件。云盘文件删除不可撤回，取消不会发送请求。`
              : "未勾选：仅删除任务记录，保留云盘文件。取消不会发送请求。"}</p>
          </>}
          <p className="task-bulk-hint">执行前会再次核对最新状态。每项最多请求一次，最多 2 个并发；最终结果以服务器确认为准。</p>
          <div className="dialog-actions">
            <button type="button" className="button quiet" disabled={batchRunning} onClick={closeBatchConfirm}>取消</button>
            <button type="button" data-bulk-confirm
              className={`button ${batchConfirm.action === "delete" ? "danger" : "primary"}`}
              disabled={batchRunning || !taskBatchWritable(accessRef.current)} onClick={confirmBatch}>
              {batchConfirm.action === "reset_upload" ? "确认批量重试"
                : batchConfirm.deleteRemote ? "确认删除任务和云盘文件" : "确认仅删除任务"}
            </button>
          </div>
        </Modal>
      )}
      {confirm && (
        <Modal
          title={confirm.action === "reset" ? "重置上传" : "删除任务"}
          onClose={closeSingleConfirm}
          busy={!!busy}
        >
          <p className="confirm-filename">{confirm.task.filename}</p>
          <p>
            {confirm.action === "reset"
              ? "将清理该任务的云端异常文件，并重新加入上传队列。已完整下载的本地文件会用于重传。"
              : "选择仅删除任务记录，或同时删除云盘文件。删除云盘文件无法在此撤销。"}
          </p>
          {confirmError && (
            <p role="alert" className="notice error">
              {confirmError}
            </p>
          )}
          <div className="confirmation-options">
            {confirm.action === "reset" ? (
              <button
                className="button primary"
                disabled={!!busy || !taskBatchWritable(accessRef.current)}
                onClick={() => confirmAction()}
              >
                确认重置并重传
              </button>
            ) : (
              <>
                <button
                  className="button"
                  disabled={!!busy || !taskBatchWritable(accessRef.current)}
                  onClick={() => confirmAction(false)}
                >
                  仅删除任务
                </button>
                <button
                  className="button danger"
                  disabled={!!busy || !taskBatchWritable(accessRef.current) || !confirm.task.remotePath?.trim()}
                  onClick={() => confirmAction(true)}
                >
                  删除任务和远程资源
                </button>
              </>
            )}
          </div>
          {busy && (
            <p role="status" className="muted">
              正在处理，请稍候…
            </p>
          )}
          <div className="dialog-actions">
            <button
              className="button quiet"
              disabled={!!busy}
              onClick={closeSingleConfirm}
            >
              取消
            </button>
          </div>
        </Modal>
      )}
      {preview && (
        <TaskPreview task={preview} onClose={() => setPreview(null)} />
      )}
    </div>
  );
}

function TaskPreview({
  task,
  onClose,
}: {
  task: SyncTask;
  onClose: () => void;
}) {
  const [error, setError] = useState(false);
  const file = {
    name: task.filename,
    type: task.type,
    remotePath: task.remotePath,
    sizeBytes: task.sizeBytes,
    sourceName: task.sourceName,
  };
  const url = buildWebdavResourceUrl(file);
  return (
    <Modal title="文件预览" wide onClose={onClose}>
      <p className="preview-filename">{task.filename}</p>
      <div className="media-stage">
        {error ? (
          <p className="notice error">
            无法加载此媒体，请检查云端文件或下载后查看。
          </p>
        ) : task.type === "photo" ? (
          <img src={url} alt={task.filename} onError={() => setError(true)} />
        ) : task.type === "video" ? (
          <video
            src={url}
            controls
            playsInline
            preload="metadata"
            onError={() => setError(true)}
          />
        ) : task.type === "audio" || task.type === "voice" ? (
          <audio
            src={url}
            controls
            preload="metadata"
            onError={() => setError(true)}
          />
        ) : isPdfFile(file) ? (
          <iframe src={url} title={task.filename} />
        ) : (
          <p>此格式请下载后查看。</p>
        )}
      </div>
      <div className="dialog-actions">
        <a href={buildWebdavResourceUrl(file, true)} className="button primary">
          <Download size={17} />
          下载原文件
        </a>
      </div>
    </Modal>
  );
}
