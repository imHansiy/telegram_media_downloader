/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useMemo, useState, useRef } from "react";
import { fetchBootstrap } from "./bootstrap";
import { applyUiSettings, cloudFromSettings, ruleFromSettings, effectiveSetting, effectiveSettingsConfig, publicSettingsConfig, preserveSettingsOverrides, settingsSubmission, validateSettings, SettingsRequestError } from "./settings";
import {
  applyVideoClassifierConfig,
  publicModelBestConfig,
  videoClassifierFromConfig,
} from "./modelbest";
import {
  Activity,
  CloudLightning,
  FolderOpen,
  Info,
  Moon,
  Settings2,
  Sun,
  Users,
  X,
} from "lucide-react";
import { AccountManager } from "./components/AccountManager";
import { ConfigPanel } from "./components/ConfigPanel";
import { FileManager } from "./components/FileManager";
import { TaskTable } from "./components/TaskTable";
import { buildDashboardTasks } from "./taskModel";
import { botReceiverConflictNotice, initialTaskFeedState, startTaskFeed } from "./taskFeed";
import type { TaskFeedController } from "./taskFeed";
import {
  BotAccessConfig,
  BotStatusConfig,
  CloudStorageConfig,
  SyncRule,
  TelegramAccount,
  VideoClassifierConfig,
  defaultVideoClassifier,
  RawSettingsConfig,
  SettingsSaveResult,
} from "./types";

type ActiveTab = "dashboard" | "files" | "config" | "accounts";

interface BootstrapPayload {
  version: string;
  config: Record<string, any>;
  account: {
    logged_in: boolean;
    session_exists: boolean;
    account: TelegramAccount | null;
    accounts?: TelegramAccount[];
    botReceiver?: { pollError?: unknown } | null;
  };
}

const defaultCloudConfig: CloudStorageConfig = {
  type: "rclone",
  url: "",
  username: "",
  password: "",
  remoteDir: "",
};

const defaultRule: SyncRule = {
  mediaTypes: ["photo", "video", "document", "audio", "voice", "video_note"],
  savePathPattern: "channel_date",
  filePathPrefix: ["chat_title", "media_datetime"],
  generateVideoCovers: true,
};

const defaultBotAccess: BotAccessConfig = {
  mode: "self",
  allowedUsers: [],
};

const defaultBotStatus: BotStatusConfig = {
  startupNotificationMode: "off",
  statusChatId: "",
};

function cloudFromConfig(config: Record<string, any>): CloudStorageConfig {
  return cloudFromSettings(config);
}

function ruleFromConfig(config: Record<string, any>): SyncRule {
  return ruleFromSettings(config);
}

function botAccessFromConfig(config: Record<string, any>): BotAccessConfig {
  const configuredMode = config.bot_download_access_mode;
  let mode: BotAccessConfig["mode"] = "self";
  const allowedUsers = Array.isArray(config.allowed_user_ids)
    ? config.allowed_user_ids.map(String)
    : [];

  if (
    configuredMode === "self" ||
    configuredMode === "allowed" ||
    configuredMode === "public"
  ) {
    mode = configuredMode;
  } else if (config.bot_allow_public_download) {
    mode = "public";
  } else if (allowedUsers.length > 0) {
    mode = "allowed";
  }

  return {
    mode,
    allowedUsers,
  };
}

function botStatusFromConfig(config: Record<string, any>): BotStatusConfig {
  const configuredMode = effectiveSetting(config, { path: "bot_startup_notification_mode", defaultValue: "off" });
  const mode =
    configuredMode === "admin" ||
    configuredMode === "status_chat" ||
    configuredMode === "off"
      ? configuredMode
      : defaultBotStatus.startupNotificationMode;

  return {
    startupNotificationMode: mode,
    statusChatId: String(effectiveSetting(config, { path: "bot_status_chat_id", defaultValue: "" }) ?? ""),
  };
}

function applyUiConfig(currentConfig: Record<string, any>, cloud: CloudStorageConfig, rule: SyncRule): Record<string, any> {
  return applyUiSettings(currentConfig, cloud, rule);
}

function applyBotAccessConfig(
  currentConfig: Record<string, any>,
  botAccess: BotAccessConfig,
): Record<string, any> {
  return {
    ...currentConfig,
    bot_download_access_mode: botAccess.mode,
    bot_allow_public_download: botAccess.mode === "public",
    allowed_user_ids: botAccess.allowedUsers,
  };
}

function applyBotStatusConfig(
  currentConfig: Record<string, any>,
  statusConfig: BotStatusConfig,
): Record<string, any> {
  return {
    ...currentConfig,
    bot_startup_notification_mode: statusConfig.startupNotificationMode,
    bot_status_chat_id: statusConfig.statusChatId.trim(),
  };
}

function tabFromPath(): ActiveTab {
  if (window.location.pathname.includes("config")) return "config";
  if (
    window.location.pathname.includes("tg_login") ||
    window.location.pathname.includes("accounts")
  )
    return "accounts";
  if (window.location.pathname.includes("tasks")) return "dashboard";
  return "files";
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || data.success === false || data.status === "error") {
    throw new SettingsRequestError(data.message || "Request failed", Array.isArray(data.errors) ? data.errors : []);
  }
  return data;
}

export default function App() {
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    localStorage.getItem("tg_sync_theme") === "light" ? "light" : "dark",
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => tabFromPath());
  const [taskFeed, setTaskFeed] = useState(initialTaskFeedState);
  const taskFeedController = useRef<TaskFeedController | null>(null);
  const [receiverNotice, setReceiverNotice] = useState("");
  const { connection, liveTasks, terminalTasks } = taskFeed;
  const [version, setVersion] = useState("...");
  const [rawConfig, setRawConfig] = useState<Record<string, any>>({});
  const [cloudConfig, setCloudConfig] =
    useState<CloudStorageConfig>(defaultCloudConfig);
  const [syncRule, setSyncRule] = useState<SyncRule>(defaultRule);
  const [botAccess, setBotAccess] = useState<BotAccessConfig>(defaultBotAccess);
  const [botStatus, setBotStatus] = useState<BotStatusConfig>(defaultBotStatus);
  const [videoClassifier, setVideoClassifier] = useState<VideoClassifierConfig>(
    defaultVideoClassifier,
  );
  const [accounts, setAccounts] = useState<TelegramAccount[]>([]);
  const [sessionExists, setSessionExists] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [bootstrapState, setBootstrapState] = useState<"loading" | "ready" | "error">("loading");
  const [bootstrapError, setBootstrapError] = useState("");
  const initialBootstrapUsed = useRef(false);
  const [apiVerified, setApiVerified] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("light-mode", theme === "light");
    localStorage.setItem("tg_sync_theme", theme);
  }, [theme]);

  useEffect(() => {
    const currentPath = window.location.pathname;
    const onPopState = () => {
      if (
        document.querySelector('[data-unsaved="true"]') &&
        !window.confirm("设置尚未保存，确定离开并放弃修改吗？")
      ) {
        window.history.pushState({}, "", currentPath);
        return;
      }
      setActiveTab(tabFromPath());
      setStatusMessage("");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [activeTab]);
  useEffect(() => {
    if (!statusMessage) return;
    const timer = setTimeout(() => setStatusMessage(""), 8000);
    return () => clearTimeout(timer);
  }, [statusMessage]);

  const applyAccountStatus = (accountStatus: BootstrapPayload["account"]) => {
    setReceiverNotice(botReceiverConflictNotice(accountStatus.botReceiver?.pollError));
    const accountList = Array.isArray(accountStatus.accounts)
      ? accountStatus.accounts
      : [];
    const account = accountStatus.account;
    setSessionExists(accountStatus.session_exists);
    if (accountList.length > 0) {
      setAccounts(accountList);
    } else if (account) {
      setAccounts([account]);
    } else {
      setAccounts([]);
    }
  };

  const loadBootstrap = async () => {
    setBootstrapState("loading");
    setBootstrapError("");
    try {
    let initial: BootstrapPayload | null = null;
    if (!initialBootstrapUsed.current) {
      initialBootstrapUsed.current = true;
      try {
        const text = document.getElementById("app-bootstrap")?.textContent;
        const candidate = text ? JSON.parse(text) : null;
        if (candidate?.config && candidate?.account) {
          initial = { ...candidate, config: publicSettingsConfig(publicModelBestConfig(candidate.config)) };
          const embedded = document.getElementById("app-bootstrap");
          if (embedded) embedded.textContent = ""; // Stale embedded secrets have no further purpose.
        }
      } catch { /* Fall back to the authenticated endpoint. */ }
    }
    const payload = initial || await fetchBootstrap<BootstrapPayload>();
    if (!initial) setApiVerified(true);
    else {
      void fetchBootstrap<BootstrapPayload>().then(() => setApiVerified(true)).catch(() => {
        setBootstrapError("已显示服务器保存的数据，但浏览器后台接口未响应。为避免保存结果不明，暂时只读；可在 Chrome 中编辑，或刷新重试。");
      });
    }
    const publicConfig = publicSettingsConfig(publicModelBestConfig(payload.config || {}));
    setVersion(payload.version);
    setRawConfig(publicConfig);
    setCloudConfig(cloudFromConfig(publicConfig));
    setSyncRule(ruleFromConfig(publicConfig));
    setBotAccess(botAccessFromConfig(publicConfig));
    setBotStatus(botStatusFromConfig(publicConfig));
    setVideoClassifier(videoClassifierFromConfig(effectiveSettingsConfig(publicConfig)));
    applyAccountStatus(payload.account);
    setBootstrapState("ready");
    } catch (error) {
      setBootstrapState("error");
      setBootstrapError(error instanceof Error ? error.message : "账户和配置加载失败");
      throw error;
    }
  };

  useEffect(() => {
    loadBootstrap().catch((error) => setStatusMessage(error.message));
  }, []);

  useEffect(() => {
    // Web 服务会先于 Telegram runtime 就绪；定时刷新让账号卡片自动收敛到真实运行状态。
    const intervalId = window.setInterval(() => {
      fetch("/api/account/status")
        .then((response) => response.json())
        .then(applyAccountStatus)
        .catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(intervalId);
  }, []);

  useEffect(() => {
    const controller = startTaskFeed({ onChange: setTaskFeed, polling: activeTab === "dashboard" });
    taskFeedController.current = controller;
    return () => { taskFeedController.current = null; controller.stop(); };
  }, []);

  useEffect(() => {
    taskFeedController.current?.setPolling(activeTab === "dashboard");
  }, [activeTab]);

  const saveConfig = async (
    cloud: CloudStorageConfig,
    rule: SyncRule,
    statusConfig: BotStatusConfig,
    vcConfig?: VideoClassifierConfig,
    settingsDraft?: RawSettingsConfig,
  ): Promise<SettingsSaveResult> => {
    if (bootstrapState !== "ready" || !apiVerified) throw new Error("后台连接尚未验证，请刷新重试后保存。");
    const base = settingsDraft || rawConfig;
    const nextVideoClassifier = vcConfig || videoClassifier;
    const next = preserveSettingsOverrides(base, applyVideoClassifierConfig(
      applyBotStatusConfig(
        applyBotAccessConfig(applyUiConfig(base, cloud, rule), botAccessFromConfig(base)),
        statusConfig,
      ),
      nextVideoClassifier,
    ));
    const errors = validateSettings(next);
    if (errors.length) throw new SettingsRequestError("请修正配置字段后保存。", errors);
    const result = await postJson<{
      status: string;
      message: string;
      config?: RawSettingsConfig;
      changed_fields?: string[];
      restart_required?: string[] | boolean;
    }>("/api/config", { config: settingsSubmission(next) });
    if (!result.config) throw new Error("后台未返回确认后的公开配置，请重新加载核对保存结果。");
    const savedConfig = publicSettingsConfig(publicModelBestConfig(result.config));
    setRawConfig(savedConfig);
    setCloudConfig(cloudFromConfig(savedConfig));
    setSyncRule(ruleFromConfig(savedConfig));
    setBotAccess(botAccessFromConfig(savedConfig));
    setBotStatus(botStatusFromConfig(savedConfig));
    setVideoClassifier(videoClassifierFromConfig(effectiveSettingsConfig(savedConfig)));
    return { config: savedConfig, changed_fields: result.changed_fields, restart_required: result.restart_required };
  };

  const saveBotAccess = async (nextBotAccess: BotAccessConfig) => {
    if (bootstrapState !== "ready" || !apiVerified) throw new Error("后台连接尚未验证，请刷新重试后保存。");
    const result = await postJson<{
      account: BootstrapPayload["account"];
      message?: string;
      config?: Record<string, any>;
    }>("/api/bot/access", {
      mode: nextBotAccess.mode,
      allowedUsers: nextBotAccess.allowedUsers,
    });
    applyAccountStatus(result.account);
    if (result.config) {
      const publicConfig = publicSettingsConfig(publicModelBestConfig(result.config));
      setRawConfig(publicConfig);
      setCloudConfig(cloudFromConfig(publicConfig));
      setSyncRule(ruleFromConfig(publicConfig));
      setBotAccess(botAccessFromConfig(publicConfig));
      setBotStatus(botStatusFromConfig(publicConfig));
      setVideoClassifier(videoClassifierFromConfig(effectiveSettingsConfig(publicConfig)));
    }
    setStatusMessage(result.message || "配置已保存。");
  };

  const handleTaskAction = async (
    id: string,
    action: "pause" | "resume" | "reset_upload" | "delete" | "delete_remote",
  ) => {
    const parts = id.split(":");
    const hasProfile = parts.length >= 3;
    const profileId = hasProfile ? parts[0] : undefined;
    const chatId = hasProfile ? parts[1] : parts[0];
    const messageId = hasProfile ? parts[2] : parts[1];
    const result = await postJson<{ message?: string }>("/task_control", {
      chat_id: chatId,
      message_id: messageId,
      profile_id: profileId,
      action,
    });
    if (action === "reset_upload") {
      setStatusMessage(
        result.message || "云端异常文件已重置，任务已重新入队。",
      );
    } else if (action === "delete" || action === "delete_remote") {
      taskFeedController.current?.removeTask(id);
      setStatusMessage(
        result.message ||
          (action === "delete_remote"
            ? "任务及远程资源已删除。"
            : "任务已取消并删除。"),
      );
    }
  };

  const handleAccountRefresh = async () => {
    const response = await fetch("/api/account/status");
    const data = await response.json();
    applyAccountStatus(data);
  };

  const handleCreateProfile = async (name: string) => {
    const data = await postJson<{ account: BootstrapPayload["account"] }>(
      "/api/profiles",
      {
        name,
      },
    );
    applyAccountStatus(data.account);
    setStatusMessage("已创建账号档案。");
  };

  const handleRenameProfile = async (profileId: string, name: string) => {
    const data = await postJson<{ account: BootstrapPayload["account"] }>(
      "/api/profiles/update",
      {
        profile_id: profileId,
        name,
      },
    );
    applyAccountStatus(data.account);
    setStatusMessage("账号档案已重命名。");
  };

  const handleDeleteProfile = async (profileId: string) => {
    const data = await postJson<{ account: BootstrapPayload["account"] }>(
      "/api/profiles/delete",
      {
        profile_id: profileId,
      },
    );
    applyAccountStatus(data.account);
    setStatusMessage("账号档案已删除。");
  };

  const handleConnectSaved = async (profileId?: string) => {
    const data = await postJson<{
      account: BootstrapPayload["account"];
      runtime?: any;
    }>("/api/account/connect_saved_session", {
      profile_id: profileId,
    });
    applyAccountStatus(data.account);
    await loadBootstrap();
    setStatusMessage(
      data.runtime?.message || "已连接保存的 Telegram session。",
    );
  };

  const handleStartAccount = async (profileId: string) => {
    const data = await postJson<{
      account: BootstrapPayload["account"];
      runtime?: any;
    }>("/api/profiles/start", {
      profile_id: profileId,
    });
    applyAccountStatus(data.account);
    setStatusMessage(data.runtime?.message || "账号运行态已启动。");
  };

  const handleStopAccount = async (profileId: string) => {
    const data = await postJson<{
      account: BootstrapPayload["account"];
      runtime?: any;
    }>("/api/profiles/stop", {
      profile_id: profileId,
    });
    applyAccountStatus(data.account);
    setStatusMessage(data.runtime?.message || "账号运行态已停止。");
  };

  const handleLogout = async (profileId?: string) => {
    const data = await postJson<{ account: BootstrapPayload["account"] }>(
      "/api/account/logout",
      {
        profile_id: profileId,
      },
    );
    applyAccountStatus(data.account);
    setStatusMessage("Telegram session 已断开。");
  };

  const handleSendCode = async (
    phoneNumber: string,
    apiId?: string,
    apiHash?: string,
    profileId?: string,
    createProfile = true,
    profileName?: string,
  ) => {
    await postJson("/api/account/send_code", {
      phone_number: phoneNumber,
      api_id: apiId,
      api_hash: apiHash,
      profile_id: profileId,
      create_profile: createProfile,
      profile_name: profileName || phoneNumber,
    });
    // Bootstrap loading unmounts AccountManager and loses the pending login
    // step. Refresh account data after verification, not between phone and code.
  };

  const handleVerifyCode = async (code: string) => {
    const data = await postJson<{
      needs_password?: boolean;
      account?: BootstrapPayload["account"];
      runtime?: any;
    }>("/api/account/verify_code", { code });
    if (data.needs_password) return { needsPassword: true };
    if (data.account) applyAccountStatus(data.account);
    await loadBootstrap();
    setStatusMessage(data.runtime?.message || "Telegram 登录成功。");
    return { needsPassword: false };
  };

  const handleVerifyPassword = async (password: string) => {
    const data = await postJson<{
      account: BootstrapPayload["account"];
      runtime?: any;
    }>("/api/account/verify_password", {
      password,
    });
    applyAccountStatus(data.account);
    await loadBootstrap();
    setStatusMessage(data.runtime?.message || "Telegram 登录成功。");
  };

  const runningAccounts = useMemo(
    () =>
      accounts.filter(
        (account) => account.isRunning || account.status === "connected",
      ),
    [accounts],
  );
  const navigate = (tab: ActiveTab) => {
    if (tab === activeTab) return;
    if (
      document.querySelector('[data-unsaved="true"]') &&
      !window.confirm("设置尚未保存，确定离开并放弃修改吗？")
    )
      return;
    setActiveTab(tab);
    setStatusMessage("");
    const path =
      tab === "dashboard"
        ? "/tasks"
        : tab === "accounts"
          ? "/tg_login"
          : tab === "config"
            ? "/config"
            : "/files";
    window.history.pushState({}, "", path);
  };
  const tasks = useMemo(
    () => buildDashboardTasks(liveTasks, terminalTasks),
    [liveTasks, terminalTasks],
  );
  const navigation = [
    { id: "files", label: "资源库", icon: FolderOpen },
    { id: "dashboard", label: "传输任务", icon: Activity },
    { id: "accounts", label: "账号", icon: Users },
    { id: "config", label: "设置", icon: Settings2 },
  ] as const;

  return (
    <div className="app-shell workbench-shell">
      <a className="skip-link" href="#workspace">
        跳到主要内容
      </a>
      <header className="app-header">
        <a
          className="app-brand"
          href="/files"
          onClick={(event) => {
            event.preventDefault();
            navigate("files");
          }}
          aria-label="媒体工作台"
          title="媒体工作台"
        >
          <span className="brand-symbol">
            <CloudLightning size={23} />
          </span>
          <span>
            媒体工作台<small>TELEGRAM SYNC</small>
          </span>
        </a>
        <nav className="app-navigation" aria-label="主导航">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              aria-label={label}
              title={label}
              onClick={() => navigate(id)}
              aria-current={activeTab === id ? "page" : undefined}
            >
              <Icon size={19} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="app-utilities">
          <span
            className={`connection-state ${connection}`}
            role="status"
            title={`${connection === "connected" ? "实时连接" : connection === "connecting" ? "连接中" : "重新连接中"} · v${version}`}
          >
            <i />
            <span className="connection-label">
              {connection === "connected"
                ? "实时连接"
                : connection === "connecting"
                  ? "连接中"
                  : "重新连接中"}
            </span>
          </span>
          <button
            className="account-shortcut"
            onClick={() => navigate("accounts")}
            title="管理 Telegram 账号"
          >
            <Users size={16} />
            {runningAccounts.length}/{accounts.length} 运行
          </button>
          <button
            className="icon-button"
            onClick={() =>
              setTheme((previous) => (previous === "light" ? "dark" : "light"))
            }
            aria-label={theme === "dark" ? "切换为白天模式" : "切换为夜间模式"}
          >
            {theme === "dark" ? <Sun size={19} /> : <Moon size={19} />}
          </button>
        </div>
      </header>
      <main
        id="workspace"
        tabIndex={-1}
        className={`app-workspace page-${activeTab}`}
      >
        {activeTab === "files" && <FileManager />}
        {activeTab === "dashboard" && (
          <TaskTable
            tasks={tasks}
            loading={taskFeed.loading}
            hasSnapshot={taskFeed.hasSnapshot}
            readOnly={taskFeed.readOnly}
            loadError={taskFeed.error}
            sourceInfo={taskFeed.sourceInfo}
            lastUpdate={taskFeed.lastUpdate}
            receiverNotice={receiverNotice}
            onRetryLoad={() => taskFeedController.current?.refresh()}
            onPauseTask={(id) => handleTaskAction(id, "pause")}
            onResumeTask={(id) => handleTaskAction(id, "resume")}
            onResetUpload={(id) => handleTaskAction(id, "reset_upload")}
            onDeleteTask={(id, deleteRemote) =>
              handleTaskAction(id, deleteRemote ? "delete_remote" : "delete")
            }
            onOpenAccounts={() => navigate("accounts")}
          />
        )}
        {(activeTab === "config" || activeTab === "accounts") && bootstrapState !== "ready" && (
          <section role={bootstrapState === "error" ? "alert" : "status"} style={{ padding: "32px", maxWidth: "720px" }}>
            <h1>{bootstrapState === "loading" ? "正在加载账户和配置…" : "账户和配置未加载"}</h1>
            <p>{bootstrapError || "正在读取已保存的数据，完成后才能编辑。此时不代表数据库为空。"}</p>
            {bootstrapState === "error" && <button type="button" onClick={() => { void loadBootstrap().catch(() => undefined); }}>重新加载</button>}
          </section>
        )}
        {activeTab === "config" && bootstrapState === "ready" && (
          <div className="config-workspace">
            {!apiVerified && (
              <p role="status" className="config-connection-notice">
                {bootstrapError || "配置已读取，正在验证后台连接；验证完成前只读。"}
              </p>
            )}
            <ConfigPanel
              config={cloudConfig}
              rawConfig={rawConfig}
              rule={syncRule}
              statusConfig={botStatus}
              vcConfig={videoClassifier}
              readOnly={!apiVerified}
              onSaveConfig={setCloudConfig}
              onSaveRule={setSyncRule}
              onSaveAll={saveConfig}
              onOpenAccounts={() => navigate("accounts")}
            />
          </div>
        )}
        {activeTab === "accounts" && bootstrapState === "ready" && (
          <AccountManager
            accounts={accounts}
            botAccess={botAccess}
            sessionExists={sessionExists}
            onCreateProfile={handleCreateProfile}
            onRenameProfile={handleRenameProfile}
            onDeleteProfile={handleDeleteProfile}
            onDisconnectAccount={handleLogout}
            onStartAccount={handleStartAccount}
            onStopAccount={handleStopAccount}
            onConnectSavedSession={handleConnectSaved}
            onSendCode={handleSendCode}
            onVerifyCode={handleVerifyCode}
            onVerifyPassword={handleVerifyPassword}
            onRefresh={handleAccountRefresh}
            onSaveBotAccess={saveBotAccess}
          />
        )}
      </main>
      {statusMessage && (
        <div className="app-toast" role="status">
          <Info size={19} />
          <span>{statusMessage}</span>
          <button
            className="icon-button"
            aria-label="关闭通知"
            onClick={() => setStatusMessage("")}
          >
            <X size={18} />
          </button>
        </div>
      )}
    </div>
  );
}
