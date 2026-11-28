import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "../../webui/node_modules/react/index.js";
import { renderToStaticMarkup } from "../../webui/node_modules/react-dom/server.js";
import {
  CUSTOM_SELECTION_VALUE, FILE_NAME_SELECTION_PRESETS, FILE_NAME_SELECTION_TOKENS,
  FILE_PATH_SELECTION_TOKENS, FLAT_DIRECTORY_SELECTION_PRESET, MIME_SUBTYPE_SELECTION_PRESETS,
  NUMBER_SELECTION_PRESETS, STRING_SELECTION_PRESETS, appendCustomMimeSubtype,
  appendSelectionToken, customNumberValue, formatSelectionMode, isCustomMimeSubtype,
  matchingPrimitiveOption, matchingTokenOption, mimeSubtypeSelectionPreset, moveSelectionToken,
  primitiveInputText, primitiveSelectionPreset, removeSelectedFormat, removeSelectionToken,
  replaceSelectionToken, selectFormatMode, toggleSelectedFormat,
} from "../../webui/src/selectionPresets";
import { AdditionalSettings, PathTokensInput } from "../../webui/src/components/AdditionalSettings";
import { FormatSettingSelect, PrimitiveSettingSelect, TokenSettingSelect } from "../../webui/src/components/SettingSelectors";
import {
  SETTING_FIELDS, applyUiSettings, cloudFromSettings, effectiveSetting,
  publicSettingsConfig, ruleFromSettings, setSetting, validateSettings,
} from "../../webui/src/settings";
import type { RawSettingsConfig } from "../../webui/src/types";

const fixture = (extra: RawSettingsConfig = {}): RawSettingsConfig => ({
  media_types: ["photo", "video", "document", "audio", "voice", "video_note"],
  file_formats: { audio: ["all"], video: ["all"], document: ["all"] },
  file_name_prefix: [], file_name_prefix_split: "", file_path_prefix: [],
  proxy: {}, _settings: { revision: "selection-fixture-revision", secrets: { api_hash: true }, overrides: {} },
  video_classifier: { model: "MiniCPM-V-4.7-35B-A3B", max_frames: 7, narrative_frames: 13, timeout_sec: 91, min_confidence: 0.73 },
  untouched: { values: ["a", "a", "unknown"], enabled: false }, ...extra,
});
const escapeRegexp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const primarySelects = (html: string, path: string) => html.match(new RegExp(`<select\\b[^>]*data-setting-path="${escapeRegexp(path)}"[^>]*>`, "g")) || [];
const textInputs = (html: string, path: string) => html.match(new RegExp(`<input\\b[^>]*data-setting-path="${escapeRegexp(path)}"[^>]*>`, "g")) || [];
const renderPrimitive = (path: string, value: number | string, disabled = false) => renderToStaticMarkup(createElement(PrimitiveSettingSelect, {
  path, label: path, value, preset: primitiveSelectionPreset(path)!, min: 1, disabled, onChange: () => assert.fail("render changed a setting"),
}));

test("only the six requested numeric paths receive presets, with unchanged number field kinds", () => {
  assert.deepEqual(NUMBER_SELECTION_PRESETS, {
    max_download_task: [1, 2, 3, 5, 8, 10, 15, 20, 32],
    max_concurrent_transmissions: [1, 4, 5, 8, 10, 15, 20, 25, 50, 100],
    start_timeout: [30, 60, 90, 120, 180, 300], forward_limit: [10, 20, 30, 33, 45, 60, 100],
    "proxy.port": [1080, 7890, 8080, 10808, 3128], web_port: [5000, 7860, 8000, 8080, 3000],
  });
  for (const [path, values] of Object.entries(NUMBER_SELECTION_PRESETS)) {
    const preset = primitiveSelectionPreset(path)!;
    assert.equal(preset.kind, "number");
    assert.deepEqual(preset.options.map((option) => option.value), values);
    assert.equal(SETTING_FIELDS.find((field) => field.path === path)?.kind, "number");
  }
  for (const path of ["api_id", "save_path", "proxy.hostname", "upload_drive.webdav_url", "api_hash", "video_classifier.max_frames", "video_classifier.narrative_frames", "video_classifier.timeout_sec", "video_classifier.min_confidence"]) {
    assert.equal(primitiveSelectionPreset(path), undefined);
    assert.equal(mimeSubtypeSelectionPreset(path), undefined);
  }
});

test("date and filename separator options use exact original string values, including whitespace and empty", () => {
  assert.deepEqual(STRING_SELECTION_PRESETS.date_format.map((option) => option.value), ["%Y_%m", "%Y-%m-%d", "%Y_%m_%d", "%Y", "%Y-%m"]);
  assert.deepEqual(STRING_SELECTION_PRESETS.file_name_prefix_split.map((option) => option.value), [" - ", "-", "_", " ", "", "."]);
  for (const option of STRING_SELECTION_PRESETS.file_name_prefix_split) assert.ok(!/[\/\\]/.test(option.value));
  assert.equal(matchingPrimitiveOption(STRING_SELECTION_PRESETS.file_name_prefix_split, "")?.value, "");
  assert.equal(matchingPrimitiveOption(STRING_SELECTION_PRESETS.file_name_prefix_split, " ")?.value, " ");
  assert.equal(matchingPrimitiveOption(STRING_SELECTION_PRESETS.file_name_prefix_split, "__"), undefined);
  assert.equal(matchingPrimitiveOption(STRING_SELECTION_PRESETS.date_format, "%Y%m%d"), undefined);
  for (const path of Object.keys(STRING_SELECTION_PRESETS)) assert.equal(SETTING_FIELDS.find((field) => field.path === path)?.kind, "text");
});

test("numeric preset matching is type exact and custom parsing never clamps or replaces invalid zero/empty", () => {
  const options = primitiveSelectionPreset("max_download_task")!.options;
  assert.equal(matchingPrimitiveOption(options, 3)?.value, 3);
  assert.equal(matchingPrimitiveOption(options, "3"), undefined);
  for (const text of ["7", "73", "732", "0", "-1", "1.5", "0007"]) assert.equal(customNumberValue(text), Number(text));
  assert.ok(Number.isNaN(customNumberValue("")));
  assert.equal(primitiveInputText(Number.NaN), "");
  assert.equal(primitiveInputText(0), "0");
  assert.equal(primitiveInputText(""), "");
  assert.equal(primitiveInputText(" "), " ");
});

test("filename combos are six exact JSON arrays and matching respects order, duplicates and empty", () => {
  assert.deepEqual(FILE_NAME_SELECTION_TOKENS, ["message_id", "file_name", "caption"]);
  assert.deepEqual(FILE_NAME_SELECTION_PRESETS.map((option) => option.value), [
    ["message_id", "file_name"], ["file_name"], ["message_id"], ["message_id", "caption"], ["caption", "file_name"], [],
  ]);
  assert.deepEqual(matchingTokenOption(FILE_NAME_SELECTION_PRESETS, [])?.value, []);
  for (const tokens of [["file_name", "message_id"], ["message_id", "message_id"], ["legacy-token", "caption"], ["caption", "message_id", "file_name"]]) {
    assert.equal(matchingTokenOption(FILE_NAME_SELECTION_PRESETS, tokens), undefined);
  }
  assert.deepEqual(FILE_PATH_SELECTION_TOKENS, ["chat_title", "media_datetime", "media_type"]);
  assert.deepEqual(FLAT_DIRECTORY_SELECTION_PRESET.map((option) => option.value), [[]]);
});

test("ordered token operations preserve untouched unknown entries and repetitions without mutating the source", () => {
  const source = Object.freeze(["caption", "legacy-token", "caption", "message_id"]);
  assert.deepEqual(replaceSelectionToken(source, 3, "file_name"), ["caption", "legacy-token", "caption", "file_name"]);
  assert.deepEqual(appendSelectionToken(source, "caption"), ["caption", "legacy-token", "caption", "message_id", "caption"]);
  assert.deepEqual(removeSelectionToken(source, 0), ["legacy-token", "caption", "message_id"]);
  assert.deepEqual(moveSelectionToken(source, 1, 0), ["legacy-token", "caption", "caption", "message_id"]);
  assert.deepEqual(moveSelectionToken(source, 1, 3), ["caption", "caption", "message_id", "legacy-token"]);
  assert.deepEqual(moveSelectionToken(source, 0, -1), source);
  assert.deepEqual(moveSelectionToken(source, 3, 4), source);
  assert.deepEqual(source, ["caption", "legacy-token", "caption", "message_id"]);
  assert.deepEqual(removeSelectionToken(["caption"], 0), []);
  assert.deepEqual(appendSelectionToken([], "chat_title"), ["chat_title"]);
});

test("common MIME subtype catalogs contain exactly the requested raw values", () => {
  assert.deepEqual(MIME_SUBTYPE_SELECTION_PRESETS, {
    "file_formats.audio": ["mpeg", "mp4", "ogg", "wav", "x-wav", "flac", "x-flac", "aac"],
    "file_formats.video": ["mp4", "x-matroska", "webm", "quicktime", "mpeg", "x-msvideo"],
    "file_formats.document": ["pdf", "zip", "x-rar-compressed", "vnd.rar", "x-7z-compressed", "msword", "vnd.openxmlformats-officedocument.wordprocessingml.document", "epub+zip", "octet-stream"],
  });
  for (const [path, subtypes] of Object.entries(MIME_SUBTYPE_SELECTION_PRESETS)) {
    assert.deepEqual(mimeSubtypeSelectionPreset(path), subtypes);
    assert.ok(!subtypes.includes("all" as never));
    assert.equal(SETTING_FIELDS.find((field) => field.path === path)?.kind, "list");
  }
});

test("format modes switch only explicitly, make all exclusive and leave selected empty for existing validation", () => {
  const source = Object.freeze(["x-custom", "mp4", "x-custom"]);
  assert.equal(formatSelectionMode(["all"]), "all");
  assert.equal(formatSelectionMode([]), "selected");
  assert.equal(formatSelectionMode(["all", "x-custom"]), "selected");
  assert.deepEqual(selectFormatMode(source, "all"), ["all"]);
  assert.deepEqual(selectFormatMode(["all"], "selected"), []);
  assert.deepEqual(selectFormatMode(source, "selected"), source);
  assert.deepEqual(toggleSelectedFormat(source, "mpeg", true), ["x-custom", "mp4", "x-custom", "mpeg"]);
  assert.deepEqual(toggleSelectedFormat(source, "mp4", false), ["x-custom", "x-custom"]);
  assert.deepEqual(removeSelectedFormat(source, 0), ["mp4", "x-custom"]);
  assert.deepEqual(source, ["x-custom", "mp4", "x-custom"]);
});

test("custom MIME additions keep existing exact values and accept subtypes rather than whole MIME strings", () => {
  for (const subtype of ["x-custom", "epub+zip", "vnd.vendor.example", "vnd.openxmlformats-officedocument.wordprocessingml.document", "X-Old", "x_test"]) assert.ok(isCustomMimeSubtype(subtype));
  for (const subtype of ["", "all", "video/mp4", "application/pdf", "x custom", "x-custom,mp4", " x-custom "]) assert.ok(!isCustomMimeSubtype(subtype));
  const old = ["x-custom", "legacy/opaque", "x-custom"];
  assert.deepEqual(appendCustomMimeSubtype(old, "vnd.vendor.example"), [...old, "vnd.vendor.example"]);
  assert.deepEqual(appendCustomMimeSubtype(old, "x-custom"), old);
  assert.deepEqual(appendCustomMimeSubtype(old, "application/pdf"), old);
  assert.deepEqual(appendCustomMimeSubtype(["all"], "x-custom"), ["x-custom"]);
});

test("existing settings validation still sees non-preset numbers, invalid zero/empty, tokens and selected []", () => {
  for (const [path, value] of [["max_download_task", 7], ["max_concurrent_transmissions", 13], ["start_timeout", 91], ["forward_limit", 37], ["proxy.port", 19089], ["web_port", 19023]] as const) {
    assert.ok(!validateSettings(setSetting(fixture(), path, value)).some((error) => error.path === path));
    for (const invalid of [0, Number.NaN, 1.5]) assert.ok(validateSettings(setSetting(fixture(), path, invalid)).some((error) => error.path === path));
  }
  assert.ok(validateSettings(setSetting(fixture(), "file_formats.audio", [])).some((error) => error.path === "file_formats.audio"));
  assert.ok(validateSettings(setSetting(fixture(), "file_name_prefix", ["legacy-token"])).some((error) => error.path === "file_name_prefix"));
  assert.ok(validateSettings(setSetting(fixture(), "file_path_prefix", ["legacy-token"])).some((error) => error.path === "file_path_prefix"));
  assert.deepEqual(validateSettings(fixture({ file_name_prefix: [], file_path_prefix: [], file_name_prefix_split: "" })), []);
});

test("an explicit selection uses setSetting while retaining revision, secrets, ModelBest numbers and unknown fields", () => {
  const source = fixture({ file_name_prefix: ["caption", "caption", "legacy-token"], file_formats: { audio: ["x-custom"], video: ["all"], document: ["vnd.private"] } });
  const before = structuredClone(source);
  const updated = setSetting(source, "max_download_task", 7);
  assert.equal(updated.max_download_task, 7);
  assert.deepEqual(updated._settings, before._settings);
  assert.deepEqual(updated.video_classifier, before.video_classifier);
  assert.deepEqual(updated.file_formats, before.file_formats);
  assert.deepEqual(updated.file_name_prefix, before.file_name_prefix);
  assert.deepEqual(updated.untouched, before.untouched);
  assert.deepEqual(source, before);
  assert.deepEqual(applyUiSettings(updated, cloudFromSettings(updated), ruleFromSettings(updated)), updated);
});

test("primitive SSR uses one primary select and one separately marked custom input for old values", () => {
  for (const [path, value] of [["max_download_task", 7], ["start_timeout", 91], ["date_format", "%Y%m%d"], ["file_name_prefix_split", "__"]] as const) {
    const html = renderPrimitive(path, value);
    assert.equal(primarySelects(html, path).length, 1);
    assert.equal(textInputs(html, path).length, 0);
    assert.ok(html.includes(`data-setting-custom-path="${path}"`));
    assert.ok(html.includes(`aria-label="自定义：${path}"`));
    assert.ok(html.includes(`value="${CUSTOM_SELECTION_VALUE}" selected=""`));
    assert.ok(html.includes(`value="${value}"`));
  }
  assert.ok(!renderPrimitive("max_download_task", 3).includes("data-setting-custom-path"));
  assert.ok(renderPrimitive("file_name_prefix_split", "").includes('value="" selected=""'));
  assert.ok(renderPrimitive("file_name_prefix_split", " ").includes('value=" " selected=""'));
  assert.ok(renderPrimitive("max_download_task", Number.NaN).includes('value=""'));
});

test("token SSR offers JSON preset values and distinct ordered row selectors, retaining duplicate unknown values", () => {
  const values = ["caption", "legacy-token", "caption"];
  const html = renderToStaticMarkup(createElement(TokenSettingSelect, {
    path: "file_name_prefix", label: "文件名组成", value: values, presets: FILE_NAME_SELECTION_PRESETS, tokens: FILE_NAME_SELECTION_TOKENS,
    onChange: () => assert.fail("render changed tokens"),
  }));
  assert.equal(primarySelects(html, "file_name_prefix").length, 1);
  assert.equal((html.match(/<select\b[^>]*data-setting-token-path="file_name_prefix"/g) || []).length, 3);
  assert.ok(html.includes('value="[&quot;message_id&quot;,&quot;file_name&quot;]"'));
  assert.ok(html.includes('value="[]"'));
  assert.ok(html.includes('value="legacy-token" selected=""'));
  assert.ok(html.includes('data-setting-token-action="add"'));
  for (const action of ["up", "down", "remove"]) assert.ok(html.includes(`data-setting-token-action="${action}"`));
  assert.ok(!html.includes("<textarea"));
  assert.deepEqual(values, ["caption", "legacy-token", "caption"]);
});

test("custom directories have no text inputs and retain empty/old ordered arrays", () => {
  for (const value of [[], ["media_type", "media_datetime", "chat_title"], ["legacy-directory", "chat_title", "chat_title"]]) {
    const html = renderToStaticMarkup(createElement(PathTokensInput, { value, onChange: () => assert.fail("render changed directory") }));
    assert.equal(primarySelects(html, "file_path_prefix").length, 1);
    assert.ok(!/<input\b|<textarea\b/.test(html));
    assert.ok(html.includes('value="[]"'));
    if (value.length) assert.equal((html.match(/<select\b[^>]*data-setting-token-path="file_path_prefix"/g) || []).length, value.length);
  }
});

test("format SSR separates mode, checkboxes, retained values and the custom input", () => {
  const value = ["mpeg", "x-custom", "x-custom"];
  const html = renderToStaticMarkup(createElement(FormatSettingSelect, {
    path: "file_formats.audio", label: "音频格式列表", value, formats: MIME_SUBTYPE_SELECTION_PRESETS["file_formats.audio"],
    onChange: () => assert.fail("render changed formats"),
  }));
  assert.equal(primarySelects(html, "file_formats.audio").length, 1);
  assert.equal(textInputs(html, "file_formats.audio").length, 0);
  assert.ok(html.includes('value="selected" selected=""'));
  assert.ok(html.includes('value="all"'));
  assert.equal((html.match(/<input\b[^>]*data-format-path="file_formats.audio"/g) || []).length, 8);
  assert.equal((html.match(/data-format-action="remove"/g) || []).length, 2);
  assert.ok(html.includes('data-format-value="x-custom"'));
  assert.ok(html.includes('data-setting-custom-path="file_formats.audio"'));
  assert.ok(!html.includes("<textarea"));
  assert.deepEqual(value, ["mpeg", "x-custom", "x-custom"]);
});

test("all-only rendering leaves the original list untouched and hides subtype controls until selected", () => {
  const all = ["all"];
  const html = renderToStaticMarkup(createElement(FormatSettingSelect, {
    path: "file_formats.video", label: "视频格式列表", value: all, formats: MIME_SUBTYPE_SELECTION_PRESETS["file_formats.video"],
    onChange: () => assert.fail("render changed all mode"),
  }));
  assert.ok(html.includes('value="all" selected=""'));
  assert.ok(!html.includes("data-format-value"));
  assert.deepEqual(all, ["all"]);
});

test("all new selectors honor explicit disabled props including token actions and custom MIME controls", () => {
  const primitive = renderPrimitive("web_port", 19023, true);
  const tokens = renderToStaticMarkup(createElement(TokenSettingSelect, { path: "file_name_prefix", label: "文件名组成", value: ["caption", "legacy-token"], presets: FILE_NAME_SELECTION_PRESETS, tokens: FILE_NAME_SELECTION_TOKENS, disabled: true, onChange: () => undefined }));
  const formats = renderToStaticMarkup(createElement(FormatSettingSelect, { path: "file_formats.document", label: "文档格式列表", value: ["x-custom"], formats: MIME_SUBTYPE_SELECTION_PRESETS["file_formats.document"], disabled: true, onChange: () => undefined }));
  for (const html of [primitive, tokens, formats]) {
    for (const control of html.match(/<(?:input|select|button)\b[^>]*>/g) || []) assert.ok(control.includes('disabled=""'), control);
  }
});

test("AdditionalSettings maps only requested paths, leaves secret/URL/path inputs intact and renders env values read-only", () => {
  const source = publicSettingsConfig(fixture({
    max_download_task: 7, date_format: "%Y%m%d", file_name_prefix: ["caption", "message_id", "file_name"],
    file_formats: { audio: ["x-custom"], video: ["all"], document: ["vnd.private"] },
    proxy: { scheme: "socks5", hostname: "proxy.fixture.invalid", port: 19089, password: "synthetic-private-secret" },
    web_port: 19023, _settings: { revision: "selection-fixture-revision", secrets: { "proxy.password": true }, overrides: { web_port: { source: "WEB_PORT", value: 5001 } } },
  }));
  const before = structuredClone(source);
  const renderSection = (section: "rules" | "connection" | "system") => renderToStaticMarkup(createElement(AdditionalSettings, {
    section, config: source, onChange: () => assert.fail("render changed config"), onValidationChange: () => assert.fail("render changed validation"),
  }));
  const rules = renderSection("rules");
  for (const path of ["max_download_task", "max_concurrent_transmissions", "file_name_prefix", "file_name_prefix_split", "date_format", "file_formats.audio", "file_formats.video", "file_formats.document"]) assert.equal(primarySelects(rules, path).length, 1);
  assert.equal(textInputs(rules, "save_path").length, 1);
  const connection = renderSection("connection");
  assert.equal(primarySelects(connection, "proxy.port").length, 1);
  for (const path of ["api_id", "api_hash", "bot_token", "proxy.hostname", "proxy.username", "proxy.password"]) assert.equal(textInputs(connection, path).length, 1);
  assert.ok(!connection.includes("synthetic-private-secret"));
  const system = renderSection("system");
  assert.equal(primarySelects(system, "web_port").length, 1);
  assert.ok(system.includes('value="5001"'));
  assert.ok(!system.includes('value="19023"'));
  assert.ok(primarySelects(system, "web_port")[0].includes('disabled=""'));
  assert.ok(system.includes('data-setting-custom-path="web_port"'));
  assert.equal(effectiveSetting(source, { path: "web_port" }), 5001);
  assert.equal(setSetting(source, "web_port", 8080), source);
  assert.deepEqual(source, before);
});
