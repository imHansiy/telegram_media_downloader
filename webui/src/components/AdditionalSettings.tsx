import React, { useEffect, useState } from "react";
import type { RawSettingsConfig } from "../types";
import {
  FILE_NAME_SELECTION_PRESETS, FILE_NAME_SELECTION_TOKENS, FILE_PATH_SELECTION_TOKENS,
  FLAT_DIRECTORY_SELECTION_PRESET, SETTING_SELECTION_HINTS, mimeSubtypeSelectionPreset,
  primitiveSelectionPreset,
} from "../selectionPresets";
import { FormatSettingSelect, PrimitiveSettingSelect, TokenSettingSelect } from "./SettingSelectors";
import {
  SETTING_FIELDS, CLEARABLE_SECRET_SETTING_PATHS, advancedSettingsProjection, applyAdvancedSettings,
  botModeFromSettings, clearSettingSecret, effectiveSetting, getSetting,
  isSettingLocked, parseSettingList, proxyEnabled, setSetting, settingOverride,
  unsupportedSettingsNames, type SettingField, type SettingsSection,
} from "../settings";

interface AdditionalSettingsProps {
  section: SettingsSection;
  config: RawSettingsConfig;
  onChange: (config: RawSettingsConfig) => void;
  onValidationChange: (path: string, message: string) => void;
  onOpenAccounts?: () => void;
}

export function AdditionalSettings({ section, config, onChange, onValidationChange, onOpenAccounts }: AdditionalSettingsProps) {
  const fields = SETTING_FIELDS.filter((field) => field.section === section);
  return (
    <>
      {section === "system" && <p className="notice">此处只保存配置，不会主动重启服务。后台环境变量覆盖的项目只读显示实际值与来源，修改连接或监听参数后按保存结果安排重新连接 / 重启。</p>}
      {section === "connection" && <p className="notice">API、代理与 Bot 参数为所有账号共享的部署配置。此页不发送验证码、不登录或启动账号。<button type="button" className="text-button" onClick={onOpenAccounts}>前往账号管理</button></p>}
      {section === "notifications" && <div className="section-title"><h2>Bot 投递权限</h2><p>与账号页共享同一份权限配置，保存后应用到所有账号运行态。</p></div>}
      {fields.length > 0 && <div className="field-grid additional-settings-fields">
        {fields.map((field) => <SettingControl key={field.path} field={field} config={config} onChange={onChange} onValidationChange={onValidationChange} />)}
      </div>}
      {section === "advanced" && <AdvancedSettings config={config} onChange={onChange} onValidationChange={onValidationChange} />}
    </>
  );
}

function SettingControl({ field, config, onChange, onValidationChange }: {
  field: SettingField; config: RawSettingsConfig;
  onChange: (value: RawSettingsConfig) => void;
  onValidationChange: (path: string, message: string) => void;
}) {
  const override = settingOverride(config, field.path);
  const adapter = getSetting(config, "upload_drive.upload_adapter") ?? "rclone";
  const adapterDisabled = field.adapter === "rclone" ? adapter !== "rclone" : field.adapter === "legacy" ? !["rclone", "aligo"].includes(adapter) : false;
  const proxyDisabled = field.path.startsWith("proxy.") && field.path !== "proxy.enabled" && !proxyEnabled(config);
  const disabled = Boolean(override) || adapterDisabled || proxyDisabled;
  const value = field.path === "proxy.enabled" ? proxyEnabled(config) : field.path === "bot_download_access_mode" && !override
    ? botModeFromSettings(config)
    : field.path === "max_concurrent_transmissions" && getSetting(config, field.path) === undefined && !override
      ? Number(getSetting(config, "max_download_task") ?? 5) * 5
      : effectiveSetting(config, field);
  const parseList = (value: string) => ["filter_advertisement_list", "replace_advertisement_list"].includes(field.path) ? value.split(/\r?\n/).filter(Boolean) : parseSettingList(value);
  const format = (data: any): string => field.kind === "json" ? JSON.stringify(data ?? {}, null, 2) : Array.isArray(data) ? data.join("\n") : String(data ?? "");
  const [text, setText] = useState(() => format(value));
  const [localError, setLocalError] = useState("");
  const serialized = JSON.stringify(value);
  useEffect(() => {
    if (!["list", "tokens", "json"].includes(field.kind)) return;
    try {
      const parsed = field.kind === "json" ? JSON.parse(text) : parseList(text);
      if (JSON.stringify(parsed) === serialized) return;
    } catch { if (localError) return; }
    setText(format(value));
  }, [serialized]);
  const commit = (next: any) => {
    if (disabled) return;
    onValidationChange(field.path, "");
    onChange(setSetting(config, field.path, next));
  };
  const updateText = (nextText: string) => {
    setText(nextText);
    try {
      const next = field.kind === "json" ? JSON.parse(nextText) : parseList(nextText);
      if (field.kind === "json" && (!next || Array.isArray(next) || typeof next !== "object" || Object.values(next).some((item) => typeof item !== "string"))) throw new Error("请填写会话 ID 到字符串文案的 JSON 对象。");
      setLocalError("");
      commit(next);
    } catch (error) {
      const message = error instanceof Error ? error.message : "JSON 格式错误";
      setLocalError(message);
      onValidationChange(field.path, message);
    }
  };
  const configured = config._settings?.secrets?.[field.path] === true;
  const clearing = config._clear_secrets?.includes(field.path) === true;
  const hint = override ? `由 ${override.source} 覆盖，当前显示实际生效值；此项只读。` : SETTING_SELECTION_HINTS[field.path] || field.hint;
  const primitivePreset = primitiveSelectionPreset(field.path);
  const formatPreset = mimeSubtypeSelectionPreset(field.path);
  const props = { "data-setting-path": field.path, "aria-label": field.label, disabled };
  return <div className={`form-field ${["list", "tokens", "json", "secret"].includes(field.kind) ? "field-wide" : ""}`} data-field-path={field.path}>
    {field.kind === "boolean" ? <label className="toggle-row compact">
      <span><strong>{field.label}</strong>{hint && <small>{hint}</small>}</span>
      <input {...props} type="checkbox" checked={value === true} onChange={(event) => commit(event.target.checked)} />
    </label> : <>
      <label htmlFor={`setting-${field.path}`}>{field.label}</label>
      {primitivePreset && field.kind === primitivePreset.kind ? <PrimitiveSettingSelect path={field.path} label={field.label} value={value} preset={primitivePreset} min={field.min} max={field.max} disabled={disabled} onChange={commit} />
        : field.path === "file_name_prefix" && field.kind === "tokens" ? <TokenSettingSelect path={field.path} label={field.label} value={Array.isArray(value) ? value : []} presets={FILE_NAME_SELECTION_PRESETS} tokens={FILE_NAME_SELECTION_TOKENS} disabled={disabled} onChange={commit} />
        : formatPreset && field.kind === "list" ? <FormatSettingSelect path={field.path} label={field.label} value={Array.isArray(value) ? value : []} formats={formatPreset} disabled={disabled} onChange={commit} />
        : field.kind === "select" ? <select {...props} id={`setting-${field.path}`} value={String(value ?? "")} onChange={(event) => commit(event.target.value)}>
          {!field.options?.includes(value) && <option value={String(value ?? "")}>已保存的值：{String(value ?? "")}（保留）</option>}
          {field.options?.map((option) => <option key={option} value={option}>{option}</option>)}
        </select> : ["list", "tokens", "json"].includes(field.kind) ? <textarea {...props} id={`setting-${field.path}`} rows={field.kind === "json" ? 6 : 3} spellCheck={false} value={text} onChange={(event) => updateText(event.target.value)} />
        : <input {...props} id={`setting-${field.path}`} type={field.kind === "secret" ? "password" : field.kind === "number" ? "number" : "text"}
          autoComplete={field.kind === "secret" ? "new-password" : undefined} min={field.min} max={field.max} step={field.kind === "number" ? 1 : undefined}
          data-secret-configured={field.kind === "secret" ? configured : undefined}
          value={String(value ?? "")} onChange={(event) => commit(field.kind === "number" ? (event.target.value === "" ? Number.NaN : Number(event.target.value)) : event.target.value)} />}
      {hint && <small>{hint}</small>}
      {field.kind === "secret" && <div className="secret-setting-status">
        <small>{clearing ? "已安排清除，保存后生效。" : configured ? "已配置；留空保存保留已有值，输入框不回显服务器凭据。" : "尚未配置；仅提交新输入的值。"}</small>
        {CLEARABLE_SECRET_SETTING_PATHS.includes(field.path) && <button type="button" className="text-button" data-clear-secret={field.path} disabled={disabled || (!configured && !value && !clearing)} onClick={() => {
          if (clearing) onChange({ ...config, _clear_secrets: config._clear_secrets?.filter((path) => path !== field.path) });
          else onChange(clearSettingSecret(config, field.path));
        }}>{clearing ? "撤销清除" : "清除已保存的值"}</button>}
      </div>}
      {localError && <p role="alert" className="danger-text">{localError}</p>}
    </>}
    {proxyDisabled && <small>代理已关闭；开启后编辑连接参数。</small>}
    {adapterDisabled && <small>当前适配器不处理此项；已有值仍保留，切换到支持的适配器后再编辑。</small>}
  </div>;
}

function AdvancedSettings({ config, onChange, onValidationChange }: {
  config: RawSettingsConfig;
  onChange: (value: RawSettingsConfig) => void;
  onValidationChange: (path: string, message: string) => void;
}) {
  const projection = JSON.stringify(advancedSettingsProjection(config), null, 2);
  const [text, setText] = useState(projection);
  const [error, setError] = useState("");
  useEffect(() => {
    if (error) return;
    try { if (JSON.stringify(JSON.parse(text)) === JSON.stringify(JSON.parse(projection))) return; } catch { return; }
    setText(projection);
  }, [projection]);
  const extraNames = unsupportedSettingsNames(config);
  return <>
    <div className="section-title"><h2>会话下载规则 JSON</h2><p>仅编辑 chat 数组中的 chat_id 与 download_filter；大小、日期等筛选使用后端已有表达式。日期目录格式不代表下载日期范围。</p></div>
    <p className="notice">例如过滤表达式：file_size &gt; 10MB、media_type == 'video'。保存时仍由后台校验。运行游标、失败重试与账号会话始终由后台维护，不进入编辑器或提交内容。</p>
    <label className="form-field" data-field-path="chat"><span>会话下载规则 JSON</span>
      <textarea data-setting-path="chat" aria-label="会话下载规则 JSON" className="settings-json-editor" rows={14} spellCheck={false} disabled={isSettingLocked(config, "chat")} value={text} onChange={(event) => {
        setText(event.target.value);
        try {
          const next = applyAdvancedSettings(config, event.target.value);
          setError(""); onValidationChange("chat", ""); onChange(next);
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : "JSON 格式错误";
          setError(message); onValidationChange("chat", message);
        }
      }} />
    </label>
    {error && <p role="alert" className="danger-text">{error}</p>}
    <div className="notice"><strong>未支持的旧配置仅保留，不作为可用功能：</strong><p>drop_no_audio_video、restart_program、chat.upload_telegram_chat_id 及旧 bot_setting.download_filter 不在当前有效消费链中。下载游标与重试状态不在此页编辑。</p>
      {extraNames.length > 0 && <p>其他原始字段保持不变（只列字段名）：{extraNames.join("、")}。</p>}
      <p>凭据仅在专门的空输入框中更新，公共 JSON 编辑器不包含密码、Token、API Key 或凭据状态元数据。</p>
    </div>
  </>;
}

/** Custom directories use ordered token choices; opening this editor never migrates the saved array. */
export function PathTokensInput({ value, onChange, disabled = false }: { value: string[]; onChange: (value: string[]) => void; disabled?: boolean }) {
  return <TokenSettingSelect path="file_path_prefix" label="自定义归档目录层级" value={value}
    presets={FLAT_DIRECTORY_SELECTION_PRESET} tokens={FILE_PATH_SELECTION_TOKENS} disabled={disabled}
    customLabel="自定义有序目录 / 保留当前层级" onChange={onChange} />;
}
