"""Official recognition transport regressions without external HTTP or user data."""

import asyncio
import copy
import json
import unittest
from types import SimpleNamespace
from unittest import mock

from module.modelbest import DEFAULT_API_BASE, DEFAULT_MODEL, DEFAULT_TEXT_MODEL
from module.resource_analysis.evidence import Evidence
from module.resource_analysis.service import (
    CompletionClient,
    ModelError,
    _base_result,
    _complete_stage,
    analysis_status,
    analyze_resource,
)
from tests.module.test_analysis_recovery import Response


class FakeAiohttpSession:
    """Exercise admission selection while post stays a synthetic Mock."""

    __module__ = "aiohttp.client"

    def __init__(self, response=None):
        self.post = mock.Mock(return_value=response or Response(data={
            "choices": [{"message": {"content": '{"ok":true}'}}],
        }))


class DelayedResponse(Response):
    def __init__(self, data, delay=0):
        super().__init__(data=data)
        self.delay = delay

    async def json(self):
        await asyncio.sleep(self.delay)
        return self.data


class CompletionTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(mock.patch.dict("os.environ", {"MODELBEST_API_KEY": ""}, clear=True))
        self.session = mock.Mock()
        self.session.post.return_value = Response(data={"choices": [{"message": {"content": '{"ok":true}'}}]})
        self.evidence = Evidence("video", images=["frame-a", "frame-b"], sources=["video_frames"],
                                 sampling={"timestamps": [1.25, 9.5]})

    def client(self, session=None, **options):
        return CompletionClient(session or self.session, "fixture-key", DEFAULT_API_BASE, DEFAULT_MODEL, **options)

    async def test_image_order_timestamp_and_reference_mapping_are_unchanged(self):
        await self.client()("bounded prompt", self.evidence)
        content = self.session.post.call_args.kwargs["json"]["messages"][1]["content"]
        self.assertEqual(["text", "text", "image_url", "text", "image_url"], [part["type"] for part in content])
        self.assertEqual("bounded prompt", content[0]["text"])
        self.assertIn("frame_1", content[1]["text"])
        self.assertIn("1.25", content[1]["text"])
        self.assertEqual("frame-a", content[2]["image_url"]["url"])
        self.assertIn("frame_2", content[3]["text"])
        self.assertIn("9.5", content[3]["text"])
        self.assertEqual("frame-b", content[4]["image_url"]["url"])

    async def test_output_token_budgets_remain_stage_bounded(self):
        client = self.client()
        await client("阶段三：bounded events", self.evidence)
        await client("阶段四：bounded synopsis", Evidence("video", text="validated event ledger"))
        self.assertEqual([2800, 1400], [call.kwargs["json"]["max_tokens"] for call in self.session.post.call_args_list])

    async def test_even_an_empty_schema_is_an_explicit_text_contract(self):
        evidence = Evidence("document", text="fixture", output_schema={})
        await self.client()("prompt", evidence)
        content = self.session.post.call_args.kwargs["json"]["messages"][1]["content"]
        self.assertIn("本阶段 JSON 输出契约", content)
        self.assertTrue(content.endswith("{}"))

    async def test_fixed_endpoint_does_not_follow_mutated_client_base_or_redirects(self):
        client = self.client()
        client.api_base = "https://fixture.invalid/redirect"
        await client("prompt", self.evidence)
        self.assertEqual(DEFAULT_API_BASE + "/chat/completions", self.session.post.call_args.args[0])
        self.assertFalse(self.session.post.call_args.kwargs["allow_redirects"])

    async def test_versioned_response_model_is_not_a_model_mismatch(self):
        self.session.post.return_value = Response(data={
            "model": "MiniCPM5-2B-0822",
            "choices": [{"message": {"content": '{"ok":true}', "reasoning": "PRIVATE_REASONING"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 7, "completion_tokens": 3, "reasoning_tokens": 0, "total_tokens": 10},
        })
        client = self.client()
        self.assertEqual({"ok": True}, await client("prompt", Evidence("document", text="fixture")))
        request = client.diagnostics()["model_requests"][0]
        self.assertEqual(DEFAULT_TEXT_MODEL, request["model"])
        self.assertEqual("MiniCPM5-2B-0822", request["response_model"])
        self.assertEqual(10, client.diagnostics()["usage"]["total_tokens"])
        self.assertNotIn("PRIVATE", json.dumps(client.diagnostics()))

    async def test_unknown_response_model_and_non_numeric_usage_do_not_escape(self):
        self.session.post.return_value = Response(data={
            "model": "PRIVATE_MODEL_METADATA",
            "choices": [{"message": {"content": '{"ok":true}'}}],
            "usage": {"prompt_tokens": 2, "completion_tokens": True, "total_tokens": -1,
                      "reasoning_tokens": "PRIVATE_TOKEN", "PRIVATE": "VALUE",
                      "multimodal_tokens": {"image": 3, "video": float("inf"), "PRIVATE": "VALUE"},
                      "prompt_tokens_details": {"cached_tokens": 1, "PRIVATE": "VALUE"}},
        })
        client = self.client()
        await client("prompt", self.evidence)
        diagnostics = client.diagnostics()
        self.assertEqual({"prompt_tokens": 2, "multimodal_tokens": {"image": 3},
                          "prompt_tokens_details": {"cached_tokens": 1}}, diagnostics["usage"])
        self.assertNotIn("response_model", diagnostics["model_requests"][0])
        self.assertNotIn("PRIVATE", json.dumps(diagnostics))

    async def test_quota_error_is_specific_not_retried_or_a_fallback(self):
        self.session.post.return_value = Response(402, {"error": "PRIVATE_PROVIDER_BODY"})
        result = _base_result("video")
        pause = mock.AsyncMock()
        with mock.patch("module.resource_analysis.service._retry_pause", pause):
            value = await _complete_stage(self.client(), "prompt", self.evidence, "classification", result, 5, lambda _: None)
        self.assertIsNone(value)
        self.assertEqual("model_quota", result["reason"])
        self.assertFalse(result["retryable"])
        self.assertEqual(402, result["diagnostics"]["attempts"][0]["http_status"])
        self.assertIn("额度", analysis_status(result))
        self.assertEqual(1, self.session.post.call_count)
        pause.assert_not_awaited()
        self.assertNotIn("PRIVATE", json.dumps(result))

    async def test_rate_limit_keeps_the_existing_five_attempt_bound(self):
        self.session.post.side_effect = [Response(429) for _ in range(5)]
        result = _base_result("video")
        pause = mock.AsyncMock()
        with mock.patch("module.resource_analysis.service._retry_pause", pause):
            await _complete_stage(self.client(), "prompt", self.evidence, "classification", result, 5, lambda _: None)
        self.assertEqual("model_rate_limit", result["reason"])
        self.assertEqual(5, self.session.post.call_count)
        self.assertEqual([10, 20, 40, 60], [call.args[0] for call in pause.await_args_list])
        self.assertEqual([1, 2, 3, 4, 5], [row["attempt"] for row in result["diagnostics"]["attempts"]])

    async def test_content_filter_refusal_and_length_keep_existing_failure_reasons(self):
        cases = (
            ({"message": {"content": None, "refusal": "PRIVATE_REASON"}}, "model_refused"),
            ({"message": {"content": None}, "finish_reason": "content_filter"}, "model_refused"),
            ({"message": {"content": '{"ok":true}'}, "finish_reason": "length"}, "model_truncated"),
        )
        for choice, reason in cases:
            with self.subTest(reason=reason, choice=choice):
                session = mock.Mock()
                session.post.return_value = Response(data={"choices": [choice]})
                result = _base_result("video")
                await _complete_stage(self.client(session), "prompt", self.evidence, "classification", result, 5, lambda _: None)
                self.assertEqual(reason, result["reason"])
                self.assertFalse(result["retryable"])
                self.assertEqual(1, session.post.call_count)
                self.assertNotIn("PRIVATE", json.dumps(result))

    async def test_concurrent_stages_keep_their_own_model_usage_and_options(self):
        def respond(*args, **kwargs):
            visual = kwargs["json"]["model"] == DEFAULT_MODEL
            return DelayedResponse({"choices": [{"message": {"content": '{"ok":true}'}}],
                                    "usage": {"total_tokens": 20 if visual else 3}}, 0.01 if visual else 0)
        self.session.post.side_effect = respond
        client = self.client()
        result = _base_result("video")
        await asyncio.gather(
            _complete_stage(client, "visual", self.evidence, "classification", result, 5, lambda _: None),
            _complete_stage(client, "text", Evidence("video", text="subtitle"), "dialogue_context", result, 5, lambda _: None),
        )
        attempts = {row["stage"]: row for row in result["diagnostics"]["attempts"]}
        self.assertEqual(DEFAULT_MODEL, attempts["classification"]["model"])
        self.assertEqual(20, attempts["classification"]["usage"]["total_tokens"])
        self.assertIn("chat_template_kwargs", attempts["classification"]["request_options"])
        self.assertEqual(DEFAULT_TEXT_MODEL, attempts["dialogue_context"]["model"])
        self.assertEqual(3, attempts["dialogue_context"]["usage"]["total_tokens"])
        # Thinking is disabled for text stages too: otherwise the answer arrives
        # in reasoning_content and content stays empty.
        self.assertIn("chat_template_kwargs", attempts["dialogue_context"]["request_options"])
        self.assertEqual(23, client.diagnostics()["usage"]["total_tokens"])

    async def test_mock_transport_does_not_consume_request_admission(self):
        admission = SimpleNamespace(acquire=mock.AsyncMock(), release=mock.Mock())
        with mock.patch("module.resource_analysis.service.request_admission", admission):
            await self.client()("prompt", self.evidence)
        admission.acquire.assert_not_awaited()
        admission.release.assert_not_called()

    async def test_aiohttp_admission_releases_after_success_http_error_and_bad_json(self):
        for response in (Response(data={"choices": [{"message": {"content": '{"ok":true}'}}]}),
                         Response(402), Response(data={"choices": [{"message": {"content": "not-json"}}]})):
            with self.subTest(status=response.status, data=response.data):
                admission = SimpleNamespace(acquire=mock.AsyncMock(), release=mock.Mock())
                session = FakeAiohttpSession(response)
                with mock.patch("module.resource_analysis.service.request_admission", admission):
                    client = self.client(session)
                try:
                    await client("prompt", self.evidence)
                except ModelError:
                    pass
                admission.acquire.assert_awaited_once()
                admission.release.assert_called_once_with()
                self.assertEqual(1, session.post.call_count)

    async def test_legacy_key_cannot_start_a_real_transport_without_modelbest_key(self):
        admission = SimpleNamespace(acquire=mock.AsyncMock(), release=mock.Mock())
        session = FakeAiohttpSession()
        with mock.patch("module.resource_analysis.service.request_admission", admission):
            client = CompletionClient(session, "PRIVATE_LEGACY_KEY", "https://fixture.invalid", "grok-4.6")
        with self.assertRaises(ModelError) as caught:
            await client("prompt", self.evidence)
        self.assertEqual("model_auth", caught.exception.reason)
        session.post.assert_not_called()
        admission.acquire.assert_not_awaited()
        admission.release.assert_not_called()
        self.assertFalse(client.diagnostics()["model_requests"][0]["sent"])
        self.assertNotIn("PRIVATE", json.dumps(client.diagnostics()))

    async def test_stage_timeout_releases_before_the_bounded_retry(self):
        admission = SimpleNamespace(acquire=mock.AsyncMock(), release=mock.Mock())
        session = FakeAiohttpSession()
        session.post.side_effect = [
            DelayedResponse({"choices": [{"message": {"content": '{"ok":true}'}}]}, 0.5),
            Response(data={"choices": [{"message": {"content": '{"ok":true}'}}]}),
        ]
        with mock.patch("module.resource_analysis.service.request_admission", admission):
            client = self.client(session)
        result = _base_result("video")
        with mock.patch("module.resource_analysis.service._retry_pause", new=mock.AsyncMock()):
            value = await _complete_stage(client, "prompt", self.evidence, "classification", result, 0.02, lambda _: None)
        self.assertEqual({"ok": True}, value)
        self.assertEqual(2, admission.acquire.await_count)
        self.assertEqual(2, admission.release.call_count)
        self.assertEqual(2, session.post.call_count)
        self.assertEqual("model_timeout", result["diagnostics"]["attempts"][0]["reason"])
        self.assertEqual("success", result["diagnostics"]["attempts"][1]["status"])

    async def test_cancelled_admission_wait_does_not_post_or_release_unacquired_slot(self):
        entered, blocked = asyncio.Event(), asyncio.Event()
        async def acquire():
            entered.set()
            await blocked.wait()
        admission = SimpleNamespace(acquire=mock.AsyncMock(side_effect=acquire), release=mock.Mock())
        session = FakeAiohttpSession()
        with mock.patch("module.resource_analysis.service.request_admission", admission):
            client = self.client(session)
        task = asyncio.create_task(client("prompt", self.evidence))
        await asyncio.wait_for(entered.wait(), 1)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        session.post.assert_not_called()
        admission.release.assert_not_called()

    async def test_cancellation_after_acquire_always_releases_the_slot(self):
        entered, blocked = asyncio.Event(), asyncio.Event()
        class HangingResponse(Response):
            async def __aenter__(self):
                entered.set()
                await blocked.wait()
                return self
        admission = SimpleNamespace(acquire=mock.AsyncMock(), release=mock.Mock())
        session = FakeAiohttpSession(HangingResponse())
        with mock.patch("module.resource_analysis.service.request_admission", admission):
            client = self.client(session)
        task = asyncio.create_task(client("prompt", self.evidence))
        await asyncio.wait_for(entered.wait(), 1)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        admission.acquire.assert_awaited_once()
        admission.release.assert_called_once_with()
        self.assertEqual(1, session.post.call_count)


class ProductionSpeechSeamTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(mock.patch.dict("os.environ", {"MODELBEST_API_KEY": ""}, clear=True))
        self.evidence = Evidence("video", images=["fixture"], sources=["video_frames"],
                                 sampling={"duration_seconds": 60, "timestamps": [1]})
        self.session = mock.Mock()
        transport = mock.MagicMock()
        transport.__aenter__ = mock.AsyncMock(return_value=self.session)
        transport.__aexit__ = mock.AsyncMock()
        self.transport = self.enterContext(mock.patch("module.resource_analysis.service.aiohttp.ClientSession", return_value=transport))
        self.extract = self.enterContext(mock.patch("module.resource_analysis.service.extract_evidence", return_value=self.evidence))

    async def test_production_disables_local_speech_both_initial_and_focus_passes(self):
        first = {"schema_version": 2, "resource_kind": "video", "category": "movie", "subtype": "", "status": "complete",
                 "summary_quality": {"status": "review", "issues": ["low_information"]}, "diagnostics": {"attempts": []}}
        second = copy.deepcopy(first)
        second["summary_quality"] = {"status": "ready", "issues": []}
        with mock.patch("module.resource_analysis.service._analyze", new=mock.AsyncMock(return_value=first)), mock.patch(
            "module.resource_analysis.service.needs_focus", return_value=True
        ), mock.patch("module.resource_analysis.service.supplement_evidence", return_value=copy.deepcopy(self.evidence)) as focus, mock.patch(
            "module.resource_analysis.service._refresh_video_summary", new=mock.AsyncMock(return_value=second)
        ):
            result = await analyze_resource(__file__, "fixture-key", resource_name="fixture.mp4", analysis_depth="deep", transcribe=True)
        self.assertFalse(self.extract.call_args.kwargs["transcribe"])
        self.assertFalse(focus.call_args.kwargs["transcribe"])
        self.assertEqual("modelbest", result["diagnostics"]["provider"])
        self.assertFalse(result["diagnostics"]["audio_transcription_available"])
        self.assertIn("未提供语音识别", " ".join(self.evidence.limitations))
        self.session.post.assert_not_called()

    async def test_offline_completion_injection_preserves_the_existing_speech_seam(self):
        completion = mock.AsyncMock()
        with mock.patch("module.resource_analysis.service._analyze", new=mock.AsyncMock(return_value=_base_result("video"))):
            await analyze_resource(__file__, resource_name="fixture.mp4", transcribe=True, completion=completion)
        self.assertTrue(self.extract.call_args.kwargs["transcribe"])
        self.transport.assert_not_called()

    async def test_audio_without_supported_evidence_never_calls_a_model_or_tts(self):
        self.extract.return_value = Evidence("audio")
        result = await analyze_resource(__file__, "fixture-key", resource_name="fixture.wav", transcribe=True)
        self.assertFalse(self.extract.call_args.kwargs["transcribe"])
        self.assertEqual("needs_review", result["status"])
        self.assertEqual("insufficient_evidence", result["reason"])
        self.assertEqual([], result["diagnostics"]["model_requests"])
        self.session.post.assert_not_called()

    async def test_legacy_configuration_and_openai_env_key_do_not_enable_production(self):
        with mock.patch.dict("os.environ", {"OPENAI_API_KEY": "PRIVATE_OPENAI_KEY"}):
            result = await analyze_resource(__file__, "PRIVATE_OLD_KEY", api_base="https://fixture.invalid/v1", resource_name="fixture.mp4")
        self.assertEqual("skipped", result["status"])
        self.assertEqual("not_configured", result["reason"])
        self.extract.assert_not_called()
        self.transport.assert_not_called()
        self.assertNotIn("PRIVATE", json.dumps(result))

    async def test_compatibility_video_wrapper_uses_official_defaults_and_forwards_text_model(self):
        from module.video_classifier import classify_video
        with mock.patch("module.video_classifier.analyze_resource", new=mock.AsyncMock(return_value={"status": "fixture"})) as analyze:
            await classify_video("fixture.mp4", text_model="MiniCPM5-1B")
        self.assertEqual(("fixture.mp4", "", DEFAULT_API_BASE, DEFAULT_MODEL), analyze.call_args.args[:4])
        self.assertEqual("video", analyze.call_args.kwargs["media_type"])
        self.assertEqual("MiniCPM5-1B", analyze.call_args.kwargs["text_model"])


if __name__ == "__main__":
    unittest.main()
