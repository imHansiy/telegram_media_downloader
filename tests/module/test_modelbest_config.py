"""ModelBest-only routing and public secret handling, synthetic credentials only."""
import unittest
from module.modelbest import (
    DEFAULT_API_BASE, DEFAULT_MODEL, DEFAULT_TEXT_MODEL,
    normalize_modelbest_config, resolve_api_key,
    public_modelbest_config, merge_modelbest_config,
)


class ModelBestConfigTest(unittest.TestCase):
    def test_legacy_route_and_key_are_not_reused(self):
        legacy = {"enable": True, "api_base": "https://legacy.invalid/v1",
                  "model": "grok-4.6", "api_key": "old-private-key",
                  "reasoning_effort": "high", "transcribe": True,
                  "share_source_text": False, "use_subtitles": True,
                  "max_frames": 4, "timeout": 120}
        result = normalize_modelbest_config(legacy, environment={})
        self.assertEqual(DEFAULT_API_BASE, result["api_base"])
        self.assertEqual(DEFAULT_MODEL, result["model"])
        self.assertEqual(DEFAULT_TEXT_MODEL, result["text_model"])
        self.assertEqual("", result["api_key"])
        self.assertFalse(result["api_key_configured"])
        self.assertFalse(result["transcribe"])
        self.assertNotIn("reasoning_effort", result)
        self.assertTrue(result["enable"])
        self.assertTrue(result["use_subtitles"])
        self.assertFalse(result["share_source_text"])
        self.assertEqual(120, result["timeout"])
        self.assertEqual("old-private-key", legacy["api_key"])

    def test_only_modelbest_environment_key_is_used(self):
        result = normalize_modelbest_config({}, environment={
            "OPENAI_API_KEY": "retired-key", "MODELBEST_API_KEY": "new-fixture-key"})
        self.assertTrue(result["api_key_configured"])
        self.assertEqual("new-fixture-key", resolve_api_key(result, environment={
            "MODELBEST_API_KEY": "new-fixture-key"}))
        self.assertEqual("", resolve_api_key({}, environment={"OPENAI_API_KEY": "retired-key"}))

    def test_valid_presets_and_limits_are_preserved(self):
        result = normalize_modelbest_config({"api_base": DEFAULT_API_BASE,
            "model": "MiniCPM-V-4.7-1B", "text_model": "MiniCPM5-1B", "max_frames": 7}, environment={})
        self.assertEqual("MiniCPM-V-4.7-1B", result["model"])
        self.assertEqual("MiniCPM5-1B", result["text_model"])
        self.assertEqual(7, result["max_frames"])

    def test_public_projection_never_contains_key(self):
        result = public_modelbest_config({"api_base": DEFAULT_API_BASE,
            "api_key": "stored-fixture-key"}, environment={})
        self.assertEqual("", result["api_key"])
        self.assertTrue(result["api_key_configured"])
        self.assertNotIn("stored-fixture-key", str(result))

    def test_blank_public_key_preserves_only_trusted_previous_key(self):
        incoming = {"api_base": DEFAULT_API_BASE, "api_key": "", "api_key_configured": True}
        result = merge_modelbest_config(incoming, {"api_base": DEFAULT_API_BASE,
            "api_key": "stored-fixture-key"}, environment={})
        self.assertEqual("stored-fixture-key", result["api_key"])
        result = merge_modelbest_config(incoming, {"api_base": "https://legacy.invalid/v1",
            "api_key": "retired-key"}, environment={})
        self.assertEqual("", result["api_key"])


if __name__ == "__main__":
    unittest.main()
