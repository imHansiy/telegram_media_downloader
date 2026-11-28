"""Bot API media messages must become download tasks, not be dropped."""
import os
os.environ.update(DATABASE_URL='', MODELBEST_API_KEY='', BOT_TOKEN='',
                  PYTHON_DOTENV_DISABLED='1', PYTHONDONTWRITEBYTECODE='1')
import unittest
from types import SimpleNamespace
from unittest import mock

import module.bot as bot_module


class MediaIntakeTest(unittest.TestCase):
    def test_worker_thread_is_started_for_a_media_message(self):
        bot = SimpleNamespace(app=SimpleNamespace(bot_token="token"),
                              _bot_api_media_worker=lambda *args: None)
        message = {"video": {"file_id": "abc"}}
        with mock.patch.object(bot_module.threading, "Thread") as thread:
            self.assertTrue(bot_module.DownloadBot.queue_bot_api_media(bot, message, 42, 7))
        self.assertTrue(thread.return_value.start.called)

    def test_without_a_bot_token_nothing_is_started(self):
        bot = SimpleNamespace(app=SimpleNamespace(bot_token=""))
        self.assertFalse(bot_module.DownloadBot.queue_bot_api_media(bot, {"video": {}}, 42, 7))

    def test_file_reference_prefers_real_media_over_photo(self):
        message = {"photo": [{"file_id": "small"}],
                   "document": {"file_id": "doc", "file_name": "clip.mp4"}}
        ref, kind = bot_module.DownloadBot._bot_api_file_ref(message)
        self.assertEqual("doc", ref["file_id"])
        self.assertEqual("document", kind)

    def test_largest_photo_is_used_when_only_photos_exist(self):
        message = {"photo": [{"file_id": "small"}, {"file_id": "large"}]}
        ref, kind = bot_module.DownloadBot._bot_api_file_ref(message)
        self.assertEqual("large", ref["file_id"])
        self.assertEqual("photo", kind)

    def test_message_without_downloadable_file_is_ignored(self):
        self.assertEqual((None, None), bot_module.DownloadBot._bot_api_file_ref({"text": "hi"}))


if __name__ == "__main__":
    unittest.main()


class SessionMediaDownloadTest(unittest.IsolatedAsyncioTestCase):
    async def test_downloads_the_received_message_and_processes_it(self):
        import tempfile
        from pathlib import Path
        from types import SimpleNamespace
        from unittest import mock

        with tempfile.TemporaryDirectory() as temp_dir:
            media = SimpleNamespace(file_name="clip.mp4", file_size=30_000_000)
            message = SimpleNamespace(id=428, chat=SimpleNamespace(id=8906676091),
                                      media=SimpleNamespace(value="video"), video=media)

            async def fake_download(_message, file_name=None):
                os.makedirs(os.path.dirname(file_name), exist_ok=True)
                Path(file_name).write_bytes(b"x" * 1024)
                return file_name

            bot = SimpleNamespace(app=SimpleNamespace(temp_save_path=temp_dir),
                                  _process_bot_api_media=mock.AsyncMock(),
                                  send_message_sync=mock.Mock())
            client = SimpleNamespace(download_media=fake_download)
            ok = await bot_module.DownloadBot.download_session_media(bot, message, client)
            self.assertTrue(ok)
            bot._process_bot_api_media.assert_awaited_once()
            args = bot._process_bot_api_media.await_args.args
            self.assertEqual(428, args[1])
            self.assertEqual(1024, args[4])

    async def test_message_without_media_is_not_downloaded(self):
        from types import SimpleNamespace
        from unittest import mock
        message = SimpleNamespace(id=1, chat=SimpleNamespace(id=2), media=None)
        bot = SimpleNamespace(app=SimpleNamespace(temp_save_path="/tmp"),
                              _process_bot_api_media=mock.AsyncMock(),
                              send_message_sync=mock.Mock())
        ok = await bot_module.DownloadBot.download_session_media(bot, message, SimpleNamespace())
        self.assertFalse(ok)
        bot._process_bot_api_media.assert_not_awaited()
