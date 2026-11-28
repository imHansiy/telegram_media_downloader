"""Bot API media messages must become download tasks, not be dropped."""
import os
os.environ.update(DATABASE_URL='', MODELBEST_API_KEY='', BOT_TOKEN='',
                  PYTHON_DOTENV_DISABLED='1', PYTHONDONTWRITEBYTECODE='1')
import unittest
from types import SimpleNamespace
from unittest import mock

import module.bot as bot_module


class FakeClient:
    def __init__(self, message):
        self.message = message
        self.requested = []

    async def get_messages(self, chat_id, message_id):
        self.requested.append((chat_id, message_id))
        return self.message


def media_message(media="video"):
    payload = SimpleNamespace(file_id="abc", file_size=1024)
    return SimpleNamespace(id=356, empty=False, chat=SimpleNamespace(id=42),
                           from_user=SimpleNamespace(id=42), media=SimpleNamespace(value=media),
                           video=payload, document=None, photo=None, audio=None,
                           voice=None, video_note=None)


class BotMediaIntakeTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.downloads = []

        async def fake_direct(download_bot, chat_id, message, download_message, client=None):
            self.downloads.append((chat_id, message.id))

        self.patch = mock.patch.object(bot_module, "direct_download", side_effect=fake_direct)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    async def test_media_message_is_queued_through_the_existing_download_path(self):
        bot = SimpleNamespace(client=FakeClient(media_message()))
        queued = await bot_module.DownloadBot.download_bot_api_media(bot, 42, 356)
        self.assertTrue(queued)
        self.assertEqual([(42, 356)], self.downloads)

    async def test_missing_message_or_absent_media_is_not_queued(self):
        for message in (None, SimpleNamespace(id=1, empty=True, media=None),
                        SimpleNamespace(id=2, empty=False, media=None)):
            bot = SimpleNamespace(client=FakeClient(message))
            self.assertFalse(await bot_module.DownloadBot.download_bot_api_media(bot, 42, 1))
        self.assertEqual([], self.downloads)

    async def test_client_absence_is_reported_instead_of_crashing(self):
        bot = SimpleNamespace(client=None)
        self.assertFalse(await bot_module.DownloadBot.download_bot_api_media(bot, 42, 1))


if __name__ == "__main__":
    unittest.main()
