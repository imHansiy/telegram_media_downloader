"""ModelBest-only recognition settings and process-wide request admission.

No credentials are loaded at import time. The application loads its private
runtime environment; isolated tests can keep MODELBEST_API_KEY explicitly empty.
"""

import asyncio
import copy
import os
import threading
import time
from collections import deque
from urllib.parse import urlsplit

PROVIDER = "modelbest"
DEFAULT_API_BASE = "https://api.modelbest.ai/v1"
VISION_MODELS = ("MiniCPM-V-4.7-35B-A3B", "MiniCPM-V-4.7-1B")
TEXT_MODELS = ("MiniCPM5-2B", "MiniCPM5-1B")
DEFAULT_MODEL = VISION_MODELS[0]
DEFAULT_TEXT_MODEL = TEXT_MODELS[0]
AUDIO_TRANSCRIPTION_AVAILABLE = False


def _scalar(value):
    return value.strip() if isinstance(value, str) else ""


def is_modelbest_base(value):
    """Only the requested official .ai endpoint is trusted for stored keys."""
    try:
        url = urlsplit(_scalar(value))
        return (
            url.scheme == "https"
            and url.hostname == "api.modelbest.ai"
            and url.port in (None, 443)
            and not url.username
            and not url.password
            and not url.query
            and not url.fragment
            and url.path.rstrip("/") in ("", "/v1", "/v1/chat/completions")
        )
    except ValueError:
        return False


def _model(value, allowed, env_value, fallback):
    value = _scalar(value)
    if value in allowed:
        return value
    env_value = _scalar(env_value)
    return env_value if env_value in allowed else fallback


def resolve_api_key(config=None, *, environment=None):
    """Never reuse an OpenAI/CPA key merely because it occupied api_key."""
    config = config or {}
    environment = os.environ if environment is None else environment
    if is_modelbest_base(config.get("api_base")):
        configured = _scalar(config.get("api_key"))
        if configured:
            return configured
    return _scalar(environment.get("MODELBEST_API_KEY"))


def normalize_modelbest_config(config=None, *, environment=None):
    """Preserve analysis limits and opt-ins, replacing all retired model routing."""
    source = config if isinstance(config, dict) else {}
    result = copy.deepcopy(source)
    environment = os.environ if environment is None else environment
    trusted_key = is_modelbest_base(source.get("api_base"))
    result.update(
        provider=PROVIDER,
        api_base=DEFAULT_API_BASE,
        model=_model(source.get("model"), VISION_MODELS,
                     environment.get("MODELBEST_VISION_MODEL_ID") or environment.get("MODELBEST_MODEL_ID"),
                     DEFAULT_MODEL),
        text_model=_model(source.get("text_model"), TEXT_MODELS,
                          environment.get("MODELBEST_TEXT_MODEL_ID"), DEFAULT_TEXT_MODEL),
        api_key=_scalar(source.get("api_key")) if trusted_key else "",
        transcribe=False,
        audio_transcription_available=AUDIO_TRANSCRIPTION_AVAILABLE,
    )
    result.pop("reasoning_effort", None)
    result["api_key_configured"] = bool(resolve_api_key(result, environment=environment))
    return result


def public_modelbest_config(config=None, *, environment=None):
    """Expose model routing and key availability, not the stored provider secret."""
    result = normalize_modelbest_config(config, environment=environment)
    result["api_key"] = ""
    return result


def merge_modelbest_config(incoming, previous=None, *, environment=None):
    """A blank public key field keeps an existing ModelBest key, never a legacy key."""
    incoming = incoming if isinstance(incoming, dict) else {}
    result = normalize_modelbest_config(incoming, environment=environment)
    if not result["api_key"] and incoming.get("api_key_configured") is True:
        old = normalize_modelbest_config(previous, environment=environment)
        result["api_key"] = old["api_key"]
    result["api_key_configured"] = bool(resolve_api_key(result, environment=environment))
    return result


class RequestAdmission:
    """Cancellation-safe, cross-loop admission for the one shared provider key.

    Official public defaults are 30 RPM. This is deliberately process-wide and
    conservative; account-specific limits may still produce HTTP 429.
    """

    def __init__(self, requests_per_minute=30, concurrency=2, *, clock=time.monotonic):
        self.requests_per_minute = requests_per_minute
        self.concurrency = concurrency
        self.clock = clock
        self.lock = threading.Lock()
        self.started = deque()
        self.inflight = 0

    async def acquire(self):
        while True:
            with self.lock:
                now = self.clock()
                while self.started and now - self.started[0] >= 60:
                    self.started.popleft()
                if self.inflight < self.concurrency and len(self.started) < self.requests_per_minute:
                    self.inflight += 1
                    self.started.append(now)
                    return
                delay = max(0.05, min(1.0, self.started[0] + 60 - now)) if len(self.started) >= self.requests_per_minute else 0.1
            await asyncio.sleep(delay)

    def release(self):
        with self.lock:
            if self.inflight < 1:
                raise RuntimeError("modelbest_admission_release_without_acquire")
            self.inflight -= 1


request_admission = RequestAdmission()
