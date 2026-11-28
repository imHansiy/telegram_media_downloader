"""Pure tests: remote path is shortened only when the gateway URI budget overflows."""
import os
os.environ.update(DATABASE_URL='', MODELBEST_API_KEY='', BOT_TOKEN='',
                  PYTHON_DOTENV_DISABLED='1', PYTHONDONTWRITEBYTECODE='1')
import tempfile
import unittest
from module.cloud_drive import CloudDrive, CloudDriveConfig
from utils import platform  # noqa: F401  (kept for parity with other module tests)

LONG = '高颜值女神很甜美约到酒店_端庄坐在沙发上看了就想狠狠侵犯_时尚性感大长腿口交舔逼上位骑乘浪吟_口爆_约啪_极品_女神.mp4'
SHORT = 'clip.mp4'
BASE = 'https://brightmoon.serv00.net/dav'


def config(remote_dir='加密文件/OneDrive（资源）/telegram', **kwargs):
    return CloudDriveConfig(enable_upload_file=True, upload_adapter='webdav',
                            webdav_url=BASE, remote_dir=remote_dir, **kwargs)


class PathBudgetTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = self.temp.name

    def frozen(self, name):
        return os.path.join(self.root, 'nsfw/专业制作/8906676091/2026_11', name)

    def test_short_paths_are_never_rewritten(self):
        path = CloudDrive.webdav_remote_relative_path(config(), self.root, self.frozen(SHORT))
        self.assertTrue(path.endswith('nsfw/专业制作/8906676091/2026_11/' + SHORT))
        self.assertIn('加密文件/OneDrive（资源）/telegram/', path)

    def test_long_deep_path_is_shortened_under_the_budget(self):
        path = CloudDrive.webdav_remote_relative_path(config(), self.root, self.frozen(LONG))
        staged = path + CloudDrive.WEBDAV_STAGING_SUFFIX
        length = CloudDrive.encoded_webdav_url_length(BASE, staged)
        self.assertLessEqual(length, CloudDrive.WEBDAV_MAX_URL_CHARS)
        self.assertTrue(path.endswith('.mp4'))
        self.assertIn('8906676091', path)

    def test_shortening_is_deterministic_and_keeps_a_hash(self):
        first = CloudDrive.webdav_remote_relative_path(config(), self.root, self.frozen(LONG))
        second = CloudDrive.webdav_remote_relative_path(config(), self.root, self.frozen(LONG))
        self.assertEqual(first, second)
        self.assertRegex(os.path.basename(first), r'-[0-9a-f]{8}\.mp4$')

    def test_different_long_names_do_not_collide(self):
        other = LONG.replace('女神', '女郎')
        a = CloudDrive.webdav_remote_relative_path(config(), self.root, self.frozen(LONG))
        b = CloudDrive.webdav_remote_relative_path(config(), self.root, self.frozen(other))
        self.assertNotEqual(a, b)

    def test_sha_of_original_name_survives_a_second_shorter_root(self):
        deep = config()
        first = CloudDrive.webdav_remote_relative_path(deep, self.root, self.frozen(LONG))
        # A deeper remote root must shorten further, never lengthen the URI.
        deeper = config(remote_dir='加密文件/OneDrive（资源）/telegram/nsfw/专业制作')
        second = CloudDrive.webdav_remote_relative_path(deeper, self.root, self.frozen(LONG))
        self.assertLessEqual(CloudDrive.encoded_webdav_url_length(
            BASE, second + CloudDrive.WEBDAV_STAGING_SUFFIX), CloudDrive.WEBDAV_MAX_URL_CHARS)
        self.assertNotEqual(first, second)


if __name__ == '__main__':
    unittest.main()
