"""Small, transport-free WebDAV outcomes used to stop unsafe body replay."""

import math
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Optional


_SUCCESS_HTTP = (200, 201, 204)
_TRANSIENT_PUT_HTTP = (408, 423, 429)
_STAGE_LABELS = {
    "config": "配置",
    "final_probe": "目标探测",
    "staging_put": "暂存上传",
    "staging_head": "暂存校验",
    "move": "MOVE 发布",
    "final_put": "最终上传",
    "final_head": "最终校验",
    "upload": "上传",
}
_REASON_LABELS = {
    "upload_failed": "上传失败",
    "invalid_config": "配置或路径无效",
    "bad_request": "请求参数错误",
    "authentication_failed": "认证失败",
    "permission_denied": "访问权限不足",
    "not_found": "目标路径不存在",
    "method_not_allowed": "请求方法不支持",
    "conflict": "目标冲突",
    "length_required": "要求明确的请求长度",
    "precondition_failed": "目标已存在或前置条件未满足",
    "payload_too_large": "上传大小超过服务限制",
    "uri_too_long": "请求路径超过服务限制",
    "unsupported_media_type": "内容类型不支持",
    "unprocessable": "服务端未接受该请求",
    "locked": "目标仍被锁定",
    "rate_limited": "服务端限流",
    "method_unsupported": "服务端未实现该方法",
    "http_error": "服务端返回错误状态",
    "timeout": "操作超时，提交结果待确认",
    "connection_error": "连接中断，提交结果待确认",
    "unknown_result": "操作结果待确认",
    "size_unknown": "远端文件长度尚未确认",
    "size_mismatch": "远端文件长度不一致",
    "target_exists": "最终目标已存在，保留原对象",
}


class WebDAVUploadFailure(Exception):
    """Upload failure with an explicit task-level body-replay decision.

    ``nonretryable`` means the downloader must not automatically requeue the
    whole upload. A MOVE timeout/lock also uses True: its commit outcome is
    uncertain, even though a later, explicit stage-only operation may succeed.
    Error text is assembled only from fixed labels and an HTTP integer; URLs,
    file paths, credentials and server response bodies are never interpolated.
    """

    def __init__(
        self,
        stage: str,
        http_status: Optional[int] = None,
        nonretryable: bool = True,
        reason: str = "upload_failed",
    ):
        self.stage = stage if stage in _STAGE_LABELS else "upload"
        self.http_status = (
            http_status
            if isinstance(http_status, int) and 100 <= http_status <= 599
            else None
        )
        self.nonretryable = bool(nonretryable)
        self.reason = reason if reason in _REASON_LABELS else "upload_failed"
        status = f"（HTTP {self.http_status}）" if self.http_status is not None else ""
        super().__init__(
            f"WebDAV {_STAGE_LABELS[self.stage]}失败{status}："
            f"{_REASON_LABELS[self.reason]}；本地完整文件已保留"
        )

    def as_dict(self) -> dict:
        """Persist only JSON-safe failure metadata, never transport/body text."""
        return {
            "stage": self.stage,
            "http_status": self.http_status,
            "nonretryable": self.nonretryable,
            "reason": self.reason,
        }


def is_permanent_put_status(status: int) -> bool:
    """Only explicitly transient 4xx responses may replay a staging PUT."""
    return (400 <= status < 500 and status not in _TRANSIENT_PUT_HTTP) or status == 501


def http_failure_reason(status: Optional[int]) -> str:
    return {
        400: "bad_request", 401: "authentication_failed", 403: "permission_denied",
        404: "not_found", 405: "method_not_allowed", 409: "conflict",
        411: "length_required", 412: "precondition_failed", 413: "payload_too_large",
        414: "uri_too_long", 415: "unsupported_media_type", 422: "unprocessable",
        423: "locked", 429: "rate_limited", 501: "method_unsupported",
    }.get(status, "http_error")


def retry_after_delay(value, backoff: float, maximum: float = 300.0) -> float:
    """Respect seconds or HTTP-date Retry-After, capped at five minutes."""
    delay = max(0.0, float(backoff))
    if value is not None:
        try:
            requested = float(value)
        except (TypeError, ValueError):
            try:
                when = parsedate_to_datetime(str(value))
                if when.tzinfo is None:
                    when = when.replace(tzinfo=timezone.utc)
                requested = (when - datetime.now(timezone.utc)).total_seconds()
            except (TypeError, ValueError, OverflowError):
                requested = 0.0
        if math.isfinite(requested):
            delay = max(delay, requested)
    return min(maximum, delay)


@dataclass(frozen=True)
class WebDAVHeadProbe:
    """HEAD's HTTP evidence, keeping missing distinct from unknown/failed."""

    http_status: Optional[int] = None
    size: Optional[int] = None
    reason: str = "unknown_result"

    @property
    def missing(self) -> bool:
        return self.http_status == 404

    @property
    def found(self) -> bool:
        return self.http_status in (200, 204)


@dataclass(frozen=True)
class WebDAVMoveResult:
    """Only explicit HTTP 405/501 establish unsupported MOVE."""

    http_status: Optional[int] = None
    reason: str = "unknown_result"

    @property
    def ok(self) -> bool:
        return self.http_status in _SUCCESS_HTTP

    @property
    def unsupported(self) -> bool:
        return self.http_status in (405, 501)


def as_head_probe(value) -> WebDAVHeadProbe:
    """Keep legacy size-only helper substitutes conservative, never missing."""
    if isinstance(value, WebDAVHeadProbe):
        return value
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return WebDAVHeadProbe(200, value, "")
    return WebDAVHeadProbe()


def as_move_result(value) -> WebDAVMoveResult:
    """A legacy True is acknowledged; legacy False never means unsupported."""
    if isinstance(value, WebDAVMoveResult):
        return value
    return WebDAVMoveResult(200, "") if value is True else WebDAVMoveResult()


__all__ = [
    "WebDAVUploadFailure", "WebDAVHeadProbe", "WebDAVMoveResult",
    "as_head_probe", "as_move_result", "http_failure_reason",
    "is_permanent_put_status", "retry_after_delay",
]
