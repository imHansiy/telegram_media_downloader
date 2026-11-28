import React, { useEffect, useState } from "react";
import {
  CUSTOM_SELECTION_VALUE, MIME_SUBTYPE_SELECTION_LABELS, TOKEN_SELECTION_LABELS,
  appendCustomMimeSubtype, appendSelectionToken, customNumberValue, formatSelectionMode,
  isCustomMimeSubtype, matchingPrimitiveOption, matchingTokenOption, moveSelectionToken,
  primitiveInputText, removeSelectedFormat, removeSelectionToken, replaceSelectionToken,
  selectFormatMode, toggleSelectedFormat,
  type PrimitiveSelectionPreset, type SelectionOption,
} from "../selectionPresets";

interface SettingSelectorProps<T> {
  path: string;
  label: string;
  value: T;
  disabled?: boolean;
  onChange: (value: T) => void;
}

/** Choosing custom changes only UI mode; typing never snaps back to a matching preset. */
export function PrimitiveSettingSelect({ path, label, value, preset, disabled = false, min, max, onChange }: SettingSelectorProps<number | string> & {
  preset: PrimitiveSelectionPreset; min?: number; max?: number;
}) {
  const [customSelected, setCustomSelected] = useState(false);
  const [text, setText] = useState(() => primitiveInputText(value));
  const matching = matchingPrimitiveOption(preset.options, value);
  const custom = customSelected || !matching;
  useEffect(() => {
    const parsed = preset.kind === "number" ? customNumberValue(text) : text;
    if (!Object.is(parsed, value)) setText(primitiveInputText(value));
  }, [value, preset.kind]);
  return <div className="setting-selector">
    <select id={`setting-${path}`} data-setting-path={path} aria-label={label} disabled={disabled}
      value={custom ? CUSTOM_SELECTION_VALUE : String(matching!.value)} onChange={(event) => {
        if (disabled) return;
        if (event.target.value === CUSTOM_SELECTION_VALUE) { setCustomSelected(true); return; }
        const option = preset.options.find((item) => String(item.value) === event.target.value);
        if (!option) return;
        setCustomSelected(false); setText(primitiveInputText(option.value)); onChange(option.value);
      }}>
      {preset.options.map((option) => <option key={String(option.value)} value={String(option.value)}>{option.label}</option>)}
      <option value={CUSTOM_SELECTION_VALUE}>自定义{preset.kind === "number" ? "数字" : "值"} / 保留当前值</option>
    </select>
    {custom && <div className="setting-custom-value">
      <label htmlFor={`setting-${path}-custom`}>自定义{preset.kind === "number" ? "数字" : "值"}</label>
      <input id={`setting-${path}-custom`} data-setting-custom-path={path} aria-label={`自定义：${label}`}
        type={preset.kind === "number" ? "number" : "text"} min={min} max={max} step={preset.kind === "number" ? 1 : undefined}
        disabled={disabled} value={text} onChange={(event) => {
          if (disabled) return;
          const nextText = event.target.value;
          setCustomSelected(true); setText(nextText);
          onChange(preset.kind === "number" ? customNumberValue(nextText) : nextText);
        }} />
    </div>}
  </div>;
}

export function OrderedTokenRows({ path, label, value, tokens, disabled = false, onChange }: SettingSelectorProps<string[]> & {
  tokens: readonly string[];
}) {
  const commit = (next: string[]) => { if (!disabled) onChange(next); };
  return <div className="setting-token-editor">
    {value.length === 0 && <small className="setting-empty-selection">当前为空列表；添加一项后可选择内容与顺序。</small>}
    {value.map((token, index) => <div className="setting-token-row" key={index}>
      <span className="setting-token-position" aria-hidden="true">{index + 1}</span>
      <select data-setting-token-path={path} data-token-index={index} aria-label={`第 ${index + 1} 项：${label}`}
        disabled={disabled} value={String(token)} onChange={(event) => commit(replaceSelectionToken(value, index, event.target.value))}>
        {!tokens.includes(token) && <option value={String(token)}>已保存的 token：{String(token)}（保留）</option>}
        {tokens.map((option) => <option key={option} value={option}>{TOKEN_SELECTION_LABELS[option] || option}</option>)}
      </select>
      <div className="setting-token-actions">
        <button type="button" className="button" data-setting-token-action="up" data-setting-token-path={path} data-token-index={index}
          aria-label={`上移第 ${index + 1} 项：${label}`} disabled={disabled || index === 0}
          onClick={() => commit(moveSelectionToken(value, index, index - 1))}>上移</button>
        <button type="button" className="button" data-setting-token-action="down" data-setting-token-path={path} data-token-index={index}
          aria-label={`下移第 ${index + 1} 项：${label}`} disabled={disabled || index === value.length - 1}
          onClick={() => commit(moveSelectionToken(value, index, index + 1))}>下移</button>
        <button type="button" className="button" data-setting-token-action="remove" data-setting-token-path={path} data-token-index={index}
          aria-label={`删除第 ${index + 1} 项：${label}`} disabled={disabled}
          onClick={() => commit(removeSelectionToken(value, index))}>删除</button>
      </div>
    </div>)}
    <button type="button" className="button setting-token-add" data-setting-token-action="add" data-setting-token-path={path}
      aria-label={`添加：${label}`} disabled={disabled || !tokens.length}
      onClick={() => commit(appendSelectionToken(value, tokens[0]))}>添加一项</button>
  </div>;
}

export function TokenSettingSelect({ path, label, value, presets, tokens, disabled = false, customLabel = "自定义组合 / 保留当前顺序", onChange }: SettingSelectorProps<string[]> & {
  presets: readonly SelectionOption<readonly string[]>[]; tokens: readonly string[]; customLabel?: string;
}) {
  const [customSelected, setCustomSelected] = useState(false);
  const matching = matchingTokenOption(presets, value);
  const custom = customSelected || !matching;
  return <div className="setting-selector">
    <select id={`setting-${path}`} data-setting-path={path} aria-label={label} disabled={disabled}
      value={custom ? CUSTOM_SELECTION_VALUE : JSON.stringify(matching!.value)} onChange={(event) => {
        if (disabled) return;
        if (event.target.value === CUSTOM_SELECTION_VALUE) { setCustomSelected(true); return; }
        const option = presets.find((item) => JSON.stringify(item.value) === event.target.value);
        if (!option) return;
        setCustomSelected(false); onChange([...option.value]);
      }}>
      {presets.map((option) => <option key={JSON.stringify(option.value)} value={JSON.stringify(option.value)}>{option.label}</option>)}
      <option value={CUSTOM_SELECTION_VALUE}>{customLabel}</option>
    </select>
    {custom && <OrderedTokenRows path={path} label={label} value={value} tokens={tokens} disabled={disabled}
      onChange={(next) => { setCustomSelected(true); if (!disabled) onChange(next); }} />}
  </div>;
}

export function FormatSettingSelect({ path, label, value, formats, disabled = false, onChange }: SettingSelectorProps<string[]> & {
  formats: readonly string[];
}) {
  const [customText, setCustomText] = useState("");
  const [customError, setCustomError] = useState("");
  const mode = formatSelectionMode(value);
  const retained = value.map((format, index) => ({ format, index })).filter(({ format }) => !formats.includes(format));
  const commit = (next: string[]) => { if (!disabled) onChange(next); };
  const addCustom = () => {
    if (disabled) return;
    const subtype = customText.trim();
    if (!isCustomMimeSubtype(subtype)) {
      setCustomError(subtype === "all" ? "全部格式请在上方选择“全部”。" : "请填写 MIME 子类型，例如 x-custom；不包含 /、空白或列表分隔符。");
      return;
    }
    if (!value.includes(subtype)) commit(appendCustomMimeSubtype(value, subtype));
    setCustomText(""); setCustomError("");
  };
  return <div className="setting-selector setting-format-selector">
    <select id={`setting-${path}`} data-setting-path={path} aria-label={label} disabled={disabled} value={mode} onChange={(event) => {
      if (disabled) return;
      setCustomError(""); commit(selectFormatMode(value, event.target.value === "all" ? "all" : "selected"));
    }}>
      <option value="all">全部格式（all）</option>
      <option value="selected">指定格式</option>
    </select>
    {mode === "all" ? <small>全部模式单独使用 all；切换到指定格式后请至少选择一项。</small> : <>
      <div className="setting-format-options" role="group" aria-label={`${label}：常见 MIME 子类型`}>
        {formats.map((format) => <label className={`setting-format-choice ${value.includes(format) ? "chosen" : ""}`} key={format}>
          <input type="checkbox" data-format-path={path} data-format-value={format} aria-label={`${label}：${format}`}
            disabled={disabled} checked={value.includes(format)} onChange={(event) => commit(toggleSelectedFormat(value, format, event.target.checked))} />
          <span><strong>{MIME_SUBTYPE_SELECTION_LABELS[format] || format}</strong><code>{format}</code></span>
        </label>)}
      </div>
      {value.length === 0 && <small className="setting-empty-selection">尚未选择格式；下载此媒体时请至少选择一项，或选择全部。</small>}
      {retained.length > 0 && <div className="setting-retained-formats">
        <small>已保存的其它格式（保留原值，可逐项删除）：</small>
        {retained.map(({ format, index }) => <div className="setting-retained-format" key={index}>
          <code>{String(format)}</code>
          <button type="button" className="button" data-format-action="remove" data-format-path={path} data-format-value={String(format)} data-format-index={index}
            aria-label={`删除格式 ${String(format)}：${label}`} disabled={disabled}
            onClick={() => commit(removeSelectedFormat(value, index))}>删除</button>
        </div>)}
      </div>}
      <div className="setting-format-custom">
        <label htmlFor={`setting-${path}-custom`}>添加自定义 MIME 子类型</label>
        <div className="setting-format-custom-row">
          <input id={`setting-${path}-custom`} data-setting-custom-path={path} aria-label={`自定义：${label}`}
            type="text" placeholder="例如 x-custom（不含 audio/ 等前缀）" spellCheck={false} disabled={disabled}
            aria-invalid={customError ? true : undefined} value={customText} onChange={(event) => {
              if (disabled) return;
              setCustomText(event.target.value); setCustomError("");
            }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addCustom(); } }} />
          <button type="button" className="button" data-format-action="add" data-format-path={path} aria-label={`添加格式：${label}`}
            disabled={disabled || !customText.trim()} onClick={addCustom}>添加格式</button>
        </div>
        {customError && <small role="alert" className="danger-text">{customError}</small>}
      </div>
    </>}
  </div>;
}
