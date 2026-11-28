"""Fixed-length upload path: large files must not be sent as a chunked stream."""
import os
os.environ.update(DATABASE_URL='', MODELBEST_API_KEY='', BOT_TOKEN='',
                  PYTHON_DOTENV_DISABLED='1', PYTHONDONTWRITEBYTECODE='1')
import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import aiohttp

from module.cloud_drive import CloudDrive, CloudDriveConfig


class FakeResponse:
    def __init__(self, status=201, headers=None):
        self.status = status
        self.headers = headers if headers is not None else {}

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def text(self):
        return ""


class RecordingSession:
    instances = []

    def __init__(self, *args, **kwargs):
        self.puts = []
        RecordingSession.instances.append(self)
        self.closed = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        self.closed = True
        return False

    def request(self, *args, **kwargs):
        return FakeResponse(404)

    def put(self, url, data=None, headers=None):
        self.puts.append({"url": url, "data": data, "headers": headers or {}})
        return FakeResponse(201)


class FixedLengthUploadTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.payload = self.root / ("x" * 120 + ".mp4")
        self.payload.write_bytes(b"y" * 4096)
        RecordingSession.instances.clear()
        self.addCleanup(mock.patch.stopall)

    def config(self):
        return CloudDriveConfig(enable_upload_file=True, upload_adapter="webdav",
                                webdav_url="https://dav.example.test/root",
                                remote_dir="TelegramBackup")

    async def test_local_file_is_sent_as_a_seekable_payload_not_a_generator(self):
        progress = []
        with mock.patch("module.cloud_drive.aiohttp.ClientSession", RecordingSession), \
                mock.patch.object(CloudDrive, "webdav_head_size",
                                  new=mock.AsyncMock(side_effect=[None, 4096, 4096])), \
                mock.patch.object(CloudDrive, "webdav_move_path",
                                  new=mock.AsyncMock(return_value=True)), \
                mock.patch.object(CloudDrive, "webdav_delete_path",
                                  new=mock.AsyncMock(return_value=(True, "deleted"))):
            ok = await CloudDrive.webdav_upload_stream(
                self.config(), str(self.root), str(self.payload), None, 4096,
                progress_callback=lambda done, total, *_: progress.append((done, total)),
                max_retries=1, local_path=str(self.payload))

        self.assertTrue(ok)
        staging = [p for p in RecordingSession.instances[0].puts if p["url"].endswith(".uploading")]
        self.assertTrue(staging, "staging upload expected")
        body = staging[0]["data"]
        self.assertTrue(hasattr(body, "fileno"), "payload must be a file object for a fixed length")
        self.assertFalse(hasattr(body, "__aiter__"), "payload must not be an async generator")
        self.assertTrue(body.closed, "uploader closes its own handle")
        self.assertEqual((4096, 4096), progress[-1])

    async def test_missing_local_path_falls_back_to_the_stream(self):
        async def stream():
            yield b"y" * 4096

        with mock.patch("module.cloud_drive.aiohttp.ClientSession", RecordingSession), \
                mock.patch.object(CloudDrive, "webdav_head_size",
                                  new=mock.AsyncMock(side_effect=[None, 4096])), \
                mock.patch.object(CloudDrive, "webdav_move_path",
                                  new=mock.AsyncMock(return_value=True)), \
                mock.patch.object(CloudDrive, "webdav_delete_path",
                                  new=mock.AsyncMock(return_value=(True, "deleted"))):
            ok = await CloudDrive.webdav_upload_stream(
                self.config(), str(self.root), str(self.payload), stream, 4096,
                max_retries=1, local_path=str(self.root / "absent.bin"))
        self.assertTrue(ok)


if __name__ == "__main__":
    unittest.main()
