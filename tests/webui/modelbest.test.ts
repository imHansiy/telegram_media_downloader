import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyVideoClassifierConfig,
  modelBestConfigAfterSave,
  modelBestTextModel,
  modelBestVisionModel,
  publicModelBestConfig,
  videoClassifierFromConfig,
} from "../../webui/src/modelbest";
import {
  MODELBEST_API_BASE,
  MODELBEST_PROVIDER,
  MODELBEST_TEXT_MODELS,
  MODELBEST_VISION_MODELS,
  defaultVideoClassifier,
  type VideoClassifierConfig,
} from "../../webui/src/types";

const serverSecret = "synthetic-server-secret-never-return";
const newKey = "synthetic-new-modelbest-key";
const uiConfig = (changes: Partial<VideoClassifierConfig> = {}): VideoClassifierConfig => ({
  ...defaultVideoClassifier,
  resourceTypes: [...defaultVideoClassifier.resourceTypes],
  ...changes,
});
const configuredServer = (changes: Record<string, unknown> = {}) => ({
  video_classifier: {
    provider: MODELBEST_PROVIDER,
    api_base: MODELBEST_API_BASE,
    model: MODELBEST_VISION_MODELS[0],
    text_model: MODELBEST_TEXT_MODELS[0],
    api_key: "",
    api_key_configured: true,
    ...changes,
  },
});

test("defaults select official visual/text models and keep every evidence opt-in closed", () => {
  assert.equal(defaultVideoClassifier.provider, "modelbest");
  assert.equal(defaultVideoClassifier.apiBase, "https://api.modelbest.ai/v1");
  assert.deepEqual(MODELBEST_VISION_MODELS, ["MiniCPM-V-4.7-35B-A3B", "MiniCPM-V-4.7-1B"]);
  assert.deepEqual(MODELBEST_TEXT_MODELS, ["MiniCPM5-2B", "MiniCPM5-1B"]);
  assert.equal(defaultVideoClassifier.model, MODELBEST_VISION_MODELS[0]);
  assert.equal(defaultVideoClassifier.textModel, MODELBEST_TEXT_MODELS[0]);
  assert.equal(defaultVideoClassifier.apiKey, "");
  assert.equal(defaultVideoClassifier.apiKeyConfigured, false);
  assert.equal(defaultVideoClassifier.enable, false);
  assert.equal(defaultVideoClassifier.transcribe, false);
  assert.equal(defaultVideoClassifier.shareSourceText, false);
  assert.equal(defaultVideoClassifier.useSubtitles, false);
});

test("snake/camel mapping preserves valid presets, zero threshold, budgets and selected resources", () => {
  const source = configuredServer({
    enable: true,
    model: MODELBEST_VISION_MODELS[1], text_model: MODELBEST_TEXT_MODELS[1],
    max_frames: "8", narrative_frames: "18", timeout: "75", max_file_size_mb: "512",
    min_confidence: 0, resource_types: ["video", "document"],
    transcribe: true, share_source_text: true, use_subtitles: true,
    max_audio_seconds: "123", organize_folders: false,
  });
  const mapped = videoClassifierFromConfig(source);
  assert.deepEqual(mapped, {
    ...uiConfig(), enable: true, apiKeyConfigured: true,
    model: MODELBEST_VISION_MODELS[1], textModel: MODELBEST_TEXT_MODELS[1],
    maxFrames: 8, narrativeFrames: 18, timeoutSec: 75, maxVideoSizeMb: 512,
    minConfidence: 0, resourceTypes: ["video", "document"],
    transcribe: false, shareSourceText: true, useSubtitles: true,
    maxAudioSeconds: 123, organizeFolders: false,
  });
  const saved = applyVideoClassifierConfig(source, mapped).video_classifier;
  assert.equal(saved.model, MODELBEST_VISION_MODELS[1]);
  assert.equal(saved.text_model, MODELBEST_TEXT_MODELS[1]);
  assert.equal(saved.max_frames, 8); assert.equal(saved.narrative_frames, 18);
  assert.equal(saved.timeout, 75); assert.equal(saved.max_file_size_mb, 512);
  assert.equal(saved.max_video_size_mb, 512); assert.equal(saved.min_confidence, 0);
  assert.deepEqual(saved.resource_types, ["video", "document"]);
  assert.equal(saved.max_audio_seconds, 123); assert.equal(saved.organize_folders, false);
  assert.equal(saved.transcribe, false);
});

test("all server raw credentials are excluded, including current ModelBest credentials", () => {
  for (const provider of ["modelbest", "openai", "cpa", "grok", undefined]) {
    const source = configuredServer({ provider, api_key: serverSecret, api_key_configured: true });
    const mapped = videoClassifierFromConfig(source);
    assert.equal(mapped.apiKey, "", String(provider));
    assert.equal(mapped.apiKeyConfigured, provider === MODELBEST_PROVIDER, String(provider));
    const publicConfig = publicModelBestConfig(source);
    assert.equal(publicConfig.video_classifier.api_key, "");
    assert.equal(JSON.stringify(publicConfig).includes(serverSecret), false);
  }
});

test("legacy providers/endpoints/models migrate without old keys, effort or ASR", () => {
  const legacy = {
    media_types: ["photo", "video", "audio", "voice"],
    upload_drive: { remote_dir: "/synthetic-history" },
    history: [{ id: "previous-analysis", ai_summary: "preserved" }],
    video_classifier: {
      provider: "cpa", api_base: "https://legacy.invalid/v1", api_key: serverSecret,
      api_key_configured: true, model: "grok-legacy", text_model: "gpt-legacy",
      enable: true, reasoning_effort: "high", reasoningEffort: "medium", transcribe: true,
      min_confidence: 0.8, max_file_size_mb: 4096, max_frames: 10, narrative_frames: 12,
      timeout: 100, max_audio_seconds: 210, share_source_text: false, use_subtitles: false,
      resource_types: ["audio", "document"], organize_folders: false, max_text_chars: 6789,
    },
  };
  const original = JSON.parse(JSON.stringify(legacy));
  const publicConfig = publicModelBestConfig(legacy);
  const vc = publicConfig.video_classifier;
  assert.equal(vc.provider, MODELBEST_PROVIDER); assert.equal(vc.api_base, MODELBEST_API_BASE);
  assert.equal(vc.model, MODELBEST_VISION_MODELS[0]); assert.equal(vc.text_model, MODELBEST_TEXT_MODELS[0]);
  assert.equal(vc.api_key, ""); assert.equal(vc.api_key_configured, false);
  assert.equal(vc.transcribe, false); assert.equal(Object.hasOwn(vc, "reasoning_effort"), false);
  assert.equal(Object.hasOwn(vc, "reasoningEffort"), false);
  assert.equal(vc.enable, true); assert.equal(vc.min_confidence, 0.8);
  assert.equal(vc.max_file_size_mb, 4096); assert.equal(vc.max_frames, 10);
  assert.equal(vc.narrative_frames, 12); assert.equal(vc.timeout, 100); assert.equal(vc.max_audio_seconds, 210);
  assert.equal(vc.share_source_text, false); assert.equal(vc.use_subtitles, false);
  assert.equal(vc.organize_folders, false); assert.equal(vc.max_text_chars, 6789);
  assert.deepEqual(vc.resource_types, ["audio", "document"]);
  assert.deepEqual(publicConfig.media_types, legacy.media_types);
  assert.deepEqual(publicConfig.upload_drive, legacy.upload_drive);
  assert.deepEqual(publicConfig.history, legacy.history);
  assert.deepEqual(legacy, original, "Migration must not mutate the caller's config/history");
});

test("missing and malformed classifier values return independent default configurations", () => {
  for (const value of [undefined, null, false, "legacy", [], 1]) {
    assert.deepEqual(videoClassifierFromConfig({ video_classifier: value }), uiConfig());
  }
  const first = videoClassifierFromConfig({});
  const second = videoClassifierFromConfig({});
  first.resourceTypes.length = 0;
  assert.deepEqual(second.resourceTypes, defaultVideoClassifier.resourceTypes);
  assert.notEqual(second.resourceTypes, defaultVideoClassifier.resourceTypes);
});

test("only advertised model-family presets are accepted; TTS and OCR never become ASR/vision/text models", () => {
  for (const model of MODELBEST_VISION_MODELS) assert.equal(modelBestVisionModel(` ${model} `), model);
  for (const model of MODELBEST_TEXT_MODELS) assert.equal(modelBestTextModel(` ${model} `), model);
  for (const model of ["VoxCPM2", "MiniCPM-OCR-1.0", "MiniCPM-OCR-Jev", "gpt-4o-mini", "fixture-model-edited", null, 1]) {
    assert.equal(modelBestVisionModel(model), MODELBEST_VISION_MODELS[0]);
    assert.equal(modelBestTextModel(model), MODELBEST_TEXT_MODELS[0]);
  }
  assert.equal(modelBestVisionModel(MODELBEST_TEXT_MODELS[1]), MODELBEST_VISION_MODELS[0]);
  assert.equal(modelBestTextModel(MODELBEST_VISION_MODELS[1]), MODELBEST_TEXT_MODELS[0]);
});

test("apply drops stale credentials from a non-ModelBest UI value and fixes provider/base/presets", () => {
  const staleUi = {
    ...uiConfig(), provider: "openai", apiBase: "https://legacy.invalid/v1", apiKey: serverSecret,
    apiKeyConfigured: true, model: "legacy-vision", textModel: "legacy-text", transcribe: true,
  } as unknown as VideoClassifierConfig;
  const applied = applyVideoClassifierConfig(configuredServer({ api_key: serverSecret }), staleUi).video_classifier;
  assert.equal(applied.provider, MODELBEST_PROVIDER); assert.equal(applied.api_base, MODELBEST_API_BASE);
  assert.equal(applied.api_key, ""); assert.equal(applied.api_key_configured, false);
  assert.equal(applied.model, MODELBEST_VISION_MODELS[0]); assert.equal(applied.text_model, MODELBEST_TEXT_MODELS[0]);
  assert.equal(applied.transcribe, false);
});

test("an explicitly entered ModelBest key is trimmed only in the request and never changes the caller", () => {
  const source = configuredServer({ api_key: serverSecret, reasoning_effort: "legacy", enable: false });
  const original = JSON.parse(JSON.stringify(source));
  const input = uiConfig({ apiKey: `  ${newKey}\n`, apiKeyConfigured: true, transcribe: true, enable: true });
  const request = applyVideoClassifierConfig(source, input);
  assert.equal(request.video_classifier.api_key, newKey);
  assert.equal(request.video_classifier.api_key_configured, true);
  assert.equal(request.video_classifier.enable, true);
  assert.equal(request.video_classifier.transcribe, false);
  assert.equal(Object.hasOwn(request.video_classifier, "reasoning_effort"), false);
  assert.equal(input.apiKey, `  ${newKey}\n`);
  assert.deepEqual(source, original);
});

test("a blank-key save passes configured status for a server/environment ModelBest key", () => {
  const source = configuredServer();
  const mapped = videoClassifierFromConfig(source);
  assert.equal(mapped.apiKey, ""); assert.equal(mapped.apiKeyConfigured, true);
  const request = applyVideoClassifierConfig(source, { ...mapped, timeoutSec: 76 });
  assert.equal(request.video_classifier.api_key, "");
  assert.equal(request.video_classifier.api_key_configured, true);
  assert.equal(request.video_classifier.timeout, 76);
  assert.equal(videoClassifierFromConfig(modelBestConfigAfterSave(request, source)).apiKeyConfigured, true);
});

test("text sharing and subtitles accept only explicit true in both directions", () => {
  for (const value of [undefined, null, false, "true", "yes", 1]) {
    const read = videoClassifierFromConfig(configuredServer({ share_source_text: value, use_subtitles: value }));
    assert.equal(read.shareSourceText, false); assert.equal(read.useSubtitles, false);
    const write = applyVideoClassifierConfig({}, {
      ...uiConfig(), shareSourceText: value, useSubtitles: value,
    } as unknown as VideoClassifierConfig).video_classifier;
    assert.equal(write.share_source_text, false); assert.equal(write.use_subtitles, false);
  }
  const enabled = videoClassifierFromConfig(configuredServer({ share_source_text: true, use_subtitles: true }));
  assert.equal(enabled.shareSourceText, true); assert.equal(enabled.useSubtitles, true);
  const request = applyVideoClassifierConfig({}, enabled).video_classifier;
  assert.equal(request.share_source_text, true); assert.equal(request.use_subtitles, true);
});

test("key-configured flags are public booleans, never inferred from incoming raw keys", () => {
  for (const value of [undefined, false, null, "true", 1]) {
    const mapped = videoClassifierFromConfig(configuredServer({ api_key: serverSecret, api_key_configured: value }));
    assert.equal(mapped.apiKey, ""); assert.equal(mapped.apiKeyConfigured, false);
    const request = applyVideoClassifierConfig({}, {
      ...uiConfig(), apiKeyConfigured: value,
    } as unknown as VideoClassifierConfig);
    assert.equal(request.video_classifier.api_key_configured, false);
  }
});

test("successful legacy-shaped responses clear newly entered keys and preserve status on later blank saves", () => {
  const request = applyVideoClassifierConfig({}, uiConfig({ apiKey: newKey }));
  const after = modelBestConfigAfterSave(request);
  assert.equal(after.video_classifier.api_key, "");
  assert.equal(after.video_classifier.api_key_configured, true);
  assert.equal(JSON.stringify(after).includes(newKey), false);
  const later = applyVideoClassifierConfig(after, videoClassifierFromConfig(after));
  assert.equal(later.video_classifier.api_key, "");
  assert.equal(later.video_classifier.api_key_configured, true);
  assert.equal(request.video_classifier.api_key, newKey, "Request objects stay separate from public state");
});

test("canonical save responses are authoritative and remain public even with an accidental raw key", () => {
  const request = applyVideoClassifierConfig({}, uiConfig({ apiKey: newKey, apiKeyConfigured: true }));
  const response = configuredServer({ api_key: serverSecret, api_key_configured: false, model: MODELBEST_VISION_MODELS[1] });
  const after = modelBestConfigAfterSave(request, response);
  assert.equal(after.video_classifier.api_key, "");
  assert.equal(after.video_classifier.api_key_configured, false);
  assert.equal(after.video_classifier.model, MODELBEST_VISION_MODELS[1]);
  assert.equal(JSON.stringify(after).includes(serverSecret), false);
  assert.equal(JSON.stringify(after).includes(newKey), false);
});

test("legacy response fallback never retains another provider's raw key or configured flag", () => {
  const after = modelBestConfigAfterSave({
    video_classifier: { provider: "cpa", api_key: serverSecret, api_key_configured: true, transcribe: true },
  });
  assert.equal(after.video_classifier.api_key, "");
  assert.equal(after.video_classifier.api_key_configured, false);
  assert.equal(after.video_classifier.transcribe, false);
});

test("old video-size alias is supported without changing resource selections or missing-value defaults", () => {
  const read = videoClassifierFromConfig(configuredServer({ max_video_size_mb: 777, resource_types: [] }));
  assert.equal(read.maxVideoSizeMb, 777); assert.deepEqual(read.resourceTypes, []);
  const written = applyVideoClassifierConfig({}, read).video_classifier;
  assert.equal(written.max_file_size_mb, 777); assert.equal(written.max_video_size_mb, 777);
  assert.deepEqual(written.resource_types, []);
  assert.equal(written.transcribe, false);
});
