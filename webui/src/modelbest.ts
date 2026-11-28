import {
  MODELBEST_API_BASE,
  MODELBEST_PROVIDER,
  MODELBEST_TEXT_MODELS,
  MODELBEST_VISION_MODELS,
  defaultVideoClassifier,
  type VideoClassifierConfig,
} from "./types";

function classifierFrom(config: Record<string, any>): Record<string, any> {
  const value = config.video_classifier;
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function modelBestVisionModel(value: unknown) {
  const model = typeof value === "string" ? value.trim() : "";
  return MODELBEST_VISION_MODELS.find((preset) => preset === model) ??
    defaultVideoClassifier.model;
}

export function modelBestTextModel(value: unknown) {
  const model = typeof value === "string" ? value.trim() : "";
  return MODELBEST_TEXT_MODELS.find((preset) => preset === model) ??
    defaultVideoClassifier.textModel;
}

/** Read only public status from the server, never its raw credential. */
export function videoClassifierFromConfig(
  config: Record<string, any>,
): VideoClassifierConfig {
  const vc = classifierFrom(config);
  return {
    enable: vc.enable === true,
    provider: MODELBEST_PROVIDER,
    apiBase: MODELBEST_API_BASE,
    apiKey: "",
    apiKeyConfigured:
      vc.provider === MODELBEST_PROVIDER && vc.api_key_configured === true,
    model: modelBestVisionModel(vc.model),
    textModel: modelBestTextModel(vc.text_model),
    maxFrames: Number(vc.max_frames) || defaultVideoClassifier.maxFrames,
    narrativeFrames: Number(vc.narrative_frames) || defaultVideoClassifier.narrativeFrames,
    timeoutSec: Number(vc.timeout) || defaultVideoClassifier.timeoutSec,
    maxVideoSizeMb:
      Number(vc.max_file_size_mb ?? vc.max_video_size_mb) ||
      defaultVideoClassifier.maxVideoSizeMb,
    minConfidence:
      vc.min_confidence == null
        ? defaultVideoClassifier.minConfidence
        : Number(vc.min_confidence),
    resourceTypes: Array.isArray(vc.resource_types)
      ? [...vc.resource_types]
      : [...defaultVideoClassifier.resourceTypes],
    transcribe: false,
    shareSourceText: vc.share_source_text === true,
    useSubtitles: vc.use_subtitles === true,
    maxAudioSeconds:
      Number(vc.max_audio_seconds) || defaultVideoClassifier.maxAudioSeconds,
    organizeFolders: vc.organize_folders !== false,
  };
}

/** Write a fixed ModelBest request; only an explicitly entered ModelBest key is sent. */
export function applyVideoClassifierConfig(
  currentConfig: Record<string, any>,
  vc: VideoClassifierConfig,
): Record<string, any> {
  const existing = { ...classifierFrom(currentConfig) };
  delete existing.reasoning_effort;
  delete existing.reasoningEffort;
  const isModelBest = vc.provider === MODELBEST_PROVIDER;
  return {
    ...currentConfig,
    video_classifier: {
      ...existing,
      enable: vc.enable === true,
      provider: MODELBEST_PROVIDER,
      api_base: MODELBEST_API_BASE,
      api_key: isModelBest && typeof vc.apiKey === "string" ? vc.apiKey.trim() : "",
      api_key_configured: isModelBest && vc.apiKeyConfigured === true,
      model: modelBestVisionModel(vc.model),
      text_model: modelBestTextModel(vc.textModel),
      max_frames: Number(vc.maxFrames) || defaultVideoClassifier.maxFrames,
      narrative_frames: Number(vc.narrativeFrames) || defaultVideoClassifier.narrativeFrames,
      timeout: Number(vc.timeoutSec) || defaultVideoClassifier.timeoutSec,
      max_video_size_mb:
        Number(vc.maxVideoSizeMb) || defaultVideoClassifier.maxVideoSizeMb,
      max_file_size_mb:
        Number(vc.maxVideoSizeMb) || defaultVideoClassifier.maxVideoSizeMb,
      min_confidence: Number(vc.minConfidence),
      resource_types: [...vc.resourceTypes],
      transcribe: false,
      share_source_text: vc.shareSourceText === true,
      use_subtitles: vc.useSubtitles === true,
      max_audio_seconds:
        Number(vc.maxAudioSeconds) || defaultVideoClassifier.maxAudioSeconds,
      organize_folders: vc.organizeFolders !== false,
    },
  };
}

/** Keep raw state public too, including legacy/bootstrap and secondary save paths. */
export function publicModelBestConfig(config: Record<string, any>): Record<string, any> {
  return applyVideoClassifierConfig(config, videoClassifierFromConfig(config));
}

/** Consume canonical public save responses; older responses may omit the config. */
export function modelBestConfigAfterSave(
  submitted: Record<string, any>,
  publicResponse?: Record<string, any>,
): Record<string, any> {
  if (publicResponse && typeof publicResponse === "object" && !Array.isArray(publicResponse)) {
    return publicModelBestConfig(publicResponse);
  }
  const vc = classifierFrom(submitted);
  return publicModelBestConfig({
    ...submitted,
    video_classifier: {
      ...vc,
      api_key_configured:
        vc.provider === MODELBEST_PROVIDER &&
        (vc.api_key_configured === true ||
          (typeof vc.api_key === "string" && vc.api_key.trim().length > 0)),
    },
  });
}
