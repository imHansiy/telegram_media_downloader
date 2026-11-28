/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface TelegramAccount {
  id: string;
  profileId?: string;
  profileName?: string;
  userId?: string;
  phoneNumber: string;
  username: string;
  firstName: string;
  status: "connected" | "disconnected" | "connecting";
  sessionName: string;
  createdAt: string;
  hasSession?: boolean;
  isRunning?: boolean;
  runtimeStatus?:
    | "starting"
    | "running"
    | "stopping"
    | "stopped"
    | "error"
    | string;
  runtimeMessage?: string;
  botRunning?: boolean;
  runtimeEnabled?: boolean;
  botAccess?: BotAccessConfig;
}

export type MediaType = "photo" | "video" | "document" | "audio" | "voice" | "video_note";
export type FilePathToken = "chat_title" | "media_datetime" | "media_type";
export type FileNameToken = "message_id" | "file_name" | "caption";
export type UploadAdapter = "webdav" | "rclone" | "aligo";

export interface SyncRule {
  mediaTypes: MediaType[];
  savePathPattern: "channel_media" | "channel_date" | "date_channel" | "custom";
  filePathPrefix: FilePathToken[];
  generateVideoCovers: boolean;
}

export interface CloudStorageConfig {
  // Unknown historical adapters are retained until explicitly changed.
  type: UploadAdapter | (string & {});
  url: string;
  username: string;
  password?: string; // Newly entered only; stored credentials are never echoed.
  remoteDir: string;
}

export interface SettingsMetadata {
  revision?: string;
  secrets?: Record<string, boolean>;
  overrides?: Record<string, { source: string; value?: unknown }>;
  restart_fields?: string[];
}

export interface RawSettingsConfig {
  [key: string]: any;
  _settings?: SettingsMetadata;
  _clear_secrets?: string[];
}

export interface SettingsFieldError {
  path: string;
  message: string;
}

export interface SettingsSaveResult {
  config: RawSettingsConfig;
  changed_fields?: string[];
  restart_required?: string[] | boolean;
}

export type BotAccessMode = "self" | "allowed" | "public";

export interface BotAccessConfig {
  mode: BotAccessMode;
  allowedUsers: string[];
}

export type BotStartupNotificationMode = "off" | "admin" | "status_chat";

export const MODELBEST_PROVIDER = "modelbest";
export const MODELBEST_API_BASE = "https://api.modelbest.ai/v1";
export const MODELBEST_DOCS_URL =
  "https://platform.modelbest.ai/console/docs/api/multimodal";
export const MODELBEST_VISION_MODELS = [
  "MiniCPM-V-4.7-35B-A3B",
  "MiniCPM-V-4.7-1B",
] as const;
export const MODELBEST_TEXT_MODELS = ["MiniCPM5-2B", "MiniCPM5-1B"] as const;

export interface VideoClassifierConfig {
  enable: boolean;
  provider: "modelbest";
  apiBase: string;
  apiKey: string; // Only a newly entered key; server credentials are never echoed.
  apiKeyConfigured: boolean;
  model: string; // Visual model.
  textModel: string;
  maxFrames: number;
  narrativeFrames: number;
  timeoutSec: number;
  maxVideoSizeMb: number;
  minConfidence: number;
  resourceTypes: import("./library/model").ResourceKind[];
  transcribe: boolean;
  shareSourceText: boolean;
  useSubtitles: boolean;
  maxAudioSeconds: number;
  organizeFolders: boolean;
}

export const defaultVideoClassifier: VideoClassifierConfig = {
  enable: false,
  provider: MODELBEST_PROVIDER,
  apiBase: MODELBEST_API_BASE,
  apiKey: "",
  apiKeyConfigured: false,
  model: MODELBEST_VISION_MODELS[0],
  textModel: MODELBEST_TEXT_MODELS[0],
  maxFrames: 6,
  narrativeFrames: 24,
  timeoutSec: 60,
  maxVideoSizeMb: 2048,
  minConfidence: 0.65,
  resourceTypes: ["video", "image", "audio", "document", "archive", "software"],
  transcribe: false,
  shareSourceText: false,
  useSubtitles: false,
  maxAudioSeconds: 180,
  organizeFolders: true,
};

export interface BotStatusConfig {
  startupNotificationMode: BotStartupNotificationMode;
  statusChatId: string;
}

export interface SyncTask {
  id: string;
  profileId?: string;
  type: MediaType;
  sourceId: string; // e.g. "@durov" or "t.me/c/12345/2"
  sourceName: string; // Friendly name of channel
  filename: string;
  sizeBytes: number;
  createdAt: string;
  downloadProgress: number; // 0 to 100
  uploadProgress: number; // 0 to 100
  phase?: string; // Backend-verified workflow stage, independent of byte percentages.
  phaseLabel?: string;
  status:
    | "pending"
    | "downloading"
    | "uploading"
    | "syncing"
    | "completed"
    | "paused"
    | "failed"
    | "upload_failed";
  aiStatus?: string; // AI 分类阶段：抽帧中 / 语音转写中 / AI 识图中 / 分类完成:nsfw/子类
  aiSummary?: string; // 按内容分类生成的资源简介
  aiTags?: string[]; // AI 内容标签
  speedKb: number; // Download / Upload current combined transfer speed
  remotePath: string; // Target location on cloud drive
  errorMsg?: string;
}

export interface CompletedFile {
  id: string;
  profileId?: string;
  name: string;
  type: MediaType;
  sizeBytes: number;
  completedAt: string;
  remotePath: string;
  relativePath?: string; // 真实目录结构（含 AI 类别层），用于文件夹分组
  aiSummary?: string; // AI 生成的视频一句话简介
  sourceName: string;
  sourceId: string;
}

export interface Level2Folder {
  name: string; // e.g. "Photos", "Videos", "Documents"
  files: CompletedFile[];
}

export interface Level1Folder {
  id: string;
  name: string; // e.g. "@durov_channel", "Crypto News" (usually Channel/source name or Date)
  latestCompletedAt: string; // ISO date string for sorting level 1
  subFolders: {
    [subFolderName: string]: Level2Folder;
  };
}
