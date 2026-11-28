"""Pure fake WebDAV protocol regressions: no live HTTP, DB, files or accounts."""

import asyncio
import json
import os
import socket
import sys
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from types import ModuleType, SimpleNamespace
from unittest import mock

# Set these before collection imports, including any future integration imports.
os.environ.update({
    "DATABASE_URL": "", "MODELBEST_API_KEY": "", "BOT_TOKEN": "",
    "PYTHON_DOTENV_DISABLED": "1",
})

import aiohttp
import inspect
import unittest


def cases(names, values):
    """Expand protocol tables into standard-library unittest methods below."""
    def decorate(check):
        check._case_table = (tuple(part.strip() for part in names.split(",")), values)
        return check
    return decorate


raises = unittest.TestCase().assertRaises

from module.cloud_drive import CloudDrive, CloudDriveConfig
from module.webdav_errors import (
    WebDAVHeadProbe, WebDAVMoveResult, WebDAVUploadFailure,
    is_permanent_put_status, retry_after_delay,
)


class FakeResponse:
    def __init__(self, transport, method, url, status=204, headers=None, data=None, error=None):
        self.transport = transport
        self.method = method
        self.url = url
        self.status = status
        self.headers = headers or {}
        self.data = data
        self.error = error

    async def __aenter__(self):
        if self.method == "PUT":
            content = b"".join([chunk async for chunk in self.data])
            self.transport.sent_bodies.append((self.url, content))
            if self.error:
                self.transport.files[self.url] = content[:2]
                raise self.error
            if self.status in (200, 201, 204):
                self.transport.files[self.url] = content
        elif self.error:
            raise self.error
        elif self.method == "MOVE" and self.status in (200, 201, 204):
            destination = self.headers["Destination"]
            self.transport.files[destination] = self.transport.files.pop(self.url)
        elif self.method == "DELETE":
            self.transport.files.pop(self.url, None)
        return self

    async def __aexit__(self, *args):
        return False

    async def text(self):
        self.transport.body_text_reads += 1
        return "fixture-secret-response /private/path?token=fixture-token"


class FakeSession:
    def __init__(self, transport):
        self.transport = transport

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    def delete(self, url):
        self.transport.calls.append(("DELETE", url, {}))
        return FakeResponse(self.transport, "DELETE", url)

    def head(self, url, **kwargs):
        self.transport.calls.append(("HEAD", url, {}))
        overrides = self.transport.head_overrides.get(url, [])
        if overrides:
            outcome = overrides.pop(0) if len(overrides) > 1 else overrides[0]
            if isinstance(outcome, Exception):
                return FakeResponse(self.transport, "HEAD", url, error=outcome)
            status, headers = outcome
        elif url in self.transport.files:
            status, headers = 200, {"Content-Length": str(len(self.transport.files[url]))}
        else:
            status, headers = 404, {}
        return FakeResponse(self.transport, "HEAD", url, status, headers)

    def request(self, method, url, headers=None):
        self.transport.calls.append((method, url, headers or {}))
        if method == "MKCOL":
            return FakeResponse(self.transport, method, url, 405)
        assert method == "MOVE"
        outcome = self.transport.move_outcome
        if isinstance(outcome, Exception):
            return FakeResponse(self.transport, method, url, error=outcome)
        return FakeResponse(self.transport, method, url, outcome, headers)

    def put(self, url, data, headers):
        self.transport.calls.append(("PUT", url, dict(headers)))
        if url.endswith(".uploading"):
            outcomes = self.transport.staging_outcomes
            outcome = outcomes.pop(0) if len(outcomes) > 1 else outcomes[0]
        else:
            outcome = self.transport.final_outcome
            if self.transport.race_final:
                self.transport.files[url] = b"concurrent-winner"
            if headers.get("If-None-Match") == "*" and url in self.transport.files:
                outcome = 412
        if isinstance(outcome, Exception):
            return FakeResponse(self.transport, "PUT", url, data=data, error=outcome)
        return FakeResponse(self.transport, "PUT", url, outcome, self.transport.retry_headers, data)


class FakeTransport:
    def __init__(self):
        self.files = {}
        self.calls = []
        self.sent_bodies = []
        self.body_text_reads = 0
        self.staging_outcomes = [201]
        self.final_outcome = 201
        self.move_outcome = 201
        self.head_overrides = {}
        self.retry_headers = {}
        self.race_final = False
        self.stream_opens = 0
        self.config = CloudDriveConfig(
            enable_upload_file=True, upload_adapter="webdav", remote_dir="vault",
            webdav_url="https://dav.fixture.invalid/dav",
        )
        self.name = "downloads/channel/test.bin"
        self.final = "https://dav.fixture.invalid/dav/vault/channel/test.bin"
        self.staging = self.final + ".uploading"

    def session(self, *args, **kwargs):
        return FakeSession(self)

    def stream(self):
        async def chunks():
            self.stream_opens += 1
            yield b"te"
            yield b"st"
        return chunks()

    def count(self, method, url=None):
        return sum(item[0] == method and (url is None or item[1] == url) for item in self.calls)

    def upload(self, **kwargs):
        return asyncio.run(CloudDrive.webdav_upload_stream(
            self.config, "downloads", self.name, self.stream, 4, **kwargs
        ))


class WebDAVPermanentFailureTest(unittest.TestCase):
    def setUp(self):
        self.live_io_attempts = []

        def tripwire(*args, **kwargs):
            self.live_io_attempts.append(True)
            raise AssertionError("unexpected live I/O in pure fake WebDAV test")

        for target in (
            "socket.socket.connect", "socket.socket.connect_ex", "socket.create_connection",
            "requests.sessions.Session.request", "psycopg2.connect", "dotenv.load_dotenv",
            "aiohttp.ClientSession._request",
        ):
            patcher = mock.patch(target, side_effect=tripwire)
            patcher.start()
            self.addCleanup(patcher.stop)
        # Never import the production DB module to obtain its singleton.
        stub = ModuleType("module.db")
        stub.db = SimpleNamespace(conn=None, save_setting=tripwire, load_setting=tripwire)
        db_patch = mock.patch.dict(sys.modules, {"module.db": stub})
        db_patch.start()
        self.addCleanup(db_patch.stop)
        self.transport = FakeTransport()
        session_patch = mock.patch("module.cloud_drive.aiohttp.ClientSession", self.transport.session)
        session_patch.start()
        self.addCleanup(session_patch.stop)

    def tearDown(self):
        self.assertEqual([], self.live_io_attempts, "a real I/O tripwire was triggered")


@cases("status", [400, 401, 403, 404, 405, 409, 410, 411, 412, 413, 414, 415, 422, 501])
def _check_permanent_staging_put_stops_without_sleep_or_fallback(transport, status):
    transport.staging_outcomes = [status]
    with mock.patch("module.cloud_drive.asyncio.sleep", new=mock.AsyncMock()) as sleep:
        with raises(WebDAVUploadFailure) as caught:
            transport.upload()
    error = caught.exception
    assert error.as_dict() == {
        "stage": "staging_put", "http_status": status,
        "nonretryable": True, "reason": error.reason,
    }
    assert transport.count("PUT", transport.staging) == 1
    assert transport.count("PUT", transport.final) == 0
    assert transport.count("MOVE") == 0
    assert transport.stream_opens == 1
    assert transport.body_text_reads == 0
    assert "fixture-secret" not in str(error)
    sleep.assert_not_awaited()


def _check_large_declared_body_405_is_not_a_filename_fallback(transport):
    transport.name = "downloads/channel/" + "a" * 168 + ".bin"
    transport.staging_outcomes = [405]
    with mock.patch("module.cloud_drive.asyncio.sleep", new=mock.AsyncMock()) as sleep:
        with raises(WebDAVUploadFailure) as caught:
            asyncio.run(CloudDrive.webdav_upload_stream(
                transport.config, "downloads", transport.name, transport.stream, 1422750732
            ))
    puts = [call for call in transport.calls if call[0] == "PUT"]
    assert len(puts) == 1
    assert puts[0][1].endswith(".uploading")
    assert puts[0][2]["Content-Length"] == "1422750732"
    assert caught.exception.http_status == 405
    sleep.assert_not_awaited()


@cases("status", [408, 423, 429, 503])
def _check_transient_staging_retry_respects_retry_after(transport, status):
    transport.staging_outcomes = [status, 201]
    transport.retry_headers = {"Retry-After": "17"}
    with mock.patch("module.cloud_drive.asyncio.sleep", new=mock.AsyncMock()) as sleep:
        assert transport.upload(max_retries=2) is True
    assert transport.count("PUT", transport.staging) == 2
    assert transport.stream_opens == 2
    sleep.assert_awaited_once_with(17.0)


def _check_staging_network_disconnect_reopens_stream_and_cleans_only_staging(transport):
    transport.staging_outcomes = [aiohttp.ServerDisconnectedError(), 201]
    with mock.patch("module.cloud_drive.asyncio.sleep", new=mock.AsyncMock()):
        assert transport.upload(max_retries=2) is True
    assert transport.stream_opens == 2
    assert transport.count("PUT", transport.staging) == 2
    assert all(url == transport.staging for method, url, _ in transport.calls if method == "DELETE")
    assert transport.files == {transport.final: b"test"}


@cases("outcome", [423, 429, 503, asyncio.TimeoutError()])
def _check_transient_staging_exhaustion_stays_false(transport, outcome):
    transport.staging_outcomes = [outcome]
    with mock.patch("module.cloud_drive.asyncio.sleep", new=mock.AsyncMock()) as sleep:
        assert transport.upload(max_retries=2) is False
    assert transport.count("PUT", transport.staging) == 2
    sleep.assert_awaited_once()


@cases("outcome", [401, 403, 423, 500, asyncio.TimeoutError(), aiohttp.ServerDisconnectedError()])
def _check_move_failure_keeps_complete_staging_and_never_replays_body(transport, outcome):
    transport.move_outcome = outcome
    with mock.patch("module.cloud_drive.asyncio.sleep", new=mock.AsyncMock()) as sleep:
        with raises(WebDAVUploadFailure) as caught:
            transport.upload()
    assert caught.exception.stage == "move"
    assert caught.exception.nonretryable is True
    assert transport.files == {transport.staging: b"test"}
    assert transport.count("PUT") == 1
    assert transport.count("MOVE") == 1
    assert transport.count("DELETE") == 1  # initial interrupted-staging reset only
    sleep.assert_not_awaited()


@cases("status", [405, 501])
def _check_explicit_unsupported_move_allows_one_conditional_verified_fallback(transport, status):
    transport.move_outcome = status
    assert transport.upload() is True
    final_puts = [call for call in transport.calls if call[0] == "PUT" and call[1] == transport.final]
    assert len(final_puts) == 1
    assert final_puts[0][2]["If-None-Match"] == "*"
    assert transport.count("PUT") == 2
    assert transport.files == {transport.final: b"test"}
    assert transport.count("HEAD", transport.final) == 3


@cases("outcome", [(200, {"Content-Length": "8"}), (403, {}), (405, {}), asyncio.TimeoutError()])
def _check_unknown_or_existing_final_does_not_enable_fallback(transport, outcome):
    transport.move_outcome = 405
    transport.head_overrides[transport.final] = [(404, {}), outcome]
    with raises(WebDAVUploadFailure) as caught:
        transport.upload()
    assert caught.exception.stage == "final_probe"
    assert transport.count("PUT") == 1
    assert transport.files == {transport.staging: b"test"}


def _check_conditional_fallback_race_preserves_winner_and_complete_staging(transport):
    transport.move_outcome = 405
    transport.race_final = True
    with raises(WebDAVUploadFailure) as caught:
        transport.upload()
    assert caught.exception.stage == "final_put"
    assert caught.exception.http_status == 412
    assert caught.exception.nonretryable is True
    assert transport.files == {
        transport.staging: b"test", transport.final: b"concurrent-winner"
    }
    assert transport.count("PUT") == 2


@cases("status", [403, 405, 413, 423, 429, 503])
def _check_failed_final_put_never_restarts_staging_body(transport, status):
    transport.move_outcome = 405
    transport.final_outcome = status
    with mock.patch("module.cloud_drive.asyncio.sleep", new=mock.AsyncMock()) as sleep:
        with raises(WebDAVUploadFailure) as caught:
            transport.upload()
    assert caught.exception.stage == "final_put"
    assert caught.exception.http_status == status
    assert caught.exception.nonretryable is True
    assert transport.count("PUT") == 2
    assert transport.files[transport.staging] == b"test"
    sleep.assert_not_awaited()


@cases("outcome", [(200, {"Content-Length": "1"}), (200, {}), (404, {}), asyncio.TimeoutError()])
def _check_final_verification_failure_is_not_upload_success_or_body_replay(transport, outcome):
    transport.move_outcome = 405
    transport.head_overrides[transport.final] = [(404, {}), (404, {}), outcome]
    with raises(WebDAVUploadFailure) as caught:
        transport.upload()
    assert caught.exception.stage == "final_head"
    assert caught.exception.nonretryable is True
    assert transport.count("PUT") == 2
    assert transport.files[transport.staging] == b"test"


@cases("outcome", [(200, {}), (403, {}), (405, {}), asyncio.TimeoutError()])
def _check_staging_verification_unknown_keeps_staging_and_stops_replay(transport, outcome):
    transport.head_overrides[transport.staging] = [outcome]
    with raises(WebDAVUploadFailure) as caught:
        transport.upload()
    assert caught.exception.stage == "staging_head"
    assert transport.count("PUT") == 1
    assert transport.count("MOVE") == 0
    assert transport.files[transport.staging] == b"test"


def _check_default_helper_return_types_remain_compatible(transport):
    transport.files[transport.staging] = b"test"
    assert asyncio.run(CloudDrive.webdav_head_size(transport.config, "vault/channel/test.bin.uploading")) == 4
    assert asyncio.run(CloudDrive.webdav_head_size(transport.config, "vault/channel/absent.bin")) is None
    transport.move_outcome = 403
    assert asyncio.run(CloudDrive.webdav_move_path(transport.config, "vault/channel/test.bin.uploading", "vault/channel/test.bin")) is False
    result = asyncio.run(CloudDrive.webdav_move_path(transport.config, "vault/channel/test.bin.uploading", "vault/channel/test.bin", detail=True))
    assert isinstance(result, WebDAVMoveResult)
    assert result.http_status == 403 and not result.unsupported


@cases("outcome", [(404, {}), (403, {}), (405, {}), (200, {}), (200, {"Content-Length": "bad"}), (200, {"Content-Length": "-1"}), asyncio.TimeoutError()])
def _check_head_probe_keeps_missing_distinct_from_unknown(transport, outcome):
    transport.head_overrides[transport.final] = [outcome]
    result = asyncio.run(CloudDrive.webdav_head_size(transport.config, "vault/channel/test.bin", detail=True))
    assert isinstance(result, WebDAVHeadProbe)
    assert result.missing is (not isinstance(outcome, Exception) and outcome[0] == 404)
    assert result.size is None


def _check_existing_complete_final_is_success_without_opening_stream(transport):
    transport.files[transport.final] = b"test"
    progress = mock.AsyncMock()
    assert transport.upload(progress_callback=progress) is True
    assert transport.count("PUT") == 0
    assert transport.count("DELETE") == 0
    assert transport.stream_opens == 0
    progress.assert_awaited_once_with(4, 4)


def _check_legacy_false_move_result_is_unknown_not_unsupported(transport):
    with mock.patch.object(CloudDrive, "webdav_move_path", new=mock.AsyncMock(return_value=False)):
        with raises(WebDAVUploadFailure) as caught:
            transport.upload()
    assert caught.exception.stage == "move"
    assert caught.exception.reason == "unknown_result"
    assert transport.count("PUT") == 1


@cases("url", ["", "file:///fixture", "not-a-url"])
def _check_invalid_config_is_typed_before_network_or_stream(transport, url):
    transport.config.webdav_url = url
    with raises(WebDAVUploadFailure) as caught:
        transport.upload()
    assert caught.exception.stage == "config"
    assert caught.exception.nonretryable is True
    assert transport.calls == []
    assert transport.stream_opens == 0


def _check_invalid_remote_path_is_typed_before_network_or_stream(transport):
    transport.name = "../outside.bin"
    with raises(WebDAVUploadFailure) as caught:
        transport.upload()
    assert caught.exception.stage == "config"
    assert transport.calls == []


def _check_failure_metadata_is_json_safe_and_never_reflects_unknown_text():
    error = WebDAVUploadFailure("https://private/token", 405, True, "secret /private/path")
    assert error.as_dict() == {"stage": "upload", "http_status": 405, "nonretryable": True, "reason": "upload_failed"}
    assert json.loads(json.dumps(error.as_dict())) == error.as_dict()
    assert "WebDAV" in str(error) and "HTTP 405" in str(error)
    assert "private" not in str(error) and "secret" not in str(error)


@cases("value, expected", [("17", 17), ("999999", 300), ("bad", 3), ("NaN", 3), ("inf", 3), ("-4", 3)])
def _check_retry_after_seconds_are_bounded(value, expected):
    assert retry_after_delay(value, 3) == expected


def _check_retry_after_http_date_is_respected_and_bounded():
    now = datetime(2026, 11, 27, 2, 0, tzinfo=timezone.utc)
    with mock.patch("module.webdav_errors.datetime") as clock:
        clock.now.return_value = now
        assert retry_after_delay(format_datetime(now + timedelta(seconds=23), usegmt=True), 3) == 23
        assert retry_after_delay(format_datetime(now + timedelta(days=1), usegmt=True), 3) == 300


def _check_http_method_classification_keeps_transient_exceptions():
    assert all(is_permanent_put_status(status) for status in (400, 401, 403, 404, 405, 411, 412, 413, 414, 415, 422))
    assert not any(is_permanent_put_status(status) for status in (408, 423, 429, 500, 503))


def _check_legacy_disconnect_regression_helper_substitutes_still_work(transport):
    transport.staging_outcomes = [aiohttp.ServerDisconnectedError(), 201]
    with mock.patch.object(CloudDrive, "webdav_head_size", new=mock.AsyncMock(side_effect=[None, 4])), \
         mock.patch.object(CloudDrive, "webdav_move_path", new=mock.AsyncMock(return_value=True)), \
         mock.patch("module.cloud_drive.asyncio.sleep", new=mock.AsyncMock()):
        assert transport.upload(max_retries=2) is True
    assert transport.count("PUT") == 2
    assert transport.count("PUT", transport.final) == 0


@cases("status", [401, 403])
def _check_head_response_error_preserves_http_before_body(transport, status):
    error = aiohttp.ClientResponseError(None, (), status=status, message="fixture-secret")
    transport.head_overrides[transport.final] = [error]
    with raises(WebDAVUploadFailure) as caught:
        transport.upload()
    assert caught.exception.stage == "final_probe"
    assert caught.exception.http_status == status
    assert transport.count("PUT") == 0
    assert "fixture-secret" not in str(caught.exception)


@cases("status", [403, 423])
def _check_move_response_error_preserves_http_and_keeps_staging(transport, status):
    transport.move_outcome = aiohttp.ClientResponseError(None, (), status=status)
    with raises(WebDAVUploadFailure) as caught:
        transport.upload()
    assert caught.exception.stage == "move"
    assert caught.exception.http_status == status
    assert caught.exception.nonretryable is True
    assert transport.count("PUT") == 1
    assert transport.files[transport.staging] == b"test"


def _check_staging_response_error_405_is_immediate(transport):
    transport.staging_outcomes = [aiohttp.ClientResponseError(None, (), status=405)]
    with mock.patch("module.cloud_drive.asyncio.sleep", new=mock.AsyncMock()) as sleep:
        with raises(WebDAVUploadFailure) as caught:
            transport.upload()
    assert caught.exception.stage == "staging_put"
    assert caught.exception.http_status == 405
    assert transport.count("PUT") == 1
    sleep.assert_not_awaited()


@cases("outcome", [asyncio.TimeoutError(), aiohttp.ServerDisconnectedError()])
def _check_final_put_connection_failure_keeps_complete_staging(transport, outcome):
    transport.move_outcome = 405
    transport.final_outcome = outcome
    with raises(WebDAVUploadFailure) as caught:
        transport.upload()
    assert caught.exception.stage == "final_put"
    assert caught.exception.nonretryable is True
    assert transport.count("PUT") == 2
    assert transport.files[transport.staging] == b"test"


def _check_known_staging_size_mismatch_can_retry_incomplete_object(transport):
    transport.head_overrides[transport.staging] = [
        (200, {"Content-Length": "1"}), (200, {"Content-Length": "4"})
    ]
    with mock.patch("module.cloud_drive.asyncio.sleep", new=mock.AsyncMock()) as sleep:
        assert transport.upload(max_retries=2) is True
    assert transport.count("PUT", transport.staging) == 2
    sleep.assert_awaited_once_with(3)


def _make_test(check, arguments):
    def execute(self):
        values = dict(arguments)
        if "transport" in inspect.signature(check).parameters:
            values["transport"] = self.transport
        check(**values)
    return execute


# Each expanded case gets a fresh transport plus socket/HTTP/DB tripwires.
for _name, _check in list(globals().items()):
    if _name.startswith("_check_") and callable(_check):
        _names, _values = getattr(_check, "_case_table", ((), [()]))
        for _index, _value in enumerate(_values):
            _row = (_value,) if len(_names) == 1 else _value
            _arguments = dict(zip(_names, _row))
            _method = "test_" + _name[len("_check_"):] + f"_{_index:02d}"
            setattr(WebDAVPermanentFailureTest, _method, _make_test(_check, _arguments))


if __name__ == "__main__":
    unittest.main()
