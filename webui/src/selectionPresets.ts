import { FILE_NAME_TOKENS, FILE_PATH_TOKENS } from "./settings";

/** UI-only shortcuts. The authoritative field kinds and validators remain in settings.ts. */
export const CUSTOM_SELECTION_VALUE = "__custom__";
export interface SelectionOption<T> { value: T; label: string }
export type PrimitiveSelectionPreset =
  | { kind: "number"; options: readonly SelectionOption<number>[] }
  | { kind: "text"; options: readonly SelectionOption<string>[] };

export const NUMBER_SELECTION_PRESETS = {
  max_download_task: [1, 2, 3, 5, 8, 10, 15, 20, 32],
  max_concurrent_transmissions: [1, 4, 5, 8, 10, 15, 20, 25, 50, 100],
  start_timeout: [30, 60, 90, 120, 180, 300],
  forward_limit: [10, 20, 30, 33, 45, 60, 100],
  "proxy.port": [1080, 7890, 8080, 10808, 3128],
  web_port: [5000, 7860, 8000, 8080, 3000],
} as const;

export const STRING_SELECTION_PRESETS = {
  date_format: [
    { value: "%Y_%m", label: "年_月（%Y_%m）" },
    { value: "%Y-%m-%d", label: "年-月-日（%Y-%m-%d）" },
    { value: "%Y_%m_%d", label: "年_月_日（%Y_%m_%d）" },
    { value: "%Y", label: "年份（%Y）" },
    { value: "%Y-%m", label: "年-月（%Y-%m）" },
  ],
  file_name_prefix_split: [
    { value: " - ", label: "空格 + 短横线 + 空格（默认）" },
    { value: "-", label: "短横线（-）" },
    { value: "_", label: "下划线（_）" },
    { value: " ", label: "一个空格" },
    { value: "", label: "无分隔符（空字符串）" },
    { value: ".", label: "句点（.）" },
  ],
} as const;

export const FILE_NAME_SELECTION_TOKENS: readonly string[] = FILE_NAME_TOKENS;
export const FILE_PATH_SELECTION_TOKENS: readonly string[] = FILE_PATH_TOKENS;
export const FILE_NAME_SELECTION_PRESETS: readonly SelectionOption<readonly string[]>[] = [
  { value: ["message_id", "file_name"], label: "消息 ID + 原文件名" },
  { value: ["file_name"], label: "仅原文件名" },
  { value: ["message_id"], label: "仅消息 ID" },
  { value: ["message_id", "caption"], label: "消息 ID + 文案" },
  { value: ["caption", "file_name"], label: "文案 + 原文件名" },
  { value: [], label: "留空（后端回退为消息 ID）" },
];
export const FLAT_DIRECTORY_SELECTION_PRESET: readonly SelectionOption<readonly string[]>[] = [
  { value: [], label: "平铺（无目录层级）" },
];
export const TOKEN_SELECTION_LABELS: Readonly<Record<string, string>> = {
  message_id: "消息 ID（message_id）",
  file_name: "原文件名（file_name）",
  caption: "文案（caption）",
  chat_title: "来源名称（chat_title）",
  media_datetime: "归档日期（media_datetime）",
  media_type: "媒体类型（media_type）",
};

export const MIME_SUBTYPE_SELECTION_PRESETS = {
  "file_formats.audio": ["mpeg", "mp4", "ogg", "wav", "x-wav", "flac", "x-flac", "aac"],
  "file_formats.video": ["mp4", "x-matroska", "webm", "quicktime", "mpeg", "x-msvideo"],
  "file_formats.document": ["pdf", "zip", "x-rar-compressed", "vnd.rar", "x-7z-compressed", "msword", "vnd.openxmlformats-officedocument.wordprocessingml.document", "epub+zip", "octet-stream"],
} as const;
export const MIME_SUBTYPE_SELECTION_LABELS: Readonly<Record<string, string>> = {
  mpeg: "MPEG / MP3", mp4: "MP4 / M4A", ogg: "Ogg", wav: "WAV", "x-wav": "WAV（x-wav）",
  flac: "FLAC", "x-flac": "FLAC（x-flac）", aac: "AAC", "x-matroska": "Matroska / MKV",
  webm: "WebM", quicktime: "QuickTime / MOV", "x-msvideo": "AVI", pdf: "PDF", zip: "ZIP",
  "x-rar-compressed": "RAR（x-rar-compressed）", "vnd.rar": "RAR（vnd.rar）", "x-7z-compressed": "7-Zip",
  msword: "Word（DOC）", "vnd.openxmlformats-officedocument.wordprocessingml.document": "Word（DOCX）",
  "epub+zip": "EPUB", "octet-stream": "通用二进制文件",
};

export const SETTING_SELECTION_HINTS: Readonly<Record<string, string>> = {
  max_download_task: "选择常用并发数；自定义可填写其他正整数，不限制为预设值。",
  max_concurrent_transmissions: "选择常用传输数或自定义正整数；未配置时使用下载任务数 × 5，已连接客户端需重连后采用新预算。",
  start_timeout: "选择常用秒数；自定义可填写其他正整数。",
  forward_limit: "选择常用调用预算；自定义可填写其他正整数。",
  "proxy.port": "选择常用代理端口或自定义 1–65535 的整数。",
  web_port: "选择常用监听端口或自定义 1–65535 的整数；本页只保存配置，重启后采用新值。",
  date_format: "选择常用 Python strftime 日期格式，或自定义；用于 media_datetime 目录，不是下载日期范围。",
  file_name_prefix_split: "分隔符按原字符串保存，包括空格和空字符串；文件名分隔符请避免使用 / 或 \\。",
  file_name_prefix: "选择常用组成或自定义有序 token；可调整顺序、重复添加或删除。留空时后端以消息 ID 命名；旧未知值保留并交由原有校验提醒。",
  "file_formats.audio": "选择全部或勾选 MIME 子类型（不是扩展名）；已有其它格式保留，可删除或添加自定义子类型。",
  "file_formats.video": "选择全部或勾选 MIME 子类型（不是扩展名）；已有其它格式保留，可删除或添加自定义子类型。",
  "file_formats.document": "选择全部或勾选 MIME 子类型（不是扩展名）；已有其它格式保留，可删除或添加自定义子类型。",
};

export function primitiveSelectionPreset(path: string): PrimitiveSelectionPreset | undefined {
  if (Object.hasOwn(NUMBER_SELECTION_PRESETS, path)) {
    const values = NUMBER_SELECTION_PRESETS[path as keyof typeof NUMBER_SELECTION_PRESETS];
    return { kind: "number", options: values.map((value) => ({ value, label: String(value) })) };
  }
  if (Object.hasOwn(STRING_SELECTION_PRESETS, path)) {
    return { kind: "text", options: STRING_SELECTION_PRESETS[path as keyof typeof STRING_SELECTION_PRESETS] };
  }
  return undefined;
}

export function mimeSubtypeSelectionPreset(path: string): readonly string[] | undefined {
  return Object.hasOwn(MIME_SUBTYPE_SELECTION_PRESETS, path)
    ? MIME_SUBTYPE_SELECTION_PRESETS[path as keyof typeof MIME_SUBTYPE_SELECTION_PRESETS]
    : undefined;
}

export function matchingPrimitiveOption(options: readonly SelectionOption<number | string>[], value: unknown) {
  return options.find((option) => Object.is(option.value, value));
}
export function matchingTokenOption(options: readonly SelectionOption<readonly string[]>[], value: readonly string[]) {
  return options.find((option) => JSON.stringify(option.value) === JSON.stringify(value));
}
export function customNumberValue(text: string): number {
  return text === "" ? Number.NaN : Number(text);
}
export function primitiveInputText(value: unknown): string {
  return value == null || (typeof value === "number" && Number.isNaN(value)) ? "" : String(value);
}

/** Token edits are index-based: order, repeats, empty arrays and untouched unknown entries survive. */
export function replaceSelectionToken(tokens: readonly string[], index: number, token: string): string[] {
  return tokens.map((current, position) => position === index ? token : current);
}
export function appendSelectionToken(tokens: readonly string[], token: string): string[] {
  return [...tokens, token];
}
export function removeSelectionToken(tokens: readonly string[], index: number): string[] {
  return tokens.filter((_, position) => position !== index);
}
export function moveSelectionToken(tokens: readonly string[], index: number, destination: number): string[] {
  const next = [...tokens];
  if (index < 0 || index >= next.length || destination < 0 || destination >= next.length) return next;
  const [token] = next.splice(index, 1);
  next.splice(destination, 0, token);
  return next;
}

export type FormatSelectionMode = "all" | "selected";
export function formatSelectionMode(formats: readonly string[]): FormatSelectionMode {
  return formats.length === 1 && formats[0] === "all" ? "all" : "selected";
}
export function selectFormatMode(formats: readonly string[], mode: FormatSelectionMode): string[] {
  return mode === "all" ? ["all"] : formats.filter((format) => format !== "all");
}
export function toggleSelectedFormat(formats: readonly string[], format: string, selected: boolean): string[] {
  const next = selectFormatMode(formats, "selected");
  if (format === "all") return selected ? ["all"] : next;
  return selected ? next.includes(format) ? next : [...next, format] : next.filter((item) => item !== format);
}
export function removeSelectedFormat(formats: readonly string[], index: number): string[] {
  return formats.filter((_, position) => position !== index);
}
export function isCustomMimeSubtype(value: string): boolean {
  return value !== "all" && /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/.test(value);
}
export function appendCustomMimeSubtype(formats: readonly string[], subtype: string): string[] {
  if (!isCustomMimeSubtype(subtype)) return [...formats];
  return toggleSelectedFormat(formats, subtype, true);
}
