"""Compatibility entry point; new code uses module.resource_analysis."""

from module.resource_analysis import analyze_resource, category_to_dir
from module.modelbest import DEFAULT_API_BASE, DEFAULT_MODEL, DEFAULT_TEXT_MODEL


async def classify_video(
    video_path,
    api_key="",
    api_base=DEFAULT_API_BASE,
    model=DEFAULT_MODEL,
    max_frames=4,
    timeout=60,
    text_hints=None,
    transcribe=False,
    progress_callback=None,
    *,
    text_model=DEFAULT_TEXT_MODEL,
):
    return await analyze_resource(
        video_path,
        api_key,
        api_base,
        model,
        max_frames,
        timeout,
        text_hints,
        transcribe,
        progress_callback,
        media_type="video",
        text_model=text_model,
    )
