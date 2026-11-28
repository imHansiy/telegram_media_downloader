import type {
  CloudStorageConfig, FilePathToken, MediaType, RawSettingsConfig,
  SettingsFieldError, SyncRule,
} from "./types";

export type SettingsSection = "storage" | "rules" | "connection" | "analysis" | "notifications" | "messages" | "system" | "advanced";
export const SETTINGS_SECTIONS: Array<{ id: SettingsSection; label: string; description: string }> = [
  { id: "storage", label: "云盘连接", description: "选择上传方式、归档目录与连接参数。" },
  { id: "rules", label: "下载规则", description: "配置实际下载范围、文件命名与并发。" },
  { id: "connection", label: "Telegram 连接", description: "共享 API、Bot 与代理配置；账号登录仍在账号管理中完成。" },
  { id: "analysis", label: "资源分析", description: "使用 ModelBest 官方服务识别类型与整理内容。" },
  { id: "notifications", label: "通知", description: "配置 Bot 投递权限与启动通知。" },
  { id: "messages", label: "消息处理", description: "控制转发文案过滤、字面删除与追加。" },
  { id: "system", label: "系统与访问", description: "配置运行参数与 Web 访问；连接级改动需重连或重启。" },
  { id: "advanced", label: "高级配置", description: "编辑未被结构化表单覆盖的有效配置，不编辑运行游标。" },
];
export const SUPPORTED_MEDIA_TYPES: Array<[MediaType, string]> = [
  ["photo", "图片"], ["video", "视频"], ["document", "文档"],
  ["audio", "音乐 / 音频"], ["voice", "语音消息"], ["video_note", "圆形视频消息"],
];
export const FILE_PATH_TOKENS: FilePathToken[] = ["chat_title", "media_datetime", "media_type"];
export const FILE_NAME_TOKENS = ["message_id", "file_name", "caption"] as const;
export const SECRET_SETTING_PATHS = ["api_hash", "bot_token", "web_login_secret", "upload_drive.webdav_password", "proxy.password"];
export const CLEARABLE_SECRET_SETTING_PATHS = SECRET_SETTING_PATHS.filter((path) => path !== "web_login_secret");
export interface SettingField {
  path: string; label: string; section: SettingsSection;
  kind: "text" | "number" | "boolean" | "select" | "list" | "tokens" | "json" | "secret";
  defaultValue?: any; options?: string[]; hint?: string; min?: number; max?: number;
  adapter?: "legacy" | "rclone";
}
export const SETTING_FIELDS: SettingField[] = [
  { path: "upload_drive.enable_upload_file", label: "启用云盘上传", section: "storage", kind: "boolean", defaultValue: false, hint: "关闭时仅下载到本地，不自动上传。" },
  { path: "upload_drive.upload_adapter", label: "上传适配器", section: "storage", kind: "select", options: ["webdav", "rclone", "aligo"], defaultValue: "rclone", hint: "OneDrive / S3 等由 rclone 已配置的 remote 提供，不是独立适配器。" },
  { path: "upload_drive.rclone_path", label: "rclone 可执行文件", section: "storage", kind: "text", defaultValue: "./rclone/rclone", adapter: "rclone" },
  { path: "upload_drive.before_upload_file_zip", label: "上传前压缩为 ZIP", section: "storage", kind: "boolean", defaultValue: false, adapter: "legacy", hint: "仅 rclone / aligo 使用；WebDAV 当前不处理这个选项。" },
  { path: "upload_drive.after_upload_file_delete", label: "上传成功后删除本地文件", section: "storage", kind: "boolean", defaultValue: true, adapter: "legacy", hint: "仅 rclone / aligo 使用；WebDAV 当前保留本地文件，不承诺执行删除。" },
  { path: "save_path", label: "本地下载目录", section: "rules", kind: "text", defaultValue: "./downloads", hint: "实际本地保存根目录；不是云盘远端根目录。" },
  { path: "max_download_task", label: "并发下载任务数", section: "rules", kind: "number", defaultValue: 5, min: 1 },
  { path: "max_concurrent_transmissions", label: "Telegram 并发传输数", section: "rules", kind: "number", defaultValue: 25, min: 1, hint: "未配置时使用下载任务数 × 5；已连接客户端需要重新连接后采用新传输预算。" },
  { path: "file_name_prefix", label: "文件名组成（有序 token）", section: "rules", kind: "tokens", options: [...FILE_NAME_TOKENS], defaultValue: ["message_id", "file_name"], hint: "按输入顺序组成文件名；仅支持 message_id、file_name、caption。留空时后端以消息 ID 命名。" },
  { path: "file_name_prefix_split", label: "文件名分隔符", section: "rules", kind: "text", defaultValue: " - ", hint: "可以为空字符串。" },
  { path: "date_format", label: "归档日期格式", section: "rules", kind: "text", defaultValue: "%Y_%m", hint: "Python strftime 格式，例如 %Y_%m、%Y-%m-%d；用于 media_datetime 目录。" },
  { path: "file_formats.audio", label: "音频格式列表", section: "rules", kind: "list", defaultValue: ["all"], hint: "每行或逗号分隔；all 表示全部。实际按 MIME 子类型匹配，例如 mpeg、ogg。" },
  { path: "file_formats.video", label: "视频格式列表", section: "rules", kind: "list", defaultValue: ["all"], hint: "每行或逗号分隔；all 表示全部，例如 mp4。" },
  { path: "file_formats.document", label: "文档格式列表", section: "rules", kind: "list", defaultValue: ["all"], hint: "每行或逗号分隔；实际按 MIME 子类型匹配，例如 pdf、zip。" },
  { path: "enable_download_txt", label: "将纯文本消息保存为文件", section: "rules", kind: "boolean", defaultValue: false },
  { path: "api_id", label: "Telegram API ID", section: "connection", kind: "text", defaultValue: "", hint: "所有账号共享部署配置；更改 API 凭据后需重新连接。" },
  { path: "api_hash", label: "Telegram API Hash", section: "connection", kind: "secret", defaultValue: "" },
  { path: "bot_token", label: "Bot Token", section: "connection", kind: "secret", defaultValue: "", hint: "用于 Bot 接入，修改后需重新连接或重启。" },
  { path: "proxy.enabled", label: "启用 Telegram 代理", section: "connection", kind: "boolean", defaultValue: false },
  { path: "proxy.scheme", label: "代理协议", section: "connection", kind: "select", options: ["socks5", "socks4", "http"], defaultValue: "socks5" },
  { path: "proxy.hostname", label: "代理主机", section: "connection", kind: "text", defaultValue: "" },
  { path: "proxy.port", label: "代理端口", section: "connection", kind: "number", defaultValue: 1080, min: 1, max: 65535 },
  { path: "proxy.username", label: "代理账号", section: "connection", kind: "text", defaultValue: "" },
  { path: "proxy.password", label: "代理密码", section: "connection", kind: "secret", defaultValue: "" },
  { path: "bot_download_access_mode", label: "Bot 投递权限", section: "notifications", kind: "select", options: ["self", "allowed", "public"], defaultValue: "self", hint: "self：已登录账号；allowed：指定用户；public：全部用户。与账号页使用同一份共享配置。" },
  { path: "allowed_user_ids", label: "允许投递的用户", section: "notifications", kind: "list", defaultValue: [], hint: "每行一个用户 ID 或用户名；指定用户模式至少填写一项。" },
  { path: "filter_advertisement_list", label: "过滤文案列表", section: "messages", kind: "list", defaultValue: [], hint: "文案包含任一条字面子串时跳过相应消息；不是正则表达式。" },
  { path: "replace_advertisement_list", label: "从转发文案删除的文本", section: "messages", kind: "list", defaultValue: [], hint: "逐条按字面文本删除匹配子串；不是替换成另一段文本，也不是正则。" },
  { path: "group_add_advertisement", label: "向目标会话追加文案", section: "messages", kind: "json", defaultValue: {}, hint: 'JSON 对象：{"目标会话ID": "追加文案"}。在支持的 Telegram 转发路径末尾追加，不触发自动转发。' },
  { path: "after_upload_telegram_delete", label: "Telegram 上传路径清理本地文件", section: "messages", kind: "boolean", defaultValue: true, hint: "现有 Telegram 上传路径在尝试结束时（包括失败）可能清理本地文件；与云盘清理开关独立。请按此实际语义选择。" },
  { path: "forward_limit", label: "Telegram 转发调用预算", section: "messages", kind: "number", defaultValue: 33, min: 1 },
  { path: "hide_file_name", label: "在任务日志中隐藏文件名", section: "messages", kind: "boolean", defaultValue: false, hint: "不重命名真实文件，不等同于资源库隐私模式。" },
  { path: "language", label: "运行消息语言", section: "system", kind: "select", options: ["EN", "ZH", "RU", "UA"], defaultValue: "EN", hint: "控制后端运行消息，不改变本页中文标签。" },
  { path: "web_host", label: "Web 监听地址", section: "system", kind: "text", defaultValue: "0.0.0.0", hint: "只保存配置，不在本页更改当前服务绑定；重启后采用新值。" },
  { path: "web_port", label: "Web 监听端口", section: "system", kind: "number", defaultValue: 5000, min: 1, max: 65535 },
  { path: "web_login_secret", label: "Web 管理密码", section: "system", kind: "secret", defaultValue: "", hint: "留空保留现有管理密码；输入新密码修改。登录保护保留，此项仅支持保留或更新。" },
  { path: "log_level", label: "日志级别", section: "system", kind: "select", options: ["TRACE", "DEBUG", "INFO", "SUCCESS", "WARNING", "ERROR", "CRITICAL"], defaultValue: "INFO" },
  { path: "start_timeout", label: "Telegram 启动超时（秒）", section: "system", kind: "number", defaultValue: 60, min: 1 },
  { path: "debug_web", label: "Web 调试模式", section: "system", kind: "boolean", defaultValue: false, hint: "仅保存开关；运行中的 Web 服务需重启后采用新模式。" },
];

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
export function getSetting(config: RawSettingsConfig, path: string): any {
  return path.split(".").reduce((value, key) => value != null ? value[key] : undefined, config as any);
}
function putSetting(config: RawSettingsConfig, path: string, value: any) {
  const keys = path.split(".");
  let target = config;
  for (const key of keys.slice(0, -1)) {
    if (!target[key] || typeof target[key] !== "object" || Array.isArray(target[key])) target[key] = {};
    target = target[key];
  }
  target[keys[keys.length - 1]] = value;
}
export function settingOverride(config: RawSettingsConfig, path: string) {
  const overrides = config._settings?.overrides || {};
  const owner = Object.keys(overrides).filter((key) => path === key || path.startsWith(key + ".")).sort((a, b) => b.length - a.length)[0];
  if (!owner) return undefined;
  const item = overrides[owner];
  let value = item.value;
  if (owner !== path && value && typeof value === "object") value = getSetting(value as RawSettingsConfig, path.slice(owner.length + 1));
  return { source: item.source, value };
}
export const isSettingLocked = (config: RawSettingsConfig, path: string) => Boolean(settingOverride(config, path));
export function proxyEnabled(config: RawSettingsConfig): boolean {
  const explicit = settingOverride(config, "proxy.enabled");
  if (explicit?.value !== undefined && typeof explicit.value === "boolean") return explicit.value;
  const override = settingOverride(config, "proxy");
  const proxy = override?.value ?? config.proxy;
  if (!proxy || typeof proxy !== "object" || Array.isArray(proxy)) return false;
  if (Object.prototype.hasOwnProperty.call(proxy, "enabled")) return proxy.enabled === true;
  return Object.keys(proxy).length > 0;
}
export function effectiveSetting(config: RawSettingsConfig, field: Pick<SettingField, "path" | "defaultValue">) {
  const override = settingOverride(config, field.path);
  if (override && override.value !== undefined && !isSecretSetting(field.path)) return override.value;
  return getSetting(config, field.path) ?? field.defaultValue;
}
export function setSetting(config: RawSettingsConfig, path: string, value: any): RawSettingsConfig {
  if (isSettingLocked(config, path)) return config;
  const next = copy(config);
  if (path === "proxy.enabled") {
    next.proxy = value === true ? { scheme: "socks5", hostname: "", port: 1080, ...(next.proxy || {}) } : {};
    delete next.proxy.enabled;
  } else putSetting(next, path, value);
  if (path === "bot_download_access_mode") next.bot_allow_public_download = value === "public";
  if (isSecretSetting(path) && typeof value === "string" && value.length > 0) {
    next._clear_secrets = (next._clear_secrets || []).filter((item) => item !== path);
  }
  return next;
}
export function clearSettingSecret(config: RawSettingsConfig, path: string): RawSettingsConfig {
  if (!CLEARABLE_SECRET_SETTING_PATHS.includes(path) || isSettingLocked(config, path)) return config;
  const next = setSetting(config, path, "");
  next._clear_secrets = [...new Set([...(next._clear_secrets || []), path])];
  return next;
}
export function isSecretSetting(path: string) {
  const key = (path.split(".").at(-1) || "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return SECRET_SETTING_PATHS.includes(path) || /(?:^|_)(?:password|secret|token|api_key|api_hash|session|session_string)$/.test(key);
}
/** Protect old embedded bootstrap data too; no saved credential reaches an input or JSON editor. */
export function publicSettingsConfig(config: RawSettingsConfig = {}): RawSettingsConfig {
  const secrets: Record<string, boolean> = {};
  const declaredSecrets = config._settings?.secrets || {};
  const existing = Object.fromEntries(Object.entries(declaredSecrets).map(([path, configured]) => [path, configured === true]));
  const walk = (value: any, path = ""): any => {
    if (Array.isArray(value)) return value.map((item, index) => walk(item, path ? `${path}.${index}` : String(index)));
    if (!value || typeof value !== "object") return value;
    const result: RawSettingsConfig = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === "_settings" || key === "_clear_secrets") continue;
      const childPath = path ? `${path}.${key}` : key;
      if (isSecretSetting(childPath) || Object.hasOwn(declaredSecrets, childPath)) {
        secrets[childPath] = existing[childPath] === true || (typeof child === "string" && child.trim().length > 0);
        result[key] = "";
      } else result[key] = walk(child, childPath);
    }
    return result;
  };
  const next = walk(config) as RawSettingsConfig;
  for (const path of SECRET_SETTING_PATHS) secrets[path] = existing[path] === true || secrets[path] === true;
  const overrides: NonNullable<RawSettingsConfig["_settings"]>["overrides"] = {};
  for (const [path, value] of Object.entries(config._settings?.overrides || {})) {
    const secret = isSecretSetting(path) || Object.hasOwn(declaredSecrets, path);
    if (secret) secrets[path] = existing[path] === true || (typeof value.value === "string" && value.value.trim().length > 0);
    overrides[path] = { source: String(value.source || "环境变量"), ...(!secret && value.value !== undefined ? { value: walk(value.value, path) } : {}) };
  }
  next._settings = { ...(typeof config._settings?.revision === "string" ? { revision: config._settings.revision } : {}), secrets: { ...existing, ...secrets }, overrides, ...(Array.isArray(config._settings?.restart_fields) ? { restart_fields: config._settings.restart_fields.filter((path) => typeof path === "string") } : {}) };
  return next;
}
export function parseSettingList(text: string): string[] {
  return text.split(/[\n,，;；]+/).map((item) => item.trim()).filter(Boolean);
}
export function botModeFromSettings(config: RawSettingsConfig): "self" | "allowed" | "public" {
  if (["self", "allowed", "public"].includes(config.bot_download_access_mode)) return config.bot_download_access_mode;
  if (config.bot_allow_public_download) return "public";
  return Array.isArray(config.allowed_user_ids) && config.allowed_user_ids.length ? "allowed" : "self";
}
export function cloudFromSettings(config: RawSettingsConfig): CloudStorageConfig {
  const upload = config.upload_drive || {};
  return {
    type: effectiveSetting(config, { path: "upload_drive.upload_adapter", defaultValue: upload.upload_adapter ?? "rclone" }),
    url: effectiveSetting(config, { path: "upload_drive.webdav_url", defaultValue: "" }),
    username: effectiveSetting(config, { path: "upload_drive.webdav_username", defaultValue: "" }), password: "",
    remoteDir: effectiveSetting(config, { path: "upload_drive.remote_dir", defaultValue: "" }),
  };
}
const presets: Record<string, FilePathToken[]> = {
  channel_media: ["chat_title", "media_type"], channel_date: ["chat_title", "media_datetime"], date_channel: ["media_datetime", "chat_title"],
};
export function ruleFromSettings(config: RawSettingsConfig): SyncRule {
  const configuredPrefix = effectiveSetting(config, { path: "file_path_prefix", defaultValue: presets.channel_date });
  const prefix = Array.isArray(configuredPrefix) ? [...configuredPrefix] : [...presets.channel_date];
  const pattern = Object.keys(presets).find((key) => same(prefix, presets[key])) || "custom";
  return {
    mediaTypes: [...effectiveSetting(config, { path: "media_types", defaultValue: SUPPORTED_MEDIA_TYPES.map(([type]) => type) })],
    savePathPattern: pattern as SyncRule["savePathPattern"], filePathPrefix: prefix,
    generateVideoCovers: effectiveSetting(config, { path: "generate_video_covers", defaultValue: true }) !== false,
  };
}
/** Only changed UI fields are overlaid; selecting another section is never a migration. */
export function applyUiSettings(current: RawSettingsConfig, cloud: CloudStorageConfig, rule: SyncRule): RawSettingsConfig {
  let next = copy(current);
  const previousCloud = cloudFromSettings(current);
  const previousRule = ruleFromSettings(current);
  const apply = (path: string, value: any, previous: any) => { if (!same(value, previous)) next = setSetting(next, path, value); };
  apply("upload_drive.webdav_url", cloud.url, previousCloud.url);
  apply("upload_drive.webdav_username", cloud.username, previousCloud.username);
  if (cloud.password) apply("upload_drive.webdav_password", cloud.password, "");
  apply("upload_drive.remote_dir", cloud.remoteDir, previousCloud.remoteDir);
  apply("media_types", rule.mediaTypes, previousRule.mediaTypes);
  apply("generate_video_covers", rule.generateVideoCovers, previousRule.generateVideoCovers);
  const prefix = rule.savePathPattern === "custom" ? rule.filePathPrefix : presets[rule.savePathPattern];
  apply("file_path_prefix", prefix, previousRule.filePathPrefix);
  return next;
}
/** Display non-secret effective values without changing the stored draft. */
export function effectiveSettingsConfig(config: RawSettingsConfig): RawSettingsConfig {
  const view = copy(config);
  for (const [path, override] of Object.entries(config._settings?.overrides || {})) {
    if (!isSecretSetting(path) && override.value !== undefined) putSetting(view, path, copy(override.value));
  }
  return view;
}
export function preserveSettingsOverrides(original: RawSettingsConfig, next: RawSettingsConfig): RawSettingsConfig {
  const result = copy(next);
  for (const path of Object.keys(original._settings?.overrides || {})) {
    const stored = getSetting(original, path);
    if (stored !== undefined) putSetting(result, path, copy(stored));
    else {
      const keys = path.split(".");
      const owner = keys.length > 1 ? getSetting(result, keys.slice(0, -1).join(".")) : result;
      if (owner && typeof owner === "object") delete owner[keys.at(-1)!];
    }
  }
  result._settings = copy(original._settings || {});
  result._clear_secrets = (result._clear_secrets || []).filter((path) => !isSettingLocked(original, path));
  if (!result._clear_secrets.length) delete result._clear_secrets;
  return result;
}
export function advancedSettingsProjection(config: RawSettingsConfig) {
  return { chat: Array.isArray(config.chat) ? config.chat.map((row: any) => ({ chat_id: row.chat_id, download_filter: row.download_filter ?? "" })) : [] };
}
export function applyAdvancedSettings(config: RawSettingsConfig, text: string): RawSettingsConfig {
  const value = JSON.parse(text);
  if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).some((key) => key !== "chat") || !Array.isArray(value.chat)) throw new Error("高级 JSON 仅接受包含 chat 数组的对象。");
  const ids = new Set<string>();
  const rows = value.chat.map((row: any) => {
    if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).some((key) => !["chat_id", "download_filter"].includes(key))) throw new Error("会话条目仅可编辑 chat_id 和 download_filter；游标与重试状态由运行时维护。");
    if (!((typeof row.chat_id === "string" && row.chat_id.trim()) || (typeof row.chat_id === "number" && Number.isSafeInteger(row.chat_id))) || (row.download_filter !== undefined && typeof row.download_filter !== "string")) throw new Error("chat_id 须为非空字符串或整数，download_filter 须为字符串。");
    if (ids.has(String(row.chat_id))) throw new Error("chat_id 存在重复条目。");
    ids.add(String(row.chat_id));
    const previous = Array.isArray(config.chat) ? config.chat.find((item: any) => String(item.chat_id) === String(row.chat_id)) : undefined;
    return { ...(previous || {}), chat_id: row.chat_id, download_filter: row.download_filter ?? "" };
  });
  return setSetting(config, "chat", rows);
}
export function settingsSectionForPath(path: string): SettingsSection {
  if (path.startsWith("video_classifier")) return "analysis";
  if (path.startsWith("chat")) return "advanced";
  if (["media_types", "generate_video_covers", "file_path_prefix"].includes(path)) return "rules";
  if (path.startsWith("upload_drive")) return "storage";
  if (["bot_startup_notification_mode", "bot_status_chat_id"].includes(path)) return "notifications";
  return SETTING_FIELDS.find((field) => field.path === path)?.section || "advanced";
}
export function validateSettings(config: RawSettingsConfig): SettingsFieldError[] {
  const errors: SettingsFieldError[] = [];
  const add = (path: string, message: string) => errors.push({ path, message });
  for (const field of SETTING_FIELDS) {
    if (isSettingLocked(config, field.path)) continue;
    const value = getSetting(config, field.path);
    if (value === undefined) continue;
    if (field.kind === "number" && (!Number.isInteger(value) || (field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max))) add(field.path, `${field.label}须为${field.min ?? 0}以上${field.max ? `、${field.max}以下` : ""}的整数。`);
    if (field.kind === "boolean" && typeof value !== "boolean") add(field.path, `${field.label}须为布尔值。`);
    if (field.kind === "select" && !field.options?.includes(value)) add(field.path, `${field.label}须选择已支持的选项。`);
    if (["text", "secret"].includes(field.kind) && typeof value !== "string" && !(field.path === "api_id" && Number.isSafeInteger(value))) add(field.path, `${field.label}须为字符串。`);
    if (["list", "tokens"].includes(field.kind) && (!Array.isArray(value) || value.some((item: any) => typeof item !== "string" && !(field.path === "allowed_user_ids" && Number.isSafeInteger(item))))) add(field.path, `${field.label}须为列表。`);
    if (field.kind === "tokens" && Array.isArray(value) && value.some((item) => !field.options?.includes(item))) add(field.path, `${field.label}含未支持的 token。`);
    if (field.kind === "json" && (!value || Array.isArray(value) || typeof value !== "object" || Object.values(value).some((item) => typeof item !== "string"))) add(field.path, `${field.label}须为会话 ID 到字符串文案的对象。`);
  }
  if (config.api_id !== undefined && config.api_id !== "" && !/^\d+$/.test(String(config.api_id))) add("api_id", "Telegram API ID 须为数字。");
  if (proxyEnabled(config) && !effectiveSetting(config, { path: "proxy.hostname", defaultValue: "" })) add("proxy.hostname", "启用代理时请填写代理主机。");
  if (botModeFromSettings(config) === "allowed" && (!Array.isArray(config.allowed_user_ids) || !config.allowed_user_ids.length)) add("allowed_user_ids", "指定用户模式至少填写一个允许投递的用户。");
  if (config.file_path_prefix !== undefined && (!Array.isArray(config.file_path_prefix) || config.file_path_prefix.some((token: any) => !FILE_PATH_TOKENS.includes(token)))) add("file_path_prefix", "目录层级仅支持 chat_title、media_datetime、media_type。");
  for (const type of ["audio", "video", "document"]) {
    const formats = getSetting(config, `file_formats.${type}`);
    if (Array.isArray(formats) && !formats.length && config.media_types?.includes(type)) add(`file_formats.${type}`, "下载此媒体时格式列表至少保留一项，可填写 all。");
    if (Array.isArray(formats) && formats.includes("all") && (formats.length !== 1 || formats[0] !== "all")) add(`file_formats.${type}`, "all 表示全部，请单独使用，不与其他格式混用。");
  }
  return errors;
}
export class SettingsRequestError extends Error {
  constructor(message: string, public errors: SettingsFieldError[] = []) { super(message); this.name = "SettingsRequestError"; }
}
/** Never send bootstrap-era cursor/retry state back in a full config save. */
export function settingsSubmission(config: RawSettingsConfig): RawSettingsConfig {
  const next = copy(config);
  if (Array.isArray(next.chat)) next.chat = next.chat.map((row: any) => {
    const result = { ...row };
    for (const key of ["last_read_message_id", "ids_to_retry", "ids_to_retry_dict", "node"]) delete result[key];
    return result;
  });
  if (next.proxy && Object.prototype.hasOwnProperty.call(next.proxy, "enabled")) {
    if (next.proxy.enabled === false) next.proxy = {};
    else delete next.proxy.enabled;
  }
  for (const key of ["last_read_message_id", "ids_to_retry"]) delete next[key];
  return next;
}
export function unsupportedSettingsNames(config: RawSettingsConfig): string[] {
  const covered = new Set([...SETTING_FIELDS.map((field) => field.path.split(".")[0]), "media_types", "generate_video_covers", "file_path_prefix", "video_classifier", "bot_startup_notification_mode", "bot_status_chat_id", "bot_allow_public_download", "chat"]);
  return Object.keys(config).filter((key) => !key.startsWith("_") && !covered.has(key) && !isSecretSetting(key));
}
