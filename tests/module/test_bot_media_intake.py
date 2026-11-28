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
