"""Synthetic settings regressions: no real DB, accounts, keys, HTTP or services."""
import asyncio
import copy
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

# These must precede imports: module.db creates its singleton during import.
os.environ.update(DATABASE_URL="", MODELBEST_API_KEY="", BOT_TOKEN="", PYTHONDONTWRITEBYTECODE="1")
import dotenv
from ply import yacc

_real_yacc = yacc.yacc

def _memory_yacc(*args, **kwargs):
    kwargs.update(write_tables=False, debug=False)
    return _real_yacc(*args, **kwargs)

with mock.patch.object(dotenv, "load_dotenv", return_value=False), mock.patch.object(yacc, "yacc", side_effect=_memory_yacc):
    import module.app as app_module
    import module.web as web
    import media_downloader as downloader
from module.cloud_drive import CloudDrive, CloudDriveConfig
from module.db import DB
from module.modelbest import DEFAULT_API_BASE, DEFAULT_MODEL, DEFAULT_TEXT_MODEL, resolve_api_key
from module.settings import (
    SECRET_PATHS, canonical_config, config_revision, get_path, prepare_config,
    public_config, validate_filter,
)


def seed_config():
    return {
        "api_id": "100", "api_hash": "fixture-api-hash", "bot_token": "fixture-bot-token",
        "save_path": "fixture-downloads", "web_login_secret": "fixture-login-password",
        "media_types": ["video"], "file_formats": {"video": ["all"], "legacy": {"retain": True}},
        "proxy": {"scheme": "socks5", "hostname": "proxy.fixture.invalid", "port": 1080, "username": "fixture", "password": "fixture-proxy-password"},
        "upload_drive": {"enable_upload_file": True, "upload_adapter": "webdav", "webdav_url": "https://drive.fixture.invalid/root", "remote_dir": "vault", "webdav_username": "fixture", "webdav_password": "fixture-drive-password"},
        "video_classifier": {"enable": True, "api_base": DEFAULT_API_BASE, "model": DEFAULT_MODEL, "text_model": DEFAULT_TEXT_MODEL, "api_key": "fixture-modelbest-key", "min_confidence": 0.65},
        "chat": [{"chat_id": -1001, "last_read_message_id": 98, "download_filter": "", "ids_to_retry": [99]}],
        "group_add_advertisement": {"-1002": "fixture advert"},
        "filter_advertisement_list": ["fixture advert"], "replace_advertisement_list": ["fixture remove"],
        "bot_download_access_mode": "allowed", "allowed_user_ids": [1, "fixture_user"],
        "private_legacy_data": {"keep": "fixture-private-value"},
    }


class FakeDB:
    def __init__(self, config):
        self.conn = object()
        self.values = {"config": copy.deepcopy(config), "data": {"keep": True}, "profiles": {"keep": True}}
        self.cas_calls = []
        self.fail = False
        self.race = None

    def load_setting(self, key):
        return copy.deepcopy(self.values.get(key))

    def compare_and_set_setting(self, key, expected, value):
        self.cas_calls.append((key, copy.deepcopy(expected), copy.deepcopy(value)))
        if self.fail:
            raise RuntimeError("synthetic write failure")
        if self.race:
            race, self.race = self.race, None
            race(self.values["config"])
            return False
        if expected != self.values.get(key):
            return False
        self.values[key] = copy.deepcopy(value)
        return True

    def get_heartbeat_status(self):
        return {"connected": True}

    def save_setting(self, *_):
        raise AssertionError("settings must use atomic CAS, not legacy writes")


class PureSettingsTest(unittest.TestCase):
    def setUp(self):
        self.raw = seed_config()

    def prepare(self, incoming, environment=None):
        candidate, errors = prepare_config(incoming, self.raw, environment=environment or {})
        self.assertEqual([], errors)
        return candidate

    def test_public_secrets_and_unknown_values_never_escape(self):
        public = public_config(self.raw, environment={})
        for path in SECRET_PATHS:
            self.assertEqual("", get_path(public, path))
            self.assertTrue(public["_settings"]["secrets"][path])
        self.assertEqual("", public["video_classifier"]["api_key"])
        self.assertTrue(public["video_classifier"]["api_key_configured"])
        self.assertNotIn("fixture-private-value", str(public))
        self.assertNotIn("legacy", public["file_formats"])
        self.assertNotIn("ids_to_retry", public["chat"][0])
        self.assertIn("private_legacy_data", public["_settings"]["unknown_fields"])
        self.assertEqual(seed_config(), self.raw)

    def test_public_roundtrip_keeps_all_secrets_and_private_state(self):
        candidate = self.prepare(public_config(self.raw, environment={}))
        for path in SECRET_PATHS:
            self.assertEqual(get_path(self.raw, path), get_path(candidate, path))
        self.assertEqual("fixture-modelbest-key", candidate["video_classifier"]["api_key"])
        self.assertEqual(self.raw["private_legacy_data"], candidate["private_legacy_data"])
        self.assertEqual({"retain": True}, candidate["file_formats"]["legacy"])
        self.assertEqual([99], candidate["chat"][0]["ids_to_retry"])
        self.assertNotIn("_settings", candidate)
        self.assertNotIn("revision", candidate)

    def test_false_lists_maps_and_empty_directory_are_real_updates(self):
        candidate = self.prepare({
            "generate_video_covers": False, "restart_program": False,
            "file_path_prefix": [], "file_name_prefix": [], "file_name_prefix_split": "",
            "filter_advertisement_list": [], "replace_advertisement_list": [],
            "group_add_advertisement": {}, "allowed_user_ids": [],
            "upload_drive": {"enable_upload_file": False, "before_upload_file_zip": False, "after_upload_file_delete": False, "remote_dir": ""},
        })
        for key in ("file_path_prefix", "file_name_prefix", "filter_advertisement_list", "replace_advertisement_list", "allowed_user_ids"):
            self.assertEqual([], candidate[key])
        self.assertEqual({}, candidate["group_add_advertisement"])
        self.assertFalse(candidate["upload_drive"]["enable_upload_file"])
        self.assertFalse(candidate["upload_drive"]["after_upload_file_delete"])
        self.assertEqual("", candidate["upload_drive"]["remote_dir"])
        self.assertEqual("fixture-drive-password", candidate["upload_drive"]["webdav_password"])

    def test_secret_clear_whitelist_and_login_password_protection(self):
        paths = [path for path in SECRET_PATHS if path != "web_login_secret"]
        candidate = self.prepare({"_clear_secrets": paths, "date_format": "%Y"})
        for path in paths:
            self.assertEqual("", get_path(candidate, path))
        self.assertEqual("fixture-login-password", candidate["web_login_secret"])
        self.assertNotIn("_clear_secrets", candidate)
        for incoming in ({"_clear_secrets": ["web_login_secret"]}, {"_clear_secrets": ["api_id"]}):
            candidate, errors = prepare_config(incoming, self.raw, environment={})
            self.assertIsNone(candidate)
            self.assertTrue(errors)
        self.assertEqual(seed_config(), self.raw)

    def test_empty_login_secret_preserves_password(self):
        self.assertEqual("fixture-login-password", self.prepare({"web_login_secret": ""})["web_login_secret"])

    def test_proxy_disabled_parent_never_restores_old_password(self):
        for value in ({}, None, {"enabled": False, "password": ""}):
            self.assertEqual({}, self.prepare({"proxy": value})["proxy"])
        candidate = self.prepare({"proxy": {"enabled": True, "scheme": "SOCKS5", "password": ""}})
        self.assertNotIn("enabled", candidate["proxy"])
        self.assertEqual("socks5", candidate["proxy"]["scheme"])
        self.assertEqual("fixture-proxy-password", candidate["proxy"]["password"])

    def test_hard_environment_overrides_exclude_fallbacks_and_secret_values(self):
        env = {"SAVE_PATH": "env-downloads", "WEB_HOST": "127.0.0.1", "WEB_PORT": "5001", "BOT_TOKEN": "fixture-env-bot", "API_HASH": "fixture-env-api", "MODELBEST_API_KEY": "fixture-env-modelbest"}
        self.raw["api_hash"] = ""
        self.raw["video_classifier"]["api_key"] = ""
        public = public_config(self.raw, environment=env)
        overrides = public["_settings"]["overrides"]
        self.assertEqual(5001, overrides["web_port"]["value"])
        self.assertEqual({"source": "BOT_TOKEN"}, overrides["bot_token"])
        self.assertNotIn("api_hash", overrides)
        self.assertNotIn("video_classifier.api_key", overrides)
        self.assertIn("api_hash", public["_settings"]["fallbacks"])
        self.assertIn("video_classifier.api_key", public["_settings"]["fallbacks"])
        self.assertNotIn("fixture-env-bot", str(public))
        self.assertNotIn("fixture-env-api", str(public))
        self.assertNotIn("fixture-env-modelbest", str(public))

    def test_official_stored_key_can_replace_environment_fallback(self):
        self.raw["video_classifier"]["api_key"] = ""
        env = {"MODELBEST_API_KEY": "fixture-env-modelbest", "API_HASH": "fixture-env-api"}
        incoming = public_config(self.raw, environment=env)
        incoming["video_classifier"]["api_key"] = "fixture-new-modelbest"
        incoming["api_hash"] = "fixture-new-api"
        candidate = self.prepare(incoming, env)
        self.assertEqual("fixture-new-modelbest", resolve_api_key(candidate["video_classifier"], environment=env))
        self.assertEqual("fixture-new-api", candidate["api_hash"])
        self.assertEqual("", public_config(candidate, environment=env)["video_classifier"]["api_key"])

    def test_modelbest_routing_legacy_key_and_transcription_do_not_return(self):
        self.raw["video_classifier"] = {"enable": True, "api_base": "https://retired.fixture.invalid/v1", "model": "retired-model", "api_key": "fixture-retired-key", "transcribe": True, "min_confidence": 0.8}
        candidate = self.prepare({"date_format": "%Y"})
        video = candidate["video_classifier"]
        self.assertEqual(DEFAULT_API_BASE, video["api_base"])
        self.assertEqual(DEFAULT_MODEL, video["model"])
        self.assertEqual(DEFAULT_TEXT_MODEL, video["text_model"])
        self.assertFalse(video["transcribe"])
        self.assertEqual("", video["api_key"])
        self.assertEqual(0.8, video["min_confidence"])
        self.assertNotIn("fixture-retired-key", str(public_config(candidate, environment={"OPENAI_API_KEY": "fixture-openai"})))

    def test_revisions_ignore_progress_but_detect_preferences(self):
        revision = config_revision(self.raw)
        progressed = copy.deepcopy(self.raw)
        progressed["chat"][0].update(last_read_message_id=150, ids_to_retry=[151])
        self.assertEqual(revision, config_revision(progressed))
        public = public_config(self.raw, environment={})
        public["date_format"] = "%Y"
        candidate, errors = prepare_config(public, progressed, environment={})
        self.assertEqual([], errors)
        self.assertEqual(150, candidate["chat"][0]["last_read_message_id"])
        self.assertEqual([151], candidate["chat"][0]["ids_to_retry"])
        progressed["date_format"] = "%m"
        self.assertIsNone(prepare_config(public, progressed, environment={})[0])
        self.assertIsNone(prepare_config({"revision": "非ASCII"}, self.raw, environment={})[0])

    def test_valid_filters_use_actual_dsl_without_table_writes(self):
        for expression in ("file_size >= 1MB && media_type == 'video'", "message_date >= 2023-01-01 00:00:00", "file_name = r'.*mp4'", "topic_id != 0", ""):
            with self.subTest(expression=expression):
                self.assertIsNone(validate_filter(expression))
        for expression in ("minSize > 0", "file_size > 0 !", "1", "media_type > 0", "file_name = r'['"):
            with self.subTest(expression=expression):
                self.assertIsNotNone(validate_filter(expression))

    def test_parallel_filter_validation_does_not_replace_runtime_lexer(self):
        from concurrent.futures import ThreadPoolExecutor
        from ply import lex
        original = lex.lexer
        with ThreadPoolExecutor(max_workers=4) as executor:
            results = list(executor.map(validate_filter, ["file_size > 0 && media_type == 'video'"] * 20))
        self.assertEqual([None] * 20, results)
        self.assertIs(original, lex.lexer)

    def test_invalid_shapes_ranges_and_fake_fields_return_errors(self):
        cases = [
            {"max_download_task": False}, {"max_concurrent_transmissions": 0}, {"web_port": 65536},
            {"forward_limit": 0}, {"hide_file_name": "false"}, {"log_level": []},
            {"bot_download_access_mode": []}, {"media_types": 123}, {"file_formats": {"video": []}},
            {"proxy": {"port": "1080"}}, {"proxy": {"scheme": []}}, {"proxy": {"enabled": "false"}},
            {"upload_drive": {"enable_upload_file": "false"}}, {"upload_drive": {"webdav_url": "https://user:pass@fixture.invalid"}},
            {"video_classifier": {"min_confidence": float("nan")}}, {"video_classifier": {"timeout": 1}},
            {"video_classifier": {"max_file_size_mb": float("inf")}}, {"video_classifier": {"api_key": 123}},
            {"chat": [{"chat_id": 1}, {"chat_id": "1"}]}, {"chat": [{"chat_id": 1, "download_filter": "unknown > 0"}]},
            {"minSize": 10}, {"date": "yesterday"}, {"autosync": True},
        ]
        for incoming in cases:
            with self.subTest(incoming=incoming):
                candidate, errors = prepare_config(incoming, self.raw, environment={})
                self.assertIsNone(candidate)
                self.assertTrue(errors)
                self.assertTrue(all(set(error) == {"path", "message"} for error in errors))
        self.assertEqual(seed_config(), self.raw)


class WebSettingsTest(unittest.TestCase):
    def setUp(self):
        self.database = FakeDB(seed_config())
        self.runtime = SimpleNamespace(config=copy.deepcopy(self.database.values["config"]), assign_config=mock.Mock(), web_login_secret="fixture-login-password")
        for patcher in (
            mock.patch.object(web, "db", self.database), mock.patch.object(web, "_app_instance", self.runtime),
            mock.patch.object(web, "get_profiles", return_value=[]), mock.patch.object(web, "_update_runtime_config_callback", None),
            mock.patch.object(web, "get_download_bot_diagnostics", return_value={}),
            mock.patch.object(web, "web_login_users", {}),
            mock.patch.dict(web._flask_app.config, LOGIN_DISABLED=True),
            mock.patch.dict(os.environ, {"API_ID": "", "API_HASH": "", "BOT_TOKEN": "", "MODELBEST_API_KEY": ""}),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.client = web._flask_app.test_client()
        with self.client.session_transaction() as session:
            session["_user_id"] = "root"
            session["_fresh"] = True

    def test_raw_and_public_http_reads_are_separate(self):
        self.assertEqual("fixture-api-hash", web._raw_current_config()["api_hash"])
        for url in ("/api/config", "/api/bootstrap"):
            response = self.client.get(url)
            self.assertEqual(200, response.status_code)
            for value in ("fixture-api-hash", "fixture-bot-token", "fixture-login-password", "fixture-proxy-password", "fixture-drive-password", "fixture-modelbest-key", "fixture-private-value"):
                self.assertNotIn(value, response.get_data(as_text=True))
        self.assertEqual([], self.database.cas_calls)

    def test_save_response_is_canonical_public_and_metadata_free_in_db(self):
        incoming = public_config(self.database.values["config"], environment={})
        incoming.update(date_format="%Y", max_download_task=7)
        response = self.client.post("/api/config", json={"config": incoming})
        self.assertEqual(200, response.status_code)
        payload = response.json
        self.assertEqual("success", payload["status"])
        self.assertIn("max_download_task", payload["changed_fields"])
        self.assertIn("max_download_task", payload["restart_required"])
        self.assertEqual("", payload["config"]["api_hash"])
        self.assertEqual("fixture-api-hash", self.database.values["config"]["api_hash"])
        self.assertNotIn("_settings", self.database.values["config"])
        self.assertEqual({"keep": True}, self.database.values["data"])
        self.assertEqual({"keep": True}, self.database.values["profiles"])
        self.assertEqual("config", self.database.cas_calls[0][0])
        self.runtime.assign_config.assert_called_once()

    def test_invalid_candidate_and_failed_commit_do_not_apply_or_partially_write(self):
        before = copy.deepcopy(self.database.values)
        response = self.client.post("/api/config", json={"max_download_task": 0, "date_format": "%Y"})
        self.assertEqual(400, response.status_code)
        self.assertTrue(response.json["errors"])
        self.assertEqual([], self.database.cas_calls)
        self.assertEqual(before, self.database.values)
        self.runtime.assign_config.assert_not_called()
        self.database.fail = True
        response = self.client.post("/api/config", json={"date_format": "%Y"})
        self.assertEqual(503, response.status_code)
        self.assertEqual(before, self.database.values)
        self.runtime.assign_config.assert_not_called()

    def test_optional_revision_and_atomic_settings_conflict(self):
        incoming = public_config(self.database.values["config"], environment={})
        incoming["date_format"] = "%Y"
        self.database.values["config"]["date_format"] = "%m"
        response = self.client.post("/api/config", json=incoming)
        self.assertEqual(409, response.status_code)
        self.assertEqual([], self.database.cas_calls)
        response = self.client.post("/api/config", json={"date_format": "%d"})
        self.assertEqual(200, response.status_code)
        self.database.race = lambda config: config.update(date_format="%H")
        response = self.client.post("/api/config", json={"date_format": "%M"})
        self.assertEqual(409, response.status_code)
        self.assertEqual("%H", self.database.values["config"]["date_format"])

    def test_progress_only_cas_race_retries_latest_cursor(self):
        self.database.race = lambda config: config["chat"][0].update(last_read_message_id=200, ids_to_retry=[201])
        incoming = public_config(self.database.values["config"], environment={})
        incoming["date_format"] = "%Y"
        response = self.client.post("/api/config", json=incoming)
        self.assertEqual(200, response.status_code)
        self.assertEqual(2, len(self.database.cas_calls))
        self.assertEqual(200, self.database.values["config"]["chat"][0]["last_read_message_id"])
        self.assertEqual([201], self.database.values["config"]["chat"][0]["ids_to_retry"])

    def test_bot_access_uses_raw_but_returns_public(self):
        response = self.client.post("/api/bot/access", json={"mode": "public", "allowedUsers": []})
        self.assertEqual(200, response.status_code)
        self.assertTrue(response.json["success"])
        self.assertEqual("public", self.database.values["config"]["bot_download_access_mode"])
        self.assertEqual("fixture-api-hash", self.database.values["config"]["api_hash"])
        self.assertNotIn("fixture-api-hash", response.get_data(as_text=True))
        self.assertEqual([], self.database.values["config"]["allowed_user_ids"])

    def test_webdav_blank_test_reuses_only_same_origin_and_username(self):
        upload = mock.AsyncMock(return_value=(True, "connected"))
        with mock.patch.object(CloudDrive, "test_webdav_connection", upload):
            response = self.client.post("/test_webdav", json={"url": "https://drive.fixture.invalid:443/another", "username": "fixture", "password": "", "use_saved_password": True})
            self.assertEqual(200, response.status_code)
            self.assertTrue(response.json["success"])
            self.assertEqual("fixture-drive-password", upload.call_args.args[2])
            for url, username in (("http://drive.fixture.invalid/root", "fixture"), ("https://different.fixture.invalid/root", "fixture"), ("https://drive.fixture.invalid:444/root", "fixture"), ("https://drive.fixture.invalid/root", "other")):
                upload.reset_mock()
                response = self.client.post("/test_webdav", json={"url": url, "username": username, "password": "", "use_saved_password": True})
                self.assertEqual(400, response.status_code)
                upload.assert_not_awaited()
                self.assertNotIn("fixture-drive-password", response.get_data(as_text=True))

    def test_webdav_new_password_does_not_use_saved_one_or_echo_errors(self):
        upload = mock.AsyncMock(return_value=(False, "fixture-new-password should be redacted"))
        with mock.patch.object(CloudDrive, "test_webdav_connection", upload):
            response = self.client.post("/test_webdav", json={"url": "https://new.fixture.invalid/root", "username": "new", "password": "fixture-new-password", "use_saved_password": True})
            self.assertEqual("fixture-new-password", upload.call_args.args[2])
            self.assertNotIn("fixture-new-password", response.get_data(as_text=True))

    def test_threaded_debug_does_not_enable_signal_reloader(self):
        with mock.patch.object(web._flask_app, "run") as run:
            web.run_web_server(SimpleNamespace(web_host="127.0.0.1", web_port=5000))
            self.assertTrue(run.call_args.kwargs["debug"])
            self.assertFalse(run.call_args.kwargs["use_reloader"])


class AssignmentStateTest(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ, {"API_ID": "", "API_HASH": "", "BOT_TOKEN": "", "MODELBEST_API_KEY": "", "BOT_STARTUP_NOTIFICATION_MODE": "", "BOT_STATUS_CHAT_ID": ""})
        patcher.start()
        self.addCleanup(patcher.stop)
        with mock.patch.object(app_module, "load_dotenv", return_value=False), mock.patch.object(yacc, "yacc", side_effect=_memory_yacc):
            self.application = app_module.Application("unused-config.yaml", "unused-data.yaml")
        self.addCleanup(self.application.executor.shutdown, wait=False)
        self.addCleanup(self.application.loop.close)
        self.application.config = seed_config()
        self.application.assign_config(self.application.config)

    def test_booleans_empty_prefixes_proxy_and_advert_keys_apply(self):
        app = self.application
        original_drive = app.cloud_drive_config
        app.cloud_drive_config.before_upload_file_zip = True
        app.cloud_drive_config.after_upload_file_delete = True
        app.assign_config({"proxy": {}, "restart_program": False, "file_path_prefix": [], "file_name_prefix": [], "group_add_advertisement": {}, "upload_drive": {"enable_upload_file": False, "before_upload_file_zip": False, "after_upload_file_delete": False, "remote_dir": ""}})
        self.assertEqual({}, app.proxy)
        self.assertEqual([], app.file_path_prefix)
        self.assertEqual([], app.file_name_prefix)
        self.assertEqual({}, app.group_add_advertisement)
        self.assertFalse(app.cloud_drive_config.enable_upload_file)
        self.assertFalse(app.cloud_drive_config.before_upload_file_zip)
        self.assertFalse(app.cloud_drive_config.after_upload_file_delete)
        self.assertEqual("", app.cloud_drive_config.remote_dir)
        self.assertTrue(original_drive.enable_upload_file)
        self.assertIsNot(original_drive, app.cloud_drive_config)
        app.assign_config({"group_add_advertisement": {"-1002": "new"}})
        self.assertEqual("new", app.group_add_advertisement[-1002])

    def test_env_host_port_and_source_values_are_not_overwritten_on_save(self):
        app = self.application
        app.config.update(web_host="stored-host", web_port=4999, save_path="stored-downloads", bot_startup_notification_mode="off", bot_status_chat_id="stored-chat")
        with mock.patch.dict(os.environ, {"WEB_HOST": "127.0.0.1", "WEB_PORT": "5002", "SAVE_PATH": "env-downloads", "BOT_STARTUP_NOTIFICATION_MODE": "admin", "BOT_STATUS_CHAT_ID": "env-chat"}):
            app.assign_config(app.config)
            self.assertEqual("127.0.0.1", app.web_host)
            self.assertEqual(5002, app.web_port)
            self.assertIs(type(app.web_port), int)
            app.update_config(immediate=False)
            self.assertEqual("stored-downloads", app.config["save_path"])
            self.assertEqual("off", app.config["bot_startup_notification_mode"])
            self.assertEqual("stored-chat", app.config["bot_status_chat_id"])

    def test_chat_refresh_preserves_node_retry_and_cursor_and_data_order(self):
        app = self.application
        old = app.chat_download_config[-1001]
        old.last_read_message_id = 150
        old.ids_to_retry = [151]
        old.ids_to_retry_dict = {151: True}
        node = old.node
        app.assign_config({"chat": [{"chat_id": -1001, "last_read_message_id": 0, "download_filter": ""}, {"chat_id": -1002, "last_read_message_id": 5}]})
        self.assertIs(old, app.chat_download_config[-1001])
        self.assertIs(node, old.node)
        self.assertEqual(150, old.last_read_message_id)
        self.assertEqual([151], old.ids_to_retry)
        self.assertEqual({151: True}, old.ids_to_retry_dict)
        app.config["chat"] = [{"chat_id": -1002, "last_read_message_id": 5}, {"chat_id": -1001, "last_read_message_id": 0}]
        app.app_data = {"chat": [{"chat_id": -1999, "ids_to_retry": [999]}]}
        old.finish_task = 1
        app.update_config(immediate=False)
        self.assertEqual([999], app.app_data["chat"][0]["ids_to_retry"])
        self.assertEqual(151, app.config["chat"][1]["last_read_message_id"])
        app.assign_config({"chat": []})
        self.assertEqual({}, app.chat_download_config)
        self.assertEqual([999], app.app_data["chat"][0]["ids_to_retry"])


class DatabaseCasTest(unittest.TestCase):
    def test_atomic_sql_uses_independent_connection(self):
        database = DB.__new__(DB)
        database.dsn = "postgresql://synthetic.fixture.invalid"
        database.conn = object()
        cursor = mock.MagicMock()
        cursor.fetchone.return_value = ("config",)
        connection = mock.MagicMock()
        connection.cursor.return_value.__enter__.return_value = cursor
        with mock.patch("module.db.psycopg2.connect", return_value=connection) as connect:
            self.assertTrue(database.compare_and_set_setting("config", {"old": 1}, {"new": 2}))
        self.assertIn("AND value = %s::jsonb", cursor.execute.call_args.args[0])
        connect.assert_called_once_with(database.dsn)
        connection.commit.assert_called_once()
        connection.close.assert_called_once()


class WebDavEnableGateTest(unittest.IsolatedAsyncioTestCase):
    async def test_disabled_webdav_download_never_uploads_or_registers_remote_catalog(self):
        for enabled in (False, True):
            with self.subTest(enabled=enabled), tempfile.TemporaryDirectory(prefix="tdl-gate-fixture-") as folder:
                source = Path(folder) / "completed-video.mp4"
                source.write_bytes(b"fixture-video")
                final = Path(folder) / "downloads" / "final.mp4"
                media = SimpleNamespace(file_size=source.stat().st_size, mime_type="video/mp4")
                message = SimpleNamespace(id=1, chat=SimpleNamespace(id=-1001), video=media, document=None, photo=None, empty=False)
                node = app_module.TaskNode(-1001)
                runtime = SimpleNamespace(save_path=str(final.parent), hide_file_name=False, cloud_drive_config=CloudDriveConfig(enable_upload_file=enabled, upload_adapter="webdav"))
                upload = mock.AsyncMock(return_value=True)
                patches = (
                    mock.patch.object(downloader, "_get_media_meta", mock.AsyncMock(return_value=(str(final), str(source), "mp4"))),
                    mock.patch.object(downloader, "download_media_resumable", mock.AsyncMock(return_value=str(source))),
                    mock.patch.object(downloader, "_apply_resource_category_path", mock.AsyncMock(return_value=None)),
                    mock.patch.object(downloader, "_prepare_video_cover", mock.AsyncMock(return_value="")),
                    mock.patch.object(downloader, "add_pending_download"), mock.patch.object(downloader, "remove_pending_download"),
                    mock.patch.object(downloader, "verify_and_save_download"), mock.patch.object(downloader, "mark_download_failed"),
                    mock.patch.object(downloader, "clear_upload_auto_retry_count"), mock.patch.object(downloader, "catalog_store"),
                    mock.patch.object(downloader, "_move_to_download_path"), mock.patch.object(downloader.asyncio, "sleep", mock.AsyncMock()),
                    mock.patch.object(CloudDrive, "webdav_upload_stream", upload),
                )
                from contextlib import ExitStack
                with ExitStack() as stack:
                    for patcher in patches:
                        stack.enter_context(patcher)
                    status, _ = await downloader.download_media.__wrapped__(SimpleNamespace(), message, ["video"], {"video": ["all"]}, node, runtime)
                    self.assertEqual(app_module.DownloadStatus.SuccessDownload, status)
                    if enabled:
                        upload.assert_awaited_once()
                    else:
                        upload.assert_not_awaited()
                        downloader.catalog_store.assert_not_called()
                self.assertTrue(source.exists())


if __name__ == "__main__":
    unittest.main()
