/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from "react";
import { kindLabels, ResourceKind } from "../library/model";
import { modelBestTextModel, modelBestVisionModel } from "../modelbest";
import { AdditionalSettings, PathTokensInput } from "./AdditionalSettings";
import {
  SETTINGS_SECTIONS, SUPPORTED_MEDIA_TYPES, FILE_PATH_TOKENS,
  applyUiSettings, clearSettingSecret, isSecretSetting, isSettingLocked,
  publicSettingsConfig, settingOverride, settingsSectionForPath, validateSettings,
} from "../settings";
import {
  BotStatusConfig,
  BotStartupNotificationMode,
  CloudStorageConfig,
  SyncRule,
  MediaType,
  VideoClassifierConfig,
  MODELBEST_API_BASE,
  MODELBEST_DOCS_URL,
  MODELBEST_PROVIDER,
  MODELBEST_TEXT_MODELS,
  MODELBEST_VISION_MODELS,
  defaultVideoClassifier,
  RawSettingsConfig,
  SettingsSaveResult,
  FilePathToken,
} from "../types";
import {
  Bell,
  Check,
  Cloud,
  RefreshCw,
  Save,
  Settings2,
  Sparkles,
} from "lucide-react";

interface ConfigPanelProps {
  config: CloudStorageConfig;
  rawConfig: RawSettingsConfig;
  rule: SyncRule;
  statusConfig: BotStatusConfig;
  vcConfig: VideoClassifierConfig;
  readOnly?: boolean;
  onSaveConfig?: (config: CloudStorageConfig) => void;
  onSaveRule?: (rule: SyncRule) => void;
  onOpenAccounts?: () => void;
  onSaveAll: (
    config: CloudStorageConfig,
    rule: SyncRule,
    statusConfig: BotStatusConfig,
    vcConfig?: VideoClassifierConfig,
    settingsDraft?: RawSettingsConfig,
  ) => Promise<SettingsSaveResult>;
}

export function ConfigPanel({
  config,
  rawConfig,
  rule,
  statusConfig,
  vcConfig,
  readOnly = false,
  onOpenAccounts,
  onSaveAll,
}: ConfigPanelProps) {
  // Local states for cloud storage config
  const [davUrl, setDavUrl] = useState(config.url);
  const [davUser, setDavUser] = useState(config.username);
  const [davPass, setDavPass] = useState("");
  const [settingsDraft, setSettingsDraft] = useState(() => publicSettingsConfig(rawConfig));
  const [draftErrors, setDraftErrors] = useState<Record<string, string>>({});
  const [saveDetails, setSaveDetails] = useState("");
  const [davDir, setDavDir] = useState(config.remoteDir);

  // Local states for Sync rules
  const [mediaTypes, setMediaTypes] = useState<MediaType[]>(rule.mediaTypes);
  const [savePathPattern, setSavePathPattern] = useState(rule.savePathPattern);
  const [filePathPrefix, setFilePathPrefix] = useState<FilePathToken[]>(rule.filePathPrefix);
  const [generateVideoCovers, setGenerateVideoCovers] = useState(
    rule.generateVideoCovers,
  );
  const [startupNotificationMode, setStartupNotificationMode] =
    useState<BotStartupNotificationMode>(statusConfig.startupNotificationMode);
  const [statusChatId, setStatusChatId] = useState(statusConfig.statusChatId);

  // Only newly entered credentials belong in local input state.
  const [vcEnable, setVcEnable] = useState(vcConfig.enable);
  const [vcApiKey, setVcApiKey] = useState("");
  const vcApiKeyConfigured =
    vcConfig.provider === MODELBEST_PROVIDER && vcConfig.apiKeyConfigured === true;
  const [vcModel, setVcModel] = useState(modelBestVisionModel(vcConfig.model));
  const [vcTextModel, setVcTextModel] = useState(modelBestTextModel(vcConfig.textModel));
  const [vcMaxFrames, setVcMaxFrames] = useState(vcConfig.maxFrames);
  const [vcNarrativeFrames, setVcNarrativeFrames] = useState(vcConfig.narrativeFrames);
  const [vcTimeout, setVcTimeout] = useState(vcConfig.timeoutSec);
  const [vcMaxSize, setVcMaxSize] = useState(vcConfig.maxVideoSizeMb);
  const [vcMinConfidence, setVcMinConfidence] = useState(
    vcConfig.minConfidence,
  );
  const [vcTypes, setVcTypes] = useState<ResourceKind[]>(
    vcConfig.resourceTypes,
  );
  const [vcShareSourceText, setVcShareSourceText] = useState(vcConfig.shareSourceText === true);
  const [vcUseSubtitles, setVcUseSubtitles] = useState(vcConfig.useSubtitles === true);
  const [vcOrganize, setVcOrganize] = useState(vcConfig.organizeFolders);

  // Connection testing state
  const [testState, setTestState] = useState<
    "idle" | "checking" | "success" | "failed"
  >("idle");
  const [testMsg, setTestMsg] = useState("");
  useEffect(() => { setTestState("idle"); setTestMsg(""); }, [davUrl, davUser, davPass]);

  // Notification feedbacks
  const [saveFeedback, setSaveFeedback] = useState(false);
  const [section, setSection] = useState("storage");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);

  const changeSettings = (next: RawSettingsConfig) => {
    setSettingsDraft(next); setDirty(true); setSaveFeedback(false);
  };
  const changeValidation = (path: string, message: string) => {
    setDraftErrors((previous) => { const next = { ...previous }; if (message) next[path] = message; else delete next[path]; return next; });
    setDirty(true); setSaveFeedback(false);
  };
  useEffect(() => {
    if (!dirty) setSettingsDraft(publicSettingsConfig(rawConfig));
  }, [rawConfig, dirty]);

  useEffect(() => {
    if (dirty) return;
    setDavUrl(config.url || "");
    setDavUser(config.username || "");
    setDavPass("");
    setDavDir(config.remoteDir || "");
  }, [config, dirty]);

  useEffect(() => {
    if (dirty) return;
    setMediaTypes(rule.mediaTypes || []);
    setSavePathPattern(rule.savePathPattern);
    setFilePathPrefix(rule.filePathPrefix);
    setGenerateVideoCovers(rule.generateVideoCovers);
  }, [rule, dirty]);

  useEffect(() => {
    if (dirty) return;
    setStartupNotificationMode(statusConfig.startupNotificationMode || "off");
    setStatusChatId(statusConfig.statusChatId || "");
  }, [statusConfig, dirty]);

  useEffect(() => {
    if (dirty) return;
    setVcEnable(vcConfig.enable === true);
    setVcApiKey("");
    setVcModel(modelBestVisionModel(vcConfig.model));
    setVcTextModel(modelBestTextModel(vcConfig.textModel));
    setVcMaxFrames(vcConfig.maxFrames || defaultVideoClassifier.maxFrames);
    setVcNarrativeFrames(vcConfig.narrativeFrames || defaultVideoClassifier.narrativeFrames);
    setVcTimeout(vcConfig.timeoutSec || defaultVideoClassifier.timeoutSec);
    setVcMaxSize(
      vcConfig.maxVideoSizeMb || defaultVideoClassifier.maxVideoSizeMb,
    );
    setVcMinConfidence(
      vcConfig.minConfidence ?? defaultVideoClassifier.minConfidence,
    );
    setVcTypes(vcConfig.resourceTypes ?? defaultVideoClassifier.resourceTypes);
    setVcShareSourceText(vcConfig.shareSourceText === true);
    setVcUseSubtitles(vcConfig.useSubtitles === true);
    setVcOrganize(vcConfig.organizeFolders !== false);
  }, [vcConfig, dirty]);

  const handleTestConnection = async (e: React.MouseEvent) => {
    e.preventDefault();
    if (readOnly || saving) return;
    if (!davUrl) {
      setTestState("failed");
      setTestMsg("请填写 WebDAV 服务器地址。");
      return;
    }

    setTestState("checking");
    setTestMsg("正在连接 WebDAV 服务器...");

    try {
      const response = await fetch("/test_webdav", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: davUrl,
          username: davUser,
          password: davPass,
          use_saved_password: !davPass && settingsDraft._settings?.secrets?.["upload_drive.webdav_password"] === true && !settingsDraft._clear_secrets?.includes("upload_drive.webdav_password") && (() => {
            try { return new URL(davUrl).origin === new URL(config.url).origin && davUser === config.username; } catch { return false; }
          })(),
        }),
      });
      const data = await response.json();
      setTestState(response.ok && data.success ? "success" : "failed");
      setTestMsg(
        data.message || (data.success ? "连接测试成功。" : "连接测试失败。"),
      );
    } catch (error) {
      setTestState("failed");
      setTestMsg(error instanceof Error ? error.message : String(error));
    }
  };

  const toggleMediaType = (type: MediaType) => {
    if (mediaTypes.includes(type)) {
      setMediaTypes(mediaTypes.filter((t) => t !== type));
    } else {
      setMediaTypes([...mediaTypes, type]);
    }
  };

  const handleSaveAll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly || saving) return;
    if (Object.keys(draftErrors).length) {
      const [path, message] = Object.entries(draftErrors)[0];
      setSaveError(message); setSection(settingsSectionForPath(path));
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-setting-path="${path}"]`)?.focus());
      return;
    }
    const invalid = e.currentTarget.querySelector<HTMLInputElement>(
      "input:invalid, select:invalid, textarea:invalid",
    );
    if (invalid) {
      const target =
        invalid.closest<HTMLElement>("[data-section]")?.dataset.section;
      if (target) setSection(target);
      const advanced = invalid.closest("details");
      if (advanced) advanced.open = true;
      requestAnimationFrame(() => {
        invalid.focus();
        invalid.reportValidity();
      });
      return;
    }

    const nextConfig = {
      ...config,
      type: settingsDraft.upload_drive?.upload_adapter ?? config.type,
      url: davUrl,
      username: davUser,
      password: davPass,
      remoteDir: davDir,
    } as CloudStorageConfig;

    const nextRule = {
      ...rule,
      mediaTypes,
      savePathPattern,
      filePathPrefix,
      generateVideoCovers,
    } as SyncRule;

    const nextStatusConfig = {
      startupNotificationMode,
      statusChatId: statusChatId.trim(),
    } as BotStatusConfig;

    const nextVcConfig = {
      enable: vcEnable,
      provider: MODELBEST_PROVIDER,
      apiBase: MODELBEST_API_BASE,
      apiKey: vcApiKey.trim(),
      apiKeyConfigured: vcApiKeyConfigured,
      model: modelBestVisionModel(vcModel),
      textModel: modelBestTextModel(vcTextModel),
      maxFrames: Number(vcMaxFrames) || defaultVideoClassifier.maxFrames,
      narrativeFrames: Number(vcNarrativeFrames) || defaultVideoClassifier.narrativeFrames,
      timeoutSec: Number(vcTimeout) || defaultVideoClassifier.timeoutSec,
      maxVideoSizeMb:
        Number(vcMaxSize) || defaultVideoClassifier.maxVideoSizeMb,
      minConfidence: Number(vcMinConfidence),
      resourceTypes: vcTypes,
      transcribe: false,
      shareSourceText: vcShareSourceText,
      useSubtitles: vcUseSubtitles,
      maxAudioSeconds:
        Number(vcConfig.maxAudioSeconds) || defaultVideoClassifier.maxAudioSeconds,
      organizeFolders: vcOrganize,
    } as VideoClassifierConfig;

    if (vcEnable && vcTypes.length === 0) {
      setSaveError("请至少选择一种需要分析的资源类型。");
      setSection("analysis");
      return;
    }
    const errors = validateSettings(applyUiSettings(settingsDraft, nextConfig, nextRule));
    if (errors.length) {
      setSaveError(errors[0].message); setSection(settingsSectionForPath(errors[0].path));
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-setting-path="${errors[0].path}"]`)?.focus());
      return;
    }
    setSaving(true);
    setSaveError("");
    setSaveFeedback(false);
    try {
      const result = await onSaveAll(nextConfig, nextRule, nextStatusConfig, nextVcConfig, settingsDraft);
      if (!result?.config) throw new Error("后台未返回确认后的公开配置，请重新加载核对保存结果。");
      setSettingsDraft(publicSettingsConfig(result.config));
      const restart = result.restart_required;
      setSaveDetails(Array.isArray(restart) && restart.length ? `以下改动需重连或重启：${restart.join("、")}` : restart === true ? "连接相关改动需重新连接或重启后生效。" : "配置已由后台确认；本页不会自动重连或重启服务。");
      setDavPass("");
      setVcApiKey("");
      setSaveFeedback(true);
      setDirty(false);
    } catch (reason) {
      const errors = (reason as { errors?: Array<{ path: string; message: string }> })?.errors;
      if (errors?.length) { setSection(settingsSectionForPath(errors[0].path)); requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-setting-path="${errors[0].path}"]`)?.focus()); }
      setSaveError(
        errors?.length ? errors.map((item) => `${item.path}：${item.message}`).join("；") : reason instanceof Error ? reason.message : "保存失败，请重试。",
      );
    } finally {
      setSaving(false);
    }
  };

  const icons = { storage: Cloud, rules: Settings2, connection: Cloud, analysis: Sparkles, notifications: Bell, messages: Settings2, system: Settings2, advanced: Settings2 };
  const sections = SETTINGS_SECTIONS.map((item) => ({ ...item, icon: icons[item.id] }));
  const additional = (id: Parameters<typeof AdditionalSettings>[0]["section"]) => <AdditionalSettings section={id} config={settingsDraft} onChange={changeSettings} onValidationChange={changeValidation} onOpenAccounts={onOpenAccounts} />;
  const active = sections.find((item) => item.id === section)!;
  return (
    <form
      id="form-config-settings"
      noValidate
      data-unsaved={dirty}
      onSubmit={handleSaveAll}
      onChangeCapture={() => {
        setDirty(true);
        setSaveFeedback(false);
      }}
      className="settings-workspace"
    >
      <nav className="settings-navigation" aria-label="设置分区">
        <div className="library-nav-heading">工作台设置</div>
        {sections.map(({ id, label, icon: Icon }) => (
          <button
            type="button"
            key={id}
            className={`category-link ${section === id ? "active" : ""}`}
            aria-current={section === id ? "true" : undefined}
            onClick={() => setSection(id)}
          >
            <Icon size={19} />
            {label}
          </button>
        ))}
      </nav>
      <div className="settings-main">
        <header className="workspace-page-header">
          <div className="page-heading">
            <div>
              <div className="eyebrow">设置</div>
              <h1>{active.label}</h1>
              <p>{active.description}</p>
            </div>
            <span
              className={`save-state ${dirty ? "unsaved" : ""}`}
              role="status"
            >
              {saving
                ? "正在保存…"
                : dirty
                  ? "有未保存的更改"
                  : saveFeedback
                    ? "已保存"
                    : "当前配置"}
            </span>
          </div>
        </header>
        <div className="settings-scroll">
          <fieldset disabled={saving || readOnly} className="settings-fields">
            <section
              hidden={section !== "storage"}
              data-section="storage"
              className="settings-section"
              aria-label="云盘连接设置"
            >
              <div className="section-title">
                <h2>上传方式与清理</h2>
                <p>选择实际使用的适配器；未处理的选项保留但不可编辑。</p>
              </div>
              {additional("storage")}
              <div className="section-title">
                <h2>WebDAV 连接</h2>
                <p>仅 WebDAV 适配器使用这些连接参数；其他适配器保留配置，但不使用此连接。</p>
              </div>
              <div className="field-grid">
                <Field
                  label="服务器地址"
                  path="upload_drive.webdav_url" settings={settingsDraft}
                  wide
                  hint="填写完整的 WebDAV 服务地址。"
                >
                  <input
                    type="url"
                    value={davUrl}
                    onChange={(event) => setDavUrl(event.target.value)}
                    placeholder="https://cloud.example.com/dav"
                  />
                </Field>
                <Field label="账号" path="upload_drive.webdav_username" settings={settingsDraft}>
                  <input
                    autoComplete="username"
                    value={davUser}
                    onChange={(event) => setDavUser(event.target.value)}
                  />
                </Field>
                <Field label="密码" path="upload_drive.webdav_password" settings={settingsDraft} hint={settingsDraft._settings?.secrets?.["upload_drive.webdav_password"] ? "已配置；留空保存保留现有密码，不回显服务器凭据。" : "尚未配置；仅提交新输入的密码。"}>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={davPass}
                    onChange={(event) => setDavPass(event.target.value)}
                  />
                </Field>
                <Field label="远端根目录" path="upload_drive.remote_dir" settings={settingsDraft} wide hint="资源将归档在这个目录下；空字符串表示远端根目录。">
                  <input
                    value={davDir}
                    onChange={(event) => setDavDir(event.target.value)}
                    placeholder="telegram"
                  />
                </Field>
              </div>
              <div className="secret-setting-status">
                <span className="muted">{settingsDraft._clear_secrets?.includes("upload_drive.webdav_password") ? "已安排清除 WebDAV 密码。" : "WebDAV 密码仅在专用输入框中更新。"}</span>
                <button type="button" className="text-button" data-clear-secret="upload_drive.webdav_password" disabled={isSettingLocked(settingsDraft, "upload_drive.webdav_password")} onClick={() => {
                  setDavPass("");
                  if (settingsDraft._clear_secrets?.includes("upload_drive.webdav_password")) changeSettings({ ...settingsDraft, _clear_secrets: settingsDraft._clear_secrets.filter((path) => path !== "upload_drive.webdav_password") });
                  else changeSettings(clearSettingSecret(settingsDraft, "upload_drive.webdav_password"));
                }}>{settingsDraft._clear_secrets?.includes("upload_drive.webdav_password") ? "撤销清除" : "清除已保存的 WebDAV 密码"}</button>
              </div>
              <div className="connection-test">
                <button
                  type="button"
                  id="btn-test-dav-conn"
                  className="button"
                  disabled={testState === "checking"}
                  onClick={handleTestConnection}
                >
                  <RefreshCw
                    size={17}
                    className={testState === "checking" ? "spin" : ""}
                  />
                  {testState === "checking" ? "测试中…" : "测试连接"}
                </button>
                {testState !== "idle" && (
                  <p
                    role={testState === "failed" ? "alert" : "status"}
                    className={testState === "failed" ? "danger-text" : "muted"}
                  >
                    {testMsg}
                  </p>
                )}
              </div>
            </section>
            <section
              hidden={section !== "rules"}
              data-section="rules"
              className="settings-section"
              aria-label="下载规则设置"
            >
              <div className="section-title">
                <h2>同步哪些媒体</h2>
                <p>选择 Telegram 下载器接收的媒体类型。</p>
              </div>
              <div className="choice-grid">
                {SUPPORTED_MEDIA_TYPES.map(([key, label]) => (
                  <label
                    key={key}
                    className={`choice-card ${mediaTypes.includes(key as MediaType) ? "chosen" : ""}`}
                  >
                    <input
                      type="checkbox"
                      data-setting-path="media_types"
                      disabled={isSettingLocked(settingsDraft, "media_types")}
                      checked={mediaTypes.includes(key as MediaType)}
                      onChange={() => toggleMediaType(key as MediaType)}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <label className="toggle-row">
                <span>
                  <strong>下载后自动保存视频封面</strong>
                  <small>
                    截取视频约 10%
                    处的画面，以“视频名.mp4.cover.jpg”保存在视频旁并一起上传。不依赖
                    AI 分析，已有封面不会覆盖。
                  </small>
                </span>
                <input
                  type="checkbox"
                  aria-label="下载后自动保存视频封面"
                  data-setting-path="generate_video_covers"
                  disabled={isSettingLocked(settingsDraft, "generate_video_covers")}
                  checked={generateVideoCovers}
                  onChange={(event) =>
                    setGenerateVideoCovers(event.target.checked)
                  }
                />
              </label>
              <div className="section-title">
                <h2>归档目录</h2>
                <p>定义来源、日期和媒体类型的层级。</p>
              </div>
              <div className="pattern-options">
                {[
                  [
                    "channel_media",
                    "按来源与媒体类型",
                    "[来源] / [媒体类型] / 文件",
                  ],
                  ["channel_date", "按来源与月份", "[来源] / [年-月] / 文件"],
                  ["date_channel", "按月份与来源", "[年-月] / [来源] / 文件"],
                ].map(([key, label, example]) => (
                  <label
                    key={key}
                    className={`choice-card ${savePathPattern === key ? "chosen" : ""}`}
                  >
                    <input
                      type="radio"
                      name="save-pattern"
                      data-setting-path="file_path_prefix.preset"
                      disabled={isSettingLocked(settingsDraft, "file_path_prefix")}
                      checked={savePathPattern === key}
                      onChange={() =>
                        setSavePathPattern(key as SyncRule["savePathPattern"])
                      }
                    />
                    <span>
                      <strong>{label}</strong>
                      <small>
                        {davDir || "根目录"} / {example}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
              <label className={`choice-card ${savePathPattern === "custom" ? "chosen" : ""}`}><input type="radio" name="save-pattern" data-setting-path="file_path_prefix.custom" checked={savePathPattern === "custom"} disabled={isSettingLocked(settingsDraft, "file_path_prefix")} onChange={() => setSavePathPattern("custom")} /><span><strong>自定义 / 保留当前层级</strong><small>原有合法层级不会因保存其他分区而改变。</small></span></label>
              {savePathPattern === "custom" && <Field label="自定义归档目录层级" hint={`通过下拉行选择目录内容，按顺序组成层级；支持 ${FILE_PATH_TOKENS.join("、")}，可增删、上移 / 下移；空列表为平铺。原有顺序、重复和旧值在主动修改前保留。`}><PathTokensInput value={filePathPrefix} disabled={isSettingLocked(settingsDraft, "file_path_prefix")} onChange={(value) => { setFilePathPrefix(value as FilePathToken[]); setDirty(true); setSaveFeedback(false); }} /></Field>}
              {additional("rules")}
            </section>
            <section hidden={section !== "connection"} data-section="connection" className="settings-section" aria-label="Telegram 连接设置"><div className="section-title"><h2>共享连接配置</h2></div>{additional("connection")}</section>
            <section
              hidden={section !== "analysis"}
              data-section="analysis"
              className="settings-section"
              aria-label="资源分析设置"
            >
              <div className="section-title">
                <h2>ModelBest 官方服务</h2>
                <p>当前接入图像/视频与文本，语音转写已停用。</p>
                <p>
                  当前可用型号未包含语音识别（ASR）；音频下载、归档和历史结果保持不变。
                  {" "}<a href={MODELBEST_DOCS_URL} target="_blank" rel="noreferrer">ModelBest 官方 API 文档</a>
                </p>
              </div>
              <label className="toggle-row">
                <span>
                  <strong>启用资源智能分析</strong>
                  <small>
                    视觉型号分析视频与图片，文本型号分析文档和选取的文本证据。
                    保留资源类别、NSFW 独立分类与细分。
                  </small>
                </span>
                <input
                  type="checkbox"
                  data-setting-path="video_classifier.enable" disabled={isSettingLocked(settingsDraft, "video_classifier.enable")} checked={vcEnable}
                  onChange={(event) => setVcEnable(event.target.checked)}
                />
              </label>
              <div className="analysis-workflow">
                <span>
                  <b>1</b>提取内容证据
                </span>
                <span>
                  <b>2</b>识别资源类别
                </span>
                <span>
                  <b>3</b>按类别生成简介
                </span>
              </div>
              <div className="field-grid">
                <Field label="服务提供方" hint="ModelBest 官方 API，固定接入。">
                  <input aria-label="服务提供方" value={MODELBEST_PROVIDER} readOnly />
                </Field>
                <Field label="模型服务地址" wide>
                  <input
                    type="url"
                    aria-label="模型服务地址"
                    value={MODELBEST_API_BASE}
                    readOnly
                  />
                </Field>
                <Field
                  label="API Key" path="video_classifier.api_key" settings={settingsDraft}
                  wide
                  hint={vcApiKeyConfigured
                    ? "已配置 ModelBest Key（服务器或环境变量）。留空保存保留现有配置，输入框始终不回显已保存的密钥。"
                    : "尚未配置 ModelBest Key。填写官方 Key，或由服务器提供 MODELBEST_API_KEY；输入框不回显服务器密钥。"}
                >
                  <input
                    type="password"
                    aria-label="API Key"
                    autoComplete="new-password"
                    data-key-configured={vcApiKeyConfigured}
                    value={vcApiKey}
                    onChange={(event) => setVcApiKey(event.target.value)}
                  />
                </Field>
                <Field label="视觉型号" path="video_classifier.model" settings={settingsDraft} hint="图像/视频理解默认首选 35B-A3B；1B 用于低延迟。">
                  <select
                    aria-label="视觉型号"
                    value={vcModel}
                    onChange={(event) => setVcModel(modelBestVisionModel(event.target.value))}
                  >
                    {MODELBEST_VISION_MODELS.map((model, index) => (
                      <option key={model} value={model}>{model}{index === 0 ? "（默认首选）" : "（低延迟）"}</option>
                    ))}
                  </select>
                </Field>
                <Field label="文本型号" path="video_classifier.text_model" settings={settingsDraft} hint="用于纯文本证据与资源简介，默认 MiniCPM5-2B。">
                  <select
                    aria-label="文本型号"
                    value={vcTextModel}
                    onChange={(event) => setVcTextModel(modelBestTextModel(event.target.value))}
                  >
                    {MODELBEST_TEXT_MODELS.map((model, index) => (
                      <option key={model} value={model}>{model}{index === 0 ? "（默认）" : ""}</option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="section-title">
                <h2>分析资源范围</h2>
                <p>未选中的类型仍可同步，但不会自动生成内容分析。</p>
              </div>
              <div className="choice-grid">
                {(
                  [
                    "video",
                    "image",
                    "audio",
                    "document",
                    "archive",
                    "software",
                  ] as ResourceKind[]
                ).map((kind) => (
                  <label
                    key={kind}
                    className={`choice-card ${vcTypes.includes(kind) ? "chosen" : ""}`}
                  >
                    <input
                      type="checkbox"
                      data-setting-path="video_classifier.resource_types" disabled={isSettingLocked(settingsDraft, "video_classifier.resource_types")} checked={vcTypes.includes(kind)}
                      onChange={() =>
                        setVcTypes((current) =>
                          current.includes(kind)
                            ? current.filter((item) => item !== kind)
                            : [...current, kind],
                        )
                      }
                    />
                    {kindLabels[kind]}
                  </label>
                ))}
              </div>
              <div className="field-grid">
                <Field
                  label="分类置信度阈值" path="video_classifier.min_confidence" settings={settingsDraft}
                  hint="低于此值的结果进入待确认，不强行归类。"
                >
                  <input
                    type="number"
                    min="0"
                    max="1"
                    step="0.05"
                    value={vcMinConfidence}
                    onChange={(event) =>
                      setVcMinConfidence(Number(event.target.value))
                    }
                  />
                </Field>
                <Field label="单文件分析上限（MB）" path="video_classifier.max_file_size_mb" settings={settingsDraft}>
                  <input
                    type="number"
                    min="1"
                    value={vcMaxSize}
                    onChange={(event) =>
                      setVcMaxSize(Number(event.target.value))
                    }
                  />
                </Field>
              </div>
              <label className="toggle-row compact">
                <span>
                  <strong>按分析分类组织新上传文件</strong>
                  <small>重新分析已归档文件时不会移动其云端位置。</small>
                </span>
                <input
                  type="checkbox"
                  data-setting-path="video_classifier.organize_folders" disabled={isSettingLocked(settingsDraft, "video_classifier.organize_folders")} checked={vcOrganize}
                  onChange={(event) => setVcOrganize(event.target.checked)}
                />
              </label>
              <details className="advanced-settings">
                <summary>采样与处理参数</summary>
                <div className="field-grid">
                  <Field
                    label="分类采样帧数" path="video_classifier.max_frames" settings={settingsDraft}
                    hint="分类识别与核验使用的概览帧数；剧情整理另外按下方预算读取时间段画面。"
                  >
                    <input
                      type="number"
                      min="1"
                      max="16"
                      value={vcMaxFrames}
                      onChange={(event) =>
                        setVcMaxFrames(Number(event.target.value))
                      }
                    />
                  </Field>
                  <Field label="剧情采样帧数" path="video_classifier.narrative_frames" settings={settingsDraft} hint="默认24帧，最多8个时间窗，每窗包含局部前后画面。更多画面会增加模型费用，仍不等于完整观看；语音转写已停用。">
                    <input type="number" min="6" max="24" value={vcNarrativeFrames}
                      onChange={(event) => setVcNarrativeFrames(Number(event.target.value))} />
                  </Field>
                  <Field
                    label="请求超时（秒）" path="video_classifier.timeout" settings={settingsDraft}
                    hint="按分类、简介分别计时；临时错误最多重试一次，重试等待上限翻倍（最多 300 秒），可能产生额外模型调用费用。"
                  >
                    <input
                      type="number"
                      min="1"
                      value={vcTimeout}
                      onChange={(event) =>
                        setVcTimeout(Number(event.target.value))
                      }
                    />
                  </Field>
                </div>
                <label className="toggle-row compact">
                  <span><strong>允许将 Telegram 文案用于分析</strong>
                    <small>默认关闭。开启并保存后，后续分析会将已保存的消息文案发送到 ModelBest 官方服务作为待核实线索；不附带聊天 ID 或频道名称字段。原文仍独立保存。</small></span>
                  <input type="checkbox" data-setting-path="video_classifier.share_source_text" disabled={isSettingLocked(settingsDraft, "video_classifier.share_source_text")} checked={vcShareSourceText} onChange={(event) => setVcShareSourceText(event.target.checked)} />
                </label>
                <label className="toggle-row compact">
                  <span><strong>读取本地字幕用于分析</strong>
                    <small>默认关闭。开启后优先读取内嵌或同名 SRT/VTT 字幕，并将选取的字幕文本发送到 ModelBest 官方服务。无可用字幕时仅使用画面与已选文本证据；字幕可能错配，需与其他证据核验。</small></span>
                  <input type="checkbox" data-setting-path="video_classifier.use_subtitles" disabled={isSettingLocked(settingsDraft, "video_classifier.use_subtitles")} checked={vcUseSubtitles} onChange={(event) => setVcUseSubtitles(event.target.checked)} />
                </label>
              </details>
            </section>
            <section
              hidden={section !== "notifications"}
              data-section="notifications"
              className="settings-section"
              aria-label="通知设置"
            >
              <div className="section-title">
                <h2>启动通知</h2>
                <p>控制 Bot 启动时的状态消息，不影响资源同步。</p>
              </div>
              <div className="pattern-options">
                {[
                  ["off", "不发送", "保持安静，不发送启动状态。"],
                  ["admin", "发送给管理员", "使用已配置的 Bot 管理员。"],
                  [
                    "status_chat",
                    "发送到指定会话",
                    "将运行状态集中发送到指定聊天。",
                  ],
                ].map(([key, label, description]) => (
                  <label
                    key={key}
                    className={`choice-card ${startupNotificationMode === key ? "chosen" : ""}`}
                  >
                    <input
                      type="radio"
                      name="startup-notification"
                      data-setting-path="bot_startup_notification_mode"
                      disabled={isSettingLocked(settingsDraft, "bot_startup_notification_mode")}
                      checked={startupNotificationMode === key}
                      onChange={() =>
                        setStartupNotificationMode(
                          key as BotStartupNotificationMode,
                        )
                      }
                    />
                    <span>
                      <strong>{label}</strong>
                      <small>{description}</small>
                    </span>
                  </label>
                ))}
              </div>
              {startupNotificationMode === "status_chat" && (
                <Field
                  path="bot_status_chat_id" settings={settingsDraft}
                  label="状态会话 ID"
                  hint="填写 Bot 有权限发送消息的聊天 ID。"
                >
                  <input
                    value={statusChatId}
                    onChange={(event) => setStatusChatId(event.target.value)}
                    placeholder="-100…"
                  />
                </Field>
              )}
              {additional("notifications")}
            </section>
            <section hidden={section !== "messages"} data-section="messages" className="settings-section" aria-label="消息处理设置"><div className="section-title"><h2>文案与 Telegram 上传处理</h2></div>{additional("messages")}</section>
            <section hidden={section !== "system"} data-section="system" className="settings-section" aria-label="系统与访问设置"><div className="section-title"><h2>运行参数与 Web 访问</h2></div>{additional("system")}</section>
            <section hidden={section !== "advanced"} data-section="advanced" className="settings-section" aria-label="高级配置设置">{additional("advanced")}</section>
          </fieldset>
        </div>
        <footer className="settings-savebar">
          <div aria-live="polite">
            {saveError ? (
              <p role="alert" className="danger-text">
                {saveError}
              </p>
            ) : saveFeedback ? (
              <div>
                <span className="success-text">
                  <Check size={17} />
                  设置已成功保存
                </span>
                <p className="muted">{saveDetails}</p>
              </div>
            ) : (
              <p className="muted">
                切换分区不会丢失修改，保存将应用所有分区。
              </p>
            )}
          </div>
          <button
            id="btn-save-config"
            className="button primary"
            type="submit"
            disabled={saving || readOnly}
          >
            {saving ? (
              <RefreshCw size={17} className="spin" />
            ) : (
              <Save size={17} />
            )}
            {saving ? "正在保存…" : "保存设置"}
          </button>
        </footer>
      </div>
    </form>
  );
}

function Field({
  label,
  children,
  hint,
  wide = false,
  path,
  settings,
}: {
  label: string;
  children: React.ReactNode;
  hint?: string;
  wide?: boolean;
  path?: string;
  settings?: RawSettingsConfig;
}) {
  const override = settings && path ? settingOverride(settings, path) : undefined;
  const control = path && React.isValidElement(children) ? React.cloneElement(children as React.ReactElement<any>, { "data-setting-path": path, ...(override ? { disabled: true, ...(!isSecretSetting(path) && override.value !== undefined ? { value: override.value } : {}) } : {}) }) : children;
  return (
    <label className={`form-field ${wide ? "field-wide" : ""}`}>
      <span>{label}</span>
      {control}
      {override ? <small>由 {override.source} 覆盖；显示实际生效值，此项只读。</small> : hint && <small>{hint}</small>}
    </label>
  );
}
