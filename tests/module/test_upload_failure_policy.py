"""Pure fake caller tests: permanent WebDAV failures never replay complete files."""
import os
os.environ.update(DATABASE_URL='', MODELBEST_API_KEY='', BOT_TOKEN='', PYTHON_DOTENV_DISABLED='1', PYTHONDONTWRITEBYTECODE='1')
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

with mock.patch('psycopg2.connect', side_effect=AssertionError('Network DB prohibited in upload policy tests')):
    import media_downloader as downloader
    import module.download_stat as stat
from module.cloud_drive import CloudDrive, CloudDriveConfig
from module.webdav_errors import WebDAVUploadFailure


class PermanentUploadCallerTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(); self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.complete = self.root / 'complete-video.part'; self.complete.write_bytes(b'completed synthetic media')
        self.final = self.root / 'final' / 'fixture.mp4'
        self.media = SimpleNamespace(file_size=self.complete.stat().st_size, mime_type='video/mp4')
        self.message = SimpleNamespace(id=456, chat=SimpleNamespace(id=123), video=self.media, empty=False)
        self.node = SimpleNamespace(chat_id=123, profile_id='fixture', task_id=1)
        self.schedule = mock.Mock()
        self.runtime = SimpleNamespace(save_path=str(self.root), hide_file_name=False,
            generate_video_covers=False, video_classifier_config={'enable':False},
            cloud_drive_config=CloudDriveConfig(enable_upload_file=True, upload_adapter='webdav'),
            schedule_upload_auto_retry=self.schedule)
        self.mocks = {}
        for name in ['add_pending_download', 'remove_pending_download', 'verify_and_save_download',
                     'clear_upload_auto_retry_count', 'mark_download_failed', 'mark_upload_failed', '_move_to_download_path']:
            self.patch(downloader, name)
        self.patch(downloader, 'get_download_result', return_value={})
        self.patch(downloader, '_get_media_meta', return_value=(str(self.final), str(self.complete), 'mp4'))
        self.patch(downloader, 'download_media_resumable', return_value=str(self.complete))
        self.patch(downloader, '_apply_resource_category_path', return_value=str(self.final))
        self.patch(downloader, '_prepare_video_cover', return_value=None)
        self.patch(downloader, 'fetch_message', return_value=self.message)
        self.patch(downloader, 'RETRY_TIME_OUT', new=0)
        self.upload = self.patch(CloudDrive, 'webdav_upload_stream', side_effect=WebDAVUploadFailure('staging_put', 405, True, 'method_not_allowed'))

    def patch(self, target, name, **kwargs):
        patch = mock.patch.object(target, name, **kwargs); value = patch.start(); self.addCleanup(patch.stop)
        self.mocks[name] = value; return value

    async def test_complete_local_file_fast_fails_without_outer_retry_or_scheduler(self):
        before = self.complete.read_bytes(); stamp = self.complete.stat().st_mtime_ns
        result = await downloader.download_media(object(), self.message, ['video'], {'video':['all']}, self.node, self.runtime)
        self.assertEqual(downloader.DownloadStatus.FailedDownload, result[0])
        self.assertEqual(1, self.upload.await_count)
        self.schedule.assert_not_called()
        self.mocks['mark_upload_failed'].assert_called_once()
        payload = self.mocks['mark_upload_failed'].call_args.kwargs['upload_failure']
        self.assertEqual({'stage':'staging_put','http_status':405,'nonretryable':True,'reason':'method_not_allowed'}, payload)
        self.mocks['remove_pending_download'].assert_called_once_with(123,456,'fixture')
        self.mocks['verify_and_save_download'].assert_not_called()
        self.mocks['mark_download_failed'].assert_not_called()
        self.mocks['_move_to_download_path'].assert_not_called()
        self.assertEqual(before,self.complete.read_bytes()); self.assertEqual(stamp,self.complete.stat().st_mtime_ns)


class PermanentUploadRecordTest(unittest.TestCase):
    def setUp(self):
        self.previous = stat._download_result
        stat._download_result = {}
        self.addCleanup(setattr, stat, '_download_result', self.previous)
        patch = mock.patch.object(stat.db,'conn',None);patch.start();self.addCleanup(patch.stop)
        patch = mock.patch.object(stat,'set_task_state');patch.start();self.addCleanup(patch.stop)

    def test_permanent_metadata_is_persisted_with_complete_progress(self):
        failure = WebDAVUploadFailure('staging_put',405,True,'method_not_allowed').as_dict()
        record = stat.mark_upload_failed(123,456,'fixture.mp4',100,1,'fixture','HTTP405',upload_failure=failure)
        self.assertEqual('upload_failed',record['state']);self.assertEqual(100,record['down_byte'])
        self.assertTrue(stat.has_nonretryable_upload_failure(record));self.assertEqual(failure,record['upload_failure'])

    def test_manual_retry_explicitly_clears_nonretryable_flag_but_keeps_file_bytes(self):
        record = stat.mark_upload_failed(123,456,'fixture.mp4',100,1,'fixture','HTTP405',upload_failure={'nonretryable':True})
        retry = stat.prepare_download_retry(123,456,'fixture')
        self.assertEqual('pending',retry['state']);self.assertEqual(100,retry['down_byte']);self.assertEqual('fixture.mp4',retry['file_name'])
        self.assertNotIn('upload_failure',retry)

    def test_success_reset_clears_failure_even_without_retry_counter(self):
        record = stat.mark_upload_failed(123,456,'fixture.mp4',100,1,'fixture','HTTP405',upload_failure={'nonretryable':True})
        stat.clear_upload_auto_retry_count(123,456,'fixture');self.assertNotIn('upload_failure',record)

    def test_only_explicit_true_flag_is_an_automatic_retry_gate(self):
        self.assertFalse(stat.has_nonretryable_upload_failure(None))
        self.assertFalse(stat.has_nonretryable_upload_failure({'upload_failure':{'nonretryable':'true'}}))
        self.assertFalse(stat.has_nonretryable_upload_failure({'upload_failure':{'nonretryable':False}}))
        self.assertTrue(stat.has_nonretryable_upload_failure({'upload_failure':{'nonretryable':True}}))

if __name__ == '__main__':unittest.main()
