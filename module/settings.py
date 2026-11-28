"""Pure shared-settings contract: validate before persistence, never expose secrets.

This module does not load dotenv, connect to a database, start accounts or make HTTP
requests. Existing unrecognized stored values remain private and are preserved.
"""

import copy
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import threading
from datetime import datetime
from urllib.parse import urlsplit

from module.modelbest import (
    DEFAULT_API_BASE, DEFAULT_MODEL, DEFAULT_TEXT_MODEL, PROVIDER,
    TEXT_MODELS, VISION_MODELS, merge_modelbest_config,
    normalize_modelbest_config, public_modelbest_config, resolve_api_key,
)

SECRET_PATHS = (
    "api_hash", "bot_token", "web_login_secret",
    "upload_drive.webdav_password", "proxy.password",
)
CLEARABLE_SECRETS = frozenset(SECRET_PATHS) - {"web_login_secret"}
RESTART_FIELDS = (
    "api_id", "api_hash", "bot_token", "proxy", "max_download_task",
    "max_concurrent_transmissions", "start_timeout", "web_host", "web_port",
    "debug_web", "log_level", "upload_drive", "chat", "allowed_user_ids",
)
MEDIA_TYPES = frozenset((
    "audio", "document", "photo", "sticker", "animation", "video",
    "voice", "video_note", "new_chat_photo",
))
RESOURCE_TYPES = frozenset((
    "video", "image", "audio", "document", "archive", "software", "unknown",
))
PATH_PREFIXES = frozenset(("chat_title", "media_datetime", "media_type"))
NAME_PREFIXES = frozenset(("message_id", "file_name", "caption"))
LOG_LEVELS = frozenset(("TRACE", "DEBUG", "INFO", "SUCCESS", "WARNING", "ERROR", "CRITICAL"))
TOP_DEFAULTS = {
    "api_id": "", "api_hash": "", "bot_token": "", "save_path": os.path.join(os.path.abspath("."), "downloads"),
    "media_types": [], "file_formats": {}, "proxy": {},
    "file_path_prefix": ["chat_title", "media_datetime"],
    "file_name_prefix": ["message_id", "file_name"], "file_name_prefix_split": " - ",
    "generate_video_covers": True, "hide_file_name": False,
    "max_download_task": 5, "web_host": "0.0.0.0", "web_port": 5000,
    "web_login_secret": "", "debug_web": False, "log_level": "INFO", "start_timeout": 60,
    "language": "EN", "date_format": "%Y_%m", "enable_download_txt": False,
    "after_upload_telegram_delete": True, "bot_startup_notification_mode": "off", "bot_status_chat_id": "",
    "bot_download_access_mode": "self", "allowed_user_ids": [],
    "filter_advertisement_list": [], "replace_advertisement_list": [],
    "group_add_advertisement": {}, "forward_limit": 33, "chat": [],
}
DRIVE_DEFAULTS = {
    "enable_upload_file": False, "before_upload_file_zip": False,
    "after_upload_file_delete": True,
    "rclone_path": os.path.join(os.path.abspath("."), "rclone", "rclone.exe" if os.name == "nt" else "rclone"),
    "remote_dir": "", "upload_adapter": "rclone", "webdav_url": "", "webdav_username": "", "webdav_password": "",
}
VIDEO_DEFAULTS = {
    "enable": False, "provider": PROVIDER, "api_base": DEFAULT_API_BASE,
    "model": DEFAULT_MODEL, "text_model": DEFAULT_TEXT_MODEL, "api_key": "",
    "resource_types": ["video", "image", "audio", "document", "archive", "software", "unknown"],
    "organize_folders": True, "max_frames": 6, "narrative_frames": 24,
    "timeout": 60, "min_confidence": 0.65, "max_audio_seconds": 180,
    "share_source_text": False, "use_subtitles": False,
}
LEGACY_TOP = frozenset((
    "restart_program", "drop_no_audio_video", "bot_allow_public_download",
    "chat_id", "last_read_message_id", "ids_to_retry", "download_filter",
))
TOP_FIELDS = frozenset(TOP_DEFAULTS) | LEGACY_TOP | {"max_concurrent_transmissions", "upload_drive", "video_classifier"}
VIDEO_FIELDS = frozenset(VIDEO_DEFAULTS) | {
    "max_file_size_mb", "max_video_size_mb", "api_key_configured", "transcribe",
    "audio_transcription_available", "reasoning_effort",
}
PROXY_FIELDS = frozenset(("scheme", "hostname", "port", "username", "password"))
CHAT_FIELDS = frozenset(("chat_id", "download_filter", "last_read_message_id", "upload_telegram_chat_id", "ids_to_retry"))
METADATA_FIELDS = frozenset(("_settings", "_clear_secrets", "revision"))
# A keyed revision does not publish an offline guessable digest of a short password.
_REVISION_KEY = secrets.token_bytes(32)


def _json_value(value):
    if isinstance(value, dict):
        return {str(key): _json_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_value(item) for item in value]
    return value


def settings_projection(config):
    """Exclude downloader-owned cursors/retries from optimistic page revisions."""
    result = {key: copy.deepcopy(value) for key, value in (config or {}).items() if key in TOP_FIELDS and key not in {"last_read_message_id", "ids_to_retry"}}
    if isinstance(result.get("chat"), list):
        result["chat"] = [{key: value for key, value in row.items() if key not in {"last_read_message_id", "ids_to_retry"}} if isinstance(row, dict) else row for row in result["chat"]]
    if isinstance(result.get("video_classifier"), dict):
        for key in ("api_key_configured", "audio_transcription_available", "reasoning_effort", "transcribe"):
            result["video_classifier"].pop(key, None)
    return result


def config_revision(config):
    body = json.dumps(_json_value(settings_projection(config)), ensure_ascii=True, sort_keys=True, separators=(",", ":"), default=str)
    return hmac.new(_REVISION_KEY, body.encode("utf-8"), hashlib.sha256).hexdigest()


def get_path(config, path, default=None):
    value = config
    for part in path.split("."):
        if not isinstance(value, dict) or part not in value:
            return default
        value = value[part]
    return value


def set_path(config, path, value):
    parts = path.split(".")
    cursor = config
    for part in parts[:-1]:
        if not isinstance(cursor.get(part), dict):
            cursor[part] = {}
        cursor = cursor[part]
    cursor[parts[-1]] = value


def _text(value):
    return str(value).strip() if value is not None else ""


def _mode(value):
    mode = _text(value).lower()
    return {"none": "off", "disabled": "off", "disable": "off", "owner": "admin", "chat": "status_chat", "status": "status_chat"}.get(mode, mode)


def _defaults(config, *, environment=None):
    env = os.environ if environment is None else environment
    result = copy.deepcopy(TOP_DEFAULTS)
    result.update(copy.deepcopy(config or {}))
    result["max_concurrent_transmissions"] = result.get("max_concurrent_transmissions", result["max_download_task"] * 5 if type(result["max_download_task"]) is int else 25)
    drive = copy.deepcopy(DRIVE_DEFAULTS)
    if isinstance(result.get("upload_drive"), dict):
        drive.update(result["upload_drive"])
    result["upload_drive"] = drive
    video = copy.deepcopy(VIDEO_DEFAULTS)
    old_video = result.get("video_classifier")
    if isinstance(old_video, dict):
        video.update(normalize_modelbest_config(old_video, environment=env))
    else:
        video.update(normalize_modelbest_config({}, environment=env))
    if "max_file_size_mb" not in video:
        video["max_file_size_mb"] = video.get("max_video_size_mb", 2048)
    result["video_classifier"] = video
    # The three-state enum is authoritative; legacy booleans remain synchronized.
    stored = config or {}
    mode = stored.get("bot_download_access_mode")
    if mode not in ("self", "allowed", "public"):
        mode = "public" if stored.get("bot_allow_public_download") is True else "allowed" if stored.get("allowed_user_ids") else "self"
    result["bot_download_access_mode"] = mode
    result["bot_allow_public_download"] = mode == "public"
    return result


def environment_overrides(config, *, environment=None):
    env = os.environ if environment is None else environment
    result = {}
    for path, name in (("save_path", "SAVE_PATH"), ("web_host", "WEB_HOST"), ("web_port", "WEB_PORT")):
        if name in env:
            value = env[name]
            if path == "web_port":
                try:
                    value = int(value)
                except (TypeError, ValueError):
                    value = None
            result[path] = {"source": name, "value": value}
    for path, name in (("bot_token", "BOT_TOKEN"), ("bot_status_chat_id", "BOT_STATUS_CHAT_ID")):
        if _text(env.get(name)):
            result[path] = {"source": name}
            if path != "bot_token":
                result[path]["value"] = _text(env[name])
    if _text(env.get("BOT_STARTUP_NOTIFICATION_MODE")):
        result["bot_startup_notification_mode"] = {"source": "BOT_STARTUP_NOTIFICATION_MODE", "value": _mode(env["BOT_STARTUP_NOTIFICATION_MODE"])}
    return result


def environment_fallbacks(config, *, environment=None):
    """Informational defaults, never readonly overrides: explicit config wins."""
    env = os.environ if environment is None else environment
    result = {}
    for path, name in (("api_id", "API_ID"), ("api_hash", "API_HASH")):
        if not _text(config.get(path)) and _text(env.get(name)):
            result[path] = {"source": name}
            if path == "api_id":
                result[path]["value"] = _text(env[name])
    video = config.get("video_classifier") if isinstance(config.get("video_classifier"), dict) else {}
    normalized = normalize_modelbest_config(video, environment=env)
    if not normalized["api_key"] and _text(env.get("MODELBEST_API_KEY")):
        result["video_classifier.api_key"] = {"source": "MODELBEST_API_KEY"}
    if video.get("model") not in VISION_MODELS:
        name = "MODELBEST_VISION_MODEL_ID" if _text(env.get("MODELBEST_VISION_MODEL_ID")) else "MODELBEST_MODEL_ID"
        if _text(env.get(name)) in VISION_MODELS:
            result["video_classifier.model"] = {"source": name, "value": normalized["model"]}
    if video.get("text_model") not in TEXT_MODELS and _text(env.get("MODELBEST_TEXT_MODEL_ID")) in TEXT_MODELS:
        result["video_classifier.text_model"] = {"source": "MODELBEST_TEXT_MODEL_ID", "value": normalized["text_model"]}
    return result


def canonical_config(config=None, *, environment=None):
    """Private normalized copy for comparisons; never return this through HTTP."""
    return _defaults(config if isinstance(config, dict) else {}, environment=environment)


def public_config(config=None, *, environment=None):
    raw = config if isinstance(config, dict) else {}
    env = os.environ if environment is None else environment
    populated = _defaults(raw, environment=env)
    result = {key: copy.deepcopy(populated[key]) for key in TOP_DEFAULTS}
    result["max_concurrent_transmissions"] = populated["max_concurrent_transmissions"]
    result["bot_allow_public_download"] = populated["bot_allow_public_download"]
    result["upload_drive"] = {key: copy.deepcopy(populated["upload_drive"][key]) for key in DRIVE_DEFAULTS}
    if isinstance(result.get("file_formats"), dict):
        result["file_formats"] = {key: copy.deepcopy(value) for key, value in result["file_formats"].items() if key in MEDIA_TYPES}
    result["proxy"] = {key: copy.deepcopy(value) for key, value in (populated.get("proxy") or {}).items() if key in PROXY_FIELDS} if isinstance(populated.get("proxy"), dict) else {}
    if isinstance(result.get("chat"), list):
        result["chat"] = [{key: copy.deepcopy(value) for key, value in row.items() if key in CHAT_FIELDS and key != "ids_to_retry"} for row in result["chat"] if isinstance(row, dict)]
    view = public_modelbest_config(populated["video_classifier"], environment=env)
    result["video_classifier"] = {key: copy.deepcopy(value) for key, value in view.items() if key in VIDEO_FIELDS and key != "reasoning_effort"}
    overrides = environment_overrides(raw, environment=env)
    configured = {}
    for path in SECRET_PATHS:
        value = get_path(raw, path)
        if path == "api_hash":
            value = value or env.get("API_HASH")
        elif path == "bot_token":
            value = _text(env.get("BOT_TOKEN")) or value
        configured[path] = bool(_text(value))
        # Do not turn a disabled empty proxy into a password-only proxy object.
        if "." not in path or isinstance(get_path(result, path.rsplit(".", 1)[0]), dict) and get_path(result, path.rsplit(".", 1)[0]):
            set_path(result, path, "")
    result["_settings"] = {
        "revision": config_revision(raw), "secrets": configured,
        "overrides": overrides, "fallbacks": environment_fallbacks(raw, environment=env),
        "unknown_fields": sorted(str(key) for key in raw if key not in TOP_FIELDS and key not in METADATA_FIELDS),
        "restart_fields": list(RESTART_FIELDS),
    }
    return result


def _error(errors, path, message):
    errors.append({"path": path, "message": message})


def _integer(errors, path, value, low=1, high=None):
    if type(value) is not int or value < low or high is not None and value > high:
        _error(errors, path, f"必须为整数，范围 {low}..{high if high is not None else '正整数'}")


def _number(errors, path, value, low=0, high=None, positive=False):
    try:
        valid = type(value) in (int, float) and math.isfinite(value) and value >= low and not (positive and value <= low) and (high is None or value <= high)
    except (TypeError, ValueError, OverflowError):
        valid = False
    if not valid:
        _error(errors, path, "必须为范围内的有限数值")


def _string(errors, path, value, *, nonempty=False):
    if not isinstance(value, str) or nonempty and not value.strip():
        _error(errors, path, "必须为非空字符串" if nonempty else "必须为字符串")


def _string_list(errors, path, value, allowed=None):
    if not isinstance(value, list) or any(not isinstance(item, str) or not item.strip() for item in value):
        _error(errors, path, "必须为非空字符串组成的数组；空数组可用")
    elif allowed is not None and any(item not in allowed for item in value):
        _error(errors, path, "数组包含未支持的选项")


def _identifier(value):
    return type(value) is int and value != 0 or isinstance(value, str) and bool(value.strip()) and not re.search(r"\s", value)


def _build_validation_filter():
    """Build once at import/startup, preserving PLY's runtime globals."""
    from ply import lex, yacc
    from module.filter import BaseFilter

    class ValidationFilter(BaseFilter):
        def __init__(self):
            self.names = {
                "message_date": datetime(2023, 10, 31), "message_id": 1,
                "message_caption": "validation", "media_file_size": 1024,
                "media_width": 10, "media_height": 10, "media_file_name": "validation.mp4",
                "media_duration": 10, "media_type": "video", "file_extension": "mp4",
                "sender_id": 1, "sender_name": "validation", "reply_to_message_id": 1,
                "message_thread_id": 1, "id": 1, "caption": "validation", "file_size": 1024,
                "file_name": "validation.mp4", "topic_id": 1,
            }
            self.debug = False
            self.lexer = lex.lex(module=self, debug=False)
            self.yacc = yacc.yacc(module=self, debug=False, write_tables=False)

        def t_error(self, token):
            raise ValueError("invalid_filter_character")

    absent = object()
    globals_before = [(module, name, getattr(module, name, absent)) for module, names in ((lex, ("lexer", "token", "input")), (yacc, ("parse",))) for name in names]
    try:
        return ValidationFilter()
    finally:
        for module, name, value in globals_before:
            if value is absent:
                if hasattr(module, name):
                    delattr(module, name)
            else:
                setattr(module, name, value)


_FILTER_ENGINE = _build_validation_filter()
_FILTER_LOCK = threading.Lock()


def validate_filter(expression):
    """Parse the actual DSL on an isolated lexer, never on an account's lexer."""
    if expression in (None, ""):
        return None
    if not isinstance(expression, str) or len(expression) > 16384:
        return "过滤表达式必须是最多 16384 字符的字符串"
    from utils.format import replace_date_time
    try:
        with _FILTER_LOCK:
            result = _FILTER_ENGINE.yacc.parse(replace_date_time(expression), lexer=_FILTER_ENGINE.lexer.clone(), debug=False)
        if type(result) is not bool:
            return "过滤表达式必须返回布尔值"
    except Exception:
        return "过滤表达式的语法、变量、类型或正则无效"
    return None


def validate_config(config, *, environment=None):
    errors = []
    for key in ("api_hash", "bot_token", "web_login_secret", "save_path", "web_host", "file_name_prefix_split", "date_format"):
        _string(errors, key, config.get(key), nonempty=key in ("save_path", "web_host"))
    if isinstance(config.get("date_format"), str):
        try:
            datetime(2023, 10, 31).strftime(config["date_format"])
        except (TypeError, ValueError, OverflowError):
            _error(errors, "date_format", "日期目录格式无效")
    api_id = config.get("api_id")
    if not (api_id == "" or type(api_id) is int and api_id > 0 or isinstance(api_id, str) and api_id.isdigit() and int(api_id) > 0):
        _error(errors, "api_id", "必须为正整数或数字字符串；未配置可留空")
    for key in ("generate_video_covers", "hide_file_name", "debug_web", "enable_download_txt", "after_upload_telegram_delete", "restart_program", "drop_no_audio_video", "bot_allow_public_download"):
        if key in config and type(config[key]) is not bool:
            _error(errors, key, "必须为布尔值")
    for key in ("max_download_task", "max_concurrent_transmissions", "start_timeout", "forward_limit"):
        _integer(errors, key, config.get(key))
    _integer(errors, "web_port", config.get("web_port"), 1, 65535)
    for key, allowed in (("media_types", MEDIA_TYPES), ("file_path_prefix", PATH_PREFIXES), ("file_name_prefix", NAME_PREFIXES), ("filter_advertisement_list", None), ("replace_advertisement_list", None)):
        _string_list(errors, key, config.get(key), allowed)
    for key, allowed in (("language", {"EN", "ZH", "RU", "UA"}), ("log_level", LOG_LEVELS), ("bot_download_access_mode", {"self", "allowed", "public"}), ("bot_startup_notification_mode", {"off", "admin", "status_chat"})):
        if not isinstance(config.get(key), str) or config[key] not in allowed:
            _error(errors, key, "枚举选项无效")
    if not (config.get("bot_status_chat_id") == "" or _identifier(config.get("bot_status_chat_id"))):
        _error(errors, "bot_status_chat_id", "必须为 chat ID/用户名或空字符串")
    users = config.get("allowed_user_ids")
    if not isinstance(users, list) or any(not _identifier(item) for item in users):
        _error(errors, "allowed_user_ids", "必须为用户 ID/用户名数组")
    adverts = config.get("group_add_advertisement")
    if not isinstance(adverts, dict):
        _error(errors, "group_add_advertisement", "必须为目标 chat ID 到文案的对象")
    else:
        for key, value in adverts.items():
            if not _identifier(key) or value is not None and not isinstance(value, str):
                _error(errors, "group_add_advertisement", "目标必须为 chat ID，文案必须为字符串或 null")
    formats = config.get("file_formats")
    if not isinstance(formats, dict):
        _error(errors, "file_formats", "必须为媒体类型到格式数组的对象")
    else:
        for key, value in formats.items():
            if key in MEDIA_TYPES:
                _string_list(errors, f"file_formats.{key}", value)
        selected_media = config.get("media_types") if isinstance(config.get("media_types"), list) else []
        for kind in ("audio", "document", "video"):
            if kind in selected_media and not formats.get(kind):
                _error(errors, f"file_formats.{kind}", "启用此媒体时必须有非空格式数组，例如 ['all']")
    proxy = config.get("proxy")
    if not isinstance(proxy, dict):
        _error(errors, "proxy", "必须为代理对象；{} 表示关闭")
    elif proxy:
        if proxy.get("scheme") not in ("socks4", "socks5", "http"):
            _error(errors, "proxy.scheme", "必须为 socks4/socks5/http")
        _string(errors, "proxy.hostname", proxy.get("hostname"), nonempty=True)
        _integer(errors, "proxy.port", proxy.get("port"), 1, 65535)
        for key in ("username", "password"):
            if proxy.get(key) is not None:
                _string(errors, f"proxy.{key}", proxy[key])
    drive = config.get("upload_drive")
    if not isinstance(drive, dict):
        _error(errors, "upload_drive", "必须为云盘对象")
    else:
        for key in ("enable_upload_file", "before_upload_file_zip", "after_upload_file_delete"):
            if type(drive.get(key)) is not bool:
                _error(errors, f"upload_drive.{key}", "必须为布尔值")
        for key in ("rclone_path", "remote_dir", "webdav_url", "webdav_username", "webdav_password"):
            _string(errors, f"upload_drive.{key}", drive.get(key))
        if drive.get("upload_adapter") not in ("rclone", "aligo", "webdav"):
            _error(errors, "upload_drive.upload_adapter", "适配器无效")
        url = drive.get("webdav_url")
        if isinstance(url, str) and url:
            try:
                parsed = urlsplit(url)
                valid = parsed.scheme in ("http", "https") and bool(parsed.hostname) and not parsed.username and not parsed.password and not parsed.fragment and not parsed.query
                if parsed.port is not None and not 1 <= parsed.port <= 65535:
                    valid = False
            except ValueError:
                valid = False
            if not valid:
                _error(errors, "upload_drive.webdav_url", "必须为无内嵌凭据/查询参数的 HTTP(S) WebDAV 地址")
        if drive.get("enable_upload_file") is True:
            if drive.get("upload_adapter") == "webdav" and not url:
                _error(errors, "upload_drive.webdav_url", "启用 WebDAV 上传时必须配置地址")
            if drive.get("upload_adapter") == "rclone" and not drive.get("rclone_path"):
                _error(errors, "upload_drive.rclone_path", "启用 rclone 上传时必须配置可执行路径")
    chats = config.get("chat")
    seen = set()
    if not isinstance(chats, list):
        _error(errors, "chat", "必须为聊天规则数组")
    else:
        for index, row in enumerate(chats):
            path = f"chat.{index}"
            if not isinstance(row, dict):
                _error(errors, path, "必须为聊天规则对象")
                continue
            cid = row.get("chat_id")
            if not _identifier(cid):
                _error(errors, path + ".chat_id", "必须为有效 chat ID/用户名")
            elif str(cid) in seen:
                _error(errors, path + ".chat_id", "chat ID 重复")
            seen.add(str(cid))
            _integer(errors, path + ".last_read_message_id", row.get("last_read_message_id", 0), 0)
            if row.get("upload_telegram_chat_id") is not None and not _identifier(row["upload_telegram_chat_id"]):
                _error(errors, path + ".upload_telegram_chat_id", "目标 ID 无效")
            problem = validate_filter(row.get("download_filter", ""))
            if problem:
                _error(errors, path + ".download_filter", problem)
    video = config.get("video_classifier")
    if not isinstance(video, dict):
        _error(errors, "video_classifier", "必须为资源分析对象")
    else:
        for key in ("enable", "organize_folders", "share_source_text", "use_subtitles"):
            if type(video.get(key)) is not bool:
                _error(errors, "video_classifier." + key, "必须为布尔值")
        _string(errors, "video_classifier.api_key", video.get("api_key"))
        for key, allowed in (("model", VISION_MODELS), ("text_model", TEXT_MODELS)):
            if video.get(key) not in allowed:
                _error(errors, "video_classifier." + key, "请选择受支持的 ModelBest 型号")
        _string_list(errors, "video_classifier.resource_types", video.get("resource_types"), RESOURCE_TYPES)
        _integer(errors, "video_classifier.max_frames", video.get("max_frames"), 1, 16)
        _integer(errors, "video_classifier.narrative_frames", video.get("narrative_frames"), 6, 24)
        _integer(errors, "video_classifier.timeout", video.get("timeout"), 5, 300)
        _integer(errors, "video_classifier.max_audio_seconds", video.get("max_audio_seconds"), 10, 600)
        _number(errors, "video_classifier.max_file_size_mb", video.get("max_file_size_mb"), positive=True)
        _number(errors, "video_classifier.min_confidence", video.get("min_confidence"), 0, 1)
    env = os.environ if environment is None else environment
    for path, override in environment_overrides(config, environment=env).items():
        if path == "web_port":
            _integer(errors, path, override.get("value"), 1, 65535)
        elif path in ("save_path", "web_host"):
            _string(errors, path, override.get("value"), nonempty=True)
        elif path == "bot_startup_notification_mode" and override.get("value") not in ("off", "admin", "status_chat"):
            _error(errors, path, "环境通知模式无效")
    return errors


def changed_fields(before, after):
    changes = []
    def walk(left, right, path=""):
        if isinstance(left, dict) and isinstance(right, dict):
            for key in sorted(set(left) | set(right), key=str):
                if key in METADATA_FIELDS or key in {"last_read_message_id", "ids_to_retry"}:
                    continue
                walk(left.get(key), right.get(key), f"{path}.{key}" if path else str(key))
        elif left != right:
            changes.append(path)
    walk(before, after)
    return changes


def prepare_config(incoming, previous=None, *, environment=None):
    """Return candidate/errors without changing inputs or any persistent state."""
    errors = []
    if not isinstance(incoming, dict):
        return None, [{"path": "config", "message": "必须为配置对象"}]
    previous = previous if isinstance(previous, dict) else {}
    env = os.environ if environment is None else environment
    supplied_revision = incoming.get("revision")
    meta = incoming.get("_settings")
    if isinstance(meta, dict) and "revision" in meta:
        supplied_revision = meta["revision"]
    if supplied_revision is not None and (not isinstance(supplied_revision, str) or re.fullmatch(r"[0-9a-f]{64}", supplied_revision) is None or not hmac.compare_digest(supplied_revision, config_revision(previous))):
        return None, [{"path": "_settings.revision", "message": "配置已被其他页面更新，请重新加载后保存"}]
    candidate = copy.deepcopy(previous)
    for key in METADATA_FIELDS:
        candidate.pop(key, None)
    cleared = incoming.get("_clear_secrets", [])
    if not isinstance(cleared, list) or any(not isinstance(path, str) or path not in SECRET_PATHS for path in cleared):
        _error(errors, "_clear_secrets", "只允许秘密字段白名单数组")
        cleared = []
    if "web_login_secret" in cleared and _text(previous.get("web_login_secret")):
        _error(errors, "web_login_secret", "已有管理密码须保留，设置保存不取消登录保护")
    cleared = set(cleared) & CLEARABLE_SECRETS
    for key, value in incoming.items():
        if key in METADATA_FIELDS:
            continue
        if key not in TOP_FIELDS:
            if key not in previous or value != previous[key]:
                _error(errors, key, "未知或未接入的设置字段")
            continue
        if key in SECRET_PATHS and value in (None, ""):
            continue
        if key == "bot_download_access_mode" and (not isinstance(value, str) or value not in ("self", "allowed", "public")):
            _error(errors, key, "枚举选项无效")
            continue
        if key in ("upload_drive", "proxy"):
            if key == "proxy" and isinstance(value, dict) and "enabled" in value:
                if type(value["enabled"]) is not bool:
                    _error(errors, "proxy.enabled", "派生开关必须为布尔值")
                    continue
                value = {} if value["enabled"] is False else {name: item for name, item in value.items() if name != "enabled"}
            if value is None and key == "proxy" or key == "proxy" and value == {}:
                candidate[key] = {}
                continue
            if not isinstance(value, dict):
                _error(errors, key, "必须为对象")
                continue
            permitted = DRIVE_DEFAULTS if key == "upload_drive" else PROXY_FIELDS
            segment = copy.deepcopy(candidate.get(key)) if isinstance(candidate.get(key), dict) else {}
            for name, item in value.items():
                if name not in permitted:
                    if name not in segment or item != segment[name]:
                        _error(errors, key + "." + name, "未知的嵌套字段")
                elif key + "." + name in SECRET_PATHS and item in (None, ""):
                    pass
                else:
                    segment[name] = copy.deepcopy(item)
            candidate[key] = segment
        elif key == "file_formats":
            if not isinstance(value, dict):
                _error(errors, key, "必须为媒体类型到格式数组的对象")
            else:
                segment = copy.deepcopy(candidate.get(key)) if isinstance(candidate.get(key), dict) else {}
                # Preserve unrecognized legacy types not shown by the public UI.
                if value == {}:
                    segment = {name: item for name, item in segment.items() if name not in MEDIA_TYPES}
                else:
                    segment.update(copy.deepcopy(value))
                candidate[key] = segment
        elif key == "video_classifier":
            if not isinstance(value, dict):
                _error(errors, key, "必须为对象；关闭分析请设置 enable=false")
                continue
            old_segment = candidate.get(key) if isinstance(candidate.get(key), dict) else {}
            for name in value:
                if name not in VIDEO_FIELDS and (name not in old_segment or value[name] != old_segment[name]):
                    _error(errors, key + "." + name, "未知的分析字段")
            if value.get("api_key") is not None and not isinstance(value.get("api_key", ""), str):
                _error(errors, key + ".api_key", "必须为字符串")
            for name, allowed in (("model", VISION_MODELS), ("text_model", TEXT_MODELS)):
                if name in value and value[name] not in allowed:
                    _error(errors, key + "." + name, "请选择受支持的 ModelBest 型号")
            old = normalize_modelbest_config(candidate.get(key), environment=env)
            segment = copy.deepcopy(old)
            for name, item in value.items():
                if name in VIDEO_FIELDS and name not in ("api_key_configured", "audio_transcription_available") and not (name == "api_key" and item in (None, "")):
                    segment[name] = copy.deepcopy(item)
            # Reuse the dedicated trust/routing merge; never inherit a retired key.
            candidate[key] = merge_modelbest_config(segment, old, environment=env)
        elif key == "chat":
            if not isinstance(value, list):
                _error(errors, "chat", "必须为聊天规则数组")
                continue
            old_chats = {str(row.get("chat_id")): row for row in previous.get("chat", []) if isinstance(row, dict)} if isinstance(previous.get("chat"), list) else {}
            rows = []
            for index, row in enumerate(value):
                if not isinstance(row, dict):
                    rows.append(copy.deepcopy(row))
                    continue
                old = old_chats.get(str(row.get("chat_id")))
                for name in row:
                    if name not in CHAT_FIELDS and (not old or name not in old or row[name] != old[name]):
                        _error(errors, f"chat.{index}.{name}", "未知的聊天规则字段")
                if "last_read_message_id" in row:
                    _integer(errors, f"chat.{index}.last_read_message_id", row["last_read_message_id"], 0)
                merged = copy.deepcopy(row)
                if old:
                    merged = copy.deepcopy(old)
                    merged.update(copy.deepcopy(row))
                    # Progress/retry is owned by the downloader, not by a stale settings form.
                    for name in ("last_read_message_id", "ids_to_retry"):
                        if name in old:
                            merged[name] = copy.deepcopy(old[name])
                        else:
                            merged.pop(name, None)
                elif "ids_to_retry" in merged:
                    _error(errors, f"chat.{index}.ids_to_retry", "重试状态不是设置字段")
                merged.setdefault("last_read_message_id", 0)
                rows.append(merged)
            candidate[key] = rows
        else:
            candidate[key] = copy.deepcopy(value)
    for path in cleared:
        # Clearing a password on an already disabled proxy must not enable it.
        if path == "proxy.password" and not candidate.get("proxy"):
            continue
        set_path(candidate, path, "")
    if errors:
        return None, errors
    # Normalize enum casing without turning wrong JSON types into valid values.
    for key in ("language", "log_level"):
        if isinstance(candidate.get(key), str):
            candidate[key] = candidate[key].strip().upper()
    if isinstance(candidate.get("bot_startup_notification_mode"), str):
        candidate["bot_startup_notification_mode"] = _mode(candidate["bot_startup_notification_mode"])
    if isinstance(candidate.get("proxy"), dict) and isinstance(candidate["proxy"].get("scheme"), str):
        candidate["proxy"]["scheme"] = candidate["proxy"]["scheme"].strip().lower()
    if "bot_download_access_mode" not in incoming and "bot_allow_public_download" in incoming:
        if type(incoming["bot_allow_public_download"]) is not bool:
            _error(errors, "bot_allow_public_download", "必须为布尔值")
        else:
            candidate["bot_download_access_mode"] = "public" if incoming["bot_allow_public_download"] else "allowed" if candidate.get("allowed_user_ids") else "self"
    candidate = _defaults(candidate, environment=env)
    if isinstance(incoming.get("video_classifier"), dict) and "max_video_size_mb" in incoming["video_classifier"] and "max_file_size_mb" not in incoming["video_classifier"]:
        candidate["video_classifier"]["max_file_size_mb"] = incoming["video_classifier"]["max_video_size_mb"]
    errors.extend(validate_config(candidate, environment=env))
    return (None, errors) if errors else (candidate, [])
