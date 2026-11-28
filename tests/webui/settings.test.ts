import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SETTINGS_SECTIONS, SETTING_FIELDS, SUPPORTED_MEDIA_TYPES, SECRET_SETTING_PATHS,
  advancedSettingsProjection, applyAdvancedSettings, applyUiSettings,
  botModeFromSettings, clearSettingSecret, cloudFromSettings, effectiveSetting,
  isSettingLocked, parseSettingList, preserveSettingsOverrides, proxyEnabled,
  publicSettingsConfig, ruleFromSettings, setSetting, settingsSectionForPath,
  settingsSubmission, unsupportedSettingsNames, validateSettings,
} from "../../webui/src/settings";
import { applyVideoClassifierConfig, publicModelBestConfig, videoClassifierFromConfig } from "../../webui/src/modelbest";
import type { RawSettingsConfig } from "../../webui/src/types";

const secret = "synthetic-stored-credential-never-echo";
const fixture = (extra: RawSettingsConfig = {}): RawSettingsConfig => ({
  api_id: "123", api_hash: "", bot_token: "", web_login_secret: "",
  media_types: ["photo", "video", "document", "audio", "voice", "video_note"],
  file_formats: { audio: ["all"], video: ["all"], document: ["all"] },
  file_path_prefix: ["media_type", "chat_title"], file_name_prefix: [],
  file_name_prefix_split: "", generate_video_covers: false,
  upload_drive: { enable_upload_file: false, upload_adapter: "rclone", remote_dir: "", webdav_url: "https://fixture.invalid/dav", webdav_username: "fixture", webdav_password: "", before_upload_file_zip: false, after_upload_file_delete: false, untouched_drive: { value: 7 } },
  bot_download_access_mode: "self", allowed_user_ids: [], proxy: {},
  _settings: { revision: "fixture-revision-7", secrets: { api_hash: true, bot_token: true, "upload_drive.webdav_password": true }, overrides: {} },
  unknown_field: { enabled: false, entries: [] }, ...extra,
});
const roundTrip = (value: RawSettingsConfig) => applyUiSettings(value, cloudFromSettings(value), ruleFromSettings(value));

test("all eight sections retain the original four ids and real backend field paths", () => {
  assert.deepEqual(SETTINGS_SECTIONS.map((item) => item.id), ["storage", "rules", "connection", "analysis", "notifications", "messages", "system", "advanced"]);
  for (const name of ["max_download_task", "max_concurrent_transmissions", "file_name_prefix_split", "enable_download_txt", "proxy.enabled", "replace_advertisement_list", "hide_file_name", "web_host", "language"]) assert.ok(SETTING_FIELDS.some((field) => field.path === name));
  for (const name of ["drop_no_audio_video", "restart_program", "downloadRateLimitKb", "autoSync", "dateThreshold"]) assert.ok(!SETTING_FIELDS.some((field) => field.path === name));
});

test("an unrelated save never enables uploading or replaces an adapter", () => {
  for (const adapter of ["rclone", "aligo", "webdav", "historical-unknown"]) for (const enabled of [false, true]) {
    const config = fixture(); config.upload_drive.upload_adapter = adapter; config.upload_drive.enable_upload_file = enabled;
    assert.deepEqual(roundTrip(config), config);
  }
  assert.deepEqual(roundTrip({}), {}, "Missing upload settings remain missing, rather than being fabricated");
});

test("every valid custom directory order and flat path survives an unrelated save", () => {
  for (const prefix of [[], ["chat_title"], ["media_type", "chat_title"], ["chat_title", "media_datetime", "media_type"], ["media_type", "media_datetime", "chat_title"]]) {
    const config = fixture({ file_path_prefix: prefix });
    assert.equal(ruleFromSettings(config).savePathPattern, "custom");
    assert.deepEqual(roundTrip(config).file_path_prefix, prefix);
  }
});

test("only an explicit preset change rewrites the directory prefix", () => {
  const original = fixture();
  const next = applyUiSettings(original, cloudFromSettings(original), { ...ruleFromSettings(original), savePathPattern: "date_channel" });
  assert.deepEqual(next.file_path_prefix, ["media_datetime", "chat_title"]);
  assert.deepEqual(original.file_path_prefix, ["media_type", "chat_title"]);
  assert.equal(ruleFromSettings(next).savePathPattern, "date_channel");
});

test("false, empty strings, arrays and dictionaries remain actual values", () => {
  const source = fixture({ enable_download_txt: false, group_add_advertisement: {}, filter_advertisement_list: [], replace_advertisement_list: [] });
  const next = roundTrip(source);
  assert.equal(next.upload_drive.remote_dir, ""); assert.equal(next.file_name_prefix_split, "");
  assert.equal(next.upload_drive.after_upload_file_delete, false);
  assert.deepEqual(next.file_name_prefix, []); assert.deepEqual(next.group_add_advertisement, {});
  assert.deepEqual(next.allowed_user_ids, []); assert.equal(next.enable_download_txt, false);
  assert.deepEqual(next.unknown_field, source.unknown_field);
});

test("old bootstrap credentials are blanked before UI state is constructed", () => {
  const source = fixture({ api_hash: secret, bot_token: secret, web_login_secret: secret, proxy: { scheme: "socks5", hostname: "proxy.invalid", port: 1080, password: secret }, video_classifier: { api_key: secret }, unknown_field: { private_token: secret } });
  source.upload_drive.webdav_password = secret;
  const publicConfig = publicSettingsConfig(source);
  assert.ok(!JSON.stringify(publicConfig).includes(secret));
  for (const path of SECRET_SETTING_PATHS) assert.equal(publicConfig._settings?.secrets?.[path], true);
  assert.equal(publicConfig.api_hash, ""); assert.equal(publicConfig.proxy.password, "");
  assert.equal(publicConfig.video_classifier.api_key, "");
  assert.equal(source.api_hash, secret, "The original object is not mutated");
  assert.equal(cloudFromSettings(source).password, "", "Even direct cloud projections never copy a saved password");
});

test("a blank-secret request retains configured status and revision without replaying credentials", () => {
  const source = publicSettingsConfig(fixture({ api_hash: secret }));
  const next = settingsSubmission(roundTrip(source));
  assert.equal(next.api_hash, ""); assert.equal(next._settings?.secrets?.api_hash, true);
  assert.equal(next._settings?.revision, "fixture-revision-7");
  assert.ok(!next._clear_secrets); assert.ok(!JSON.stringify(next).includes(secret));
});

test("a newly entered secret is sent only as an explicit update and blanked in the next public state", () => {
  const source = publicSettingsConfig(fixture());
  const request = setSetting(source, "api_hash", "synthetic-new-credential");
  assert.equal(settingsSubmission(request).api_hash, "synthetic-new-credential");
  const publicResponse = publicSettingsConfig(request);
  assert.equal(publicResponse.api_hash, ""); assert.equal(publicResponse._settings?.secrets?.api_hash, true);
  assert.equal(source.api_hash, "");
});

test("secret clearing is explicit, reversible, and cancelled by entering a replacement", () => {
  const source = fixture();
  const cleared = clearSettingSecret(source, "upload_drive.webdav_password");
  assert.deepEqual(cleared._clear_secrets, ["upload_drive.webdav_password"]);
  assert.equal(cleared.upload_drive.webdav_password, "");
  const replaced = setSetting(cleared, "upload_drive.webdav_password", "synthetic-new-password");
  assert.deepEqual(replaced._clear_secrets, []); assert.equal(replaced.upload_drive.webdav_password, "synthetic-new-password");
  assert.ok(!source._clear_secrets);
});

test("environment values display their effective value but edits and clears are blocked", () => {
  const source = fixture({ web_host: "0.0.0.0" });
  source._settings!.overrides = { web_host: { source: "WEB_HOST", value: "127.0.0.1" }, api_hash: { source: "API_HASH", value: secret } };
  const publicConfig = publicSettingsConfig(source);
  assert.equal(publicConfig._settings?.overrides?.api_hash.value, undefined);
  assert.equal(effectiveSetting(publicConfig, { path: "web_host", defaultValue: "" }), "127.0.0.1");
  assert.equal(isSettingLocked(publicConfig, "web_host"), true);
  assert.equal(setSetting(publicConfig, "web_host", "changed.invalid"), publicConfig);
  assert.equal(clearSettingSecret(publicConfig, "api_hash"), publicConfig);
  const request = preserveSettingsOverrides(publicConfig, { ...publicConfig, web_host: "127.0.0.1", _clear_secrets: ["api_hash"] });
  assert.equal(request.web_host, "0.0.0.0", "Effective values are not silently persisted over the stored value");
  assert.equal(request._settings?.revision, "fixture-revision-7"); assert.ok(!request._clear_secrets);
});

test("a whole-proxy environment override locks all children without revealing its password", () => {
  const source = fixture(); source._settings!.overrides = { proxy: { source: "PROXY", value: { scheme: "socks5", hostname: "env.invalid", port: 1080, password: secret } } };
  const next = publicSettingsConfig(source);
  assert.ok(isSettingLocked(next, "proxy.hostname")); assert.ok(proxyEnabled(next));
  assert.equal(effectiveSetting(next, { path: "proxy.hostname", defaultValue: "" }), "env.invalid");
  assert.ok(!JSON.stringify(next).includes(secret));
});

test("the derived proxy switch disables with an empty object, never an enabled:false config", () => {
  const source = fixture({ proxy: { scheme: "socks5", hostname: "proxy.invalid", port: 1080, username: "fixture", password: "" } });
  assert.ok(proxyEnabled(source));
  const disabled = setSetting(source, "proxy.enabled", false);
  assert.deepEqual(disabled.proxy, {}); assert.equal(proxyEnabled(disabled), false);
  assert.deepEqual(settingsSubmission(disabled).proxy, {});
  const enabled = setSetting(disabled, "proxy.enabled", true);
  assert.ok(proxyEnabled(enabled)); assert.equal(enabled.proxy.scheme, "socks5");
  assert.ok(!Object.hasOwn(enabled.proxy, "enabled"));
  assert.ok(validateSettings(enabled).some((item) => item.path === "proxy.hostname"));
});

test("legacy proxy.enabled is removed at the submission boundary", () => {
  assert.deepEqual(settingsSubmission(fixture({ proxy: { enabled: false, hostname: "old.invalid" } })).proxy, {});
  assert.deepEqual(settingsSubmission(fixture({ proxy: { enabled: true, hostname: "proxy.invalid", port: 1080 } })).proxy, { hostname: "proxy.invalid", port: 1080 });
});

test("advanced JSON contains only chat identifiers and actual download filters", () => {
  const source = fixture({ chat: [{ chat_id: "-100123", download_filter: "file_size > 10MB", last_read_message_id: 77, ids_to_retry: [4], upload_telegram_chat_id: "old-target", marker: { retained: true } }] });
  assert.deepEqual(advancedSettingsProjection(source), { chat: [{ chat_id: "-100123", download_filter: "file_size > 10MB" }] });
  const draft = applyAdvancedSettings(source, '{"chat":[{"chat_id":"-100123","download_filter":"media_type == \'video\'"}]}');
  assert.deepEqual(draft.chat[0].marker, { retained: true });
  const request = settingsSubmission(draft);
  assert.ok(!Object.hasOwn(request.chat[0], "last_read_message_id"));
  assert.ok(!Object.hasOwn(request.chat[0], "ids_to_retry"));
  assert.equal(request.chat[0].download_filter, "media_type == 'video'");
  assert.deepEqual(source.chat[0].ids_to_retry, [4]);
});

test("advanced JSON rejects cursor edits, credentials, unsupported properties and duplicate chats", () => {
  for (const input of ['{"api_hash":"new","chat":[]}', '{"chat":[{"chat_id":1,"last_read_message_id":0}]}', '{"chat":[{"chat_id":1},{"chat_id":"1"}]}', '{"chat":[{"chat_id":""}]}', '{"chat":false}', '{']) assert.throws(() => applyAdvancedSettings(fixture(), input));
  assert.deepEqual(applyAdvancedSettings(fixture(), '{"chat":[]}').chat, []);
});

test("ModelBest defaults and privacy gates survive an unrelated complete-settings save", () => {
  const source = publicSettingsConfig(publicModelBestConfig(fixture({ video_classifier: { provider: "modelbest", api_base: "https://api.modelbest.ai/v1", api_key: secret, api_key_configured: true, share_source_text: false, use_subtitles: false, transcribe: true } })));
  const next = applyVideoClassifierConfig(roundTrip(source), videoClassifierFromConfig(source));
  assert.equal(next.video_classifier.model, "MiniCPM-V-4.7-35B-A3B");
  assert.equal(next.video_classifier.text_model, "MiniCPM5-2B");
  assert.equal(next.video_classifier.transcribe, false); assert.equal(next.video_classifier.share_source_text, false); assert.equal(next.video_classifier.use_subtitles, false);
  assert.equal(next.video_classifier.api_key, ""); assert.equal(next.video_classifier.api_key_configured, true);
  assert.equal(next._settings?.revision, "fixture-revision-7");
});

test("only six confirmed download consumers are offered, and old unknown media values are preserved", () => {
  assert.deepEqual(SUPPORTED_MEDIA_TYPES.map(([name]) => name), ["photo", "video", "document", "audio", "voice", "video_note"]);
  const source = fixture({ media_types: ["video_note", "historical-unknown"] });
  assert.deepEqual(roundTrip(source).media_types, source.media_types);
});

test("validation errors have actual paths for section navigation and reject invalid tokens", () => {
  const source = fixture({ max_download_task: 0, web_port: 70000, file_name_prefix: ["unknown"], file_path_prefix: ["unknown"] });
  const paths = validateSettings(source).map((error) => error.path);
  for (const path of ["max_download_task", "web_port", "file_name_prefix", "file_path_prefix"]) assert.ok(paths.includes(path));
  assert.equal(settingsSectionForPath("web_port"), "system"); assert.equal(settingsSectionForPath("proxy.hostname"), "connection"); assert.equal(settingsSectionForPath("chat.0.download_filter"), "advanced");
});

test("real arrays and object shapes are validated without replacing legitimate empty values", () => {
  assert.deepEqual(validateSettings(fixture()), []);
  assert.ok(validateSettings(fixture({ bot_download_access_mode: "allowed" })).some((error) => error.path === "allowed_user_ids"));
  assert.ok(validateSettings(fixture({ group_add_advertisement: [] })).some((error) => error.path === "group_add_advertisement"));
  const formats = fixture(); formats.file_formats.video = [];
  assert.ok(validateSettings(formats).some((error) => error.path === "file_formats.video"));
  assert.deepEqual(parseSettingList("all\nmp4, ogg； pdf"), ["all", "mp4", "ogg", "pdf"]);
});

test("unknown raw fields are retained, not exposed as effective structured controls", () => {
  const source = fixture({ restart_program: true, extra_runtime_setting: { value: 42 } });
  assert.deepEqual(roundTrip(source).extra_runtime_setting, { value: 42 });
  assert.ok(unsupportedSettingsNames(source).includes("extra_runtime_setting"));
  assert.ok(unsupportedSettingsNames(source).includes("restart_program"));
  assert.equal(botModeFromSettings({ bot_allow_public_download: true }), "public");
  assert.equal(botModeFromSettings({ allowed_user_ids: [123] }), "allowed");
});

test("Web login protection supports preserving or replacing its password, not clearing it", () => {
  const source = publicSettingsConfig(fixture({ web_login_secret: secret }));
  assert.equal(source.web_login_secret, "");
  assert.equal(clearSettingSecret(source, "web_login_secret"), source);
  assert.equal(setSetting(source, "web_login_secret", "synthetic-new-web-password").web_login_secret, "synthetic-new-web-password");
});

test("metadata-declared and legacy camel-case credentials are scrubbed as well", () => {
  const source = fixture({ custom_auth: secret, video_classifier: { apiKey: secret }, _settings: { revision: "fixture-revision-8", secrets: { custom_auth: true }, overrides: {} } });
  const publicConfig = publicSettingsConfig(source);
  assert.equal(publicConfig.custom_auth, "");
  assert.equal(publicConfig.video_classifier.apiKey, "");
  assert.equal(publicConfig._settings?.revision, "fixture-revision-8");
  assert.ok(!JSON.stringify(publicConfig).includes(secret));
});
