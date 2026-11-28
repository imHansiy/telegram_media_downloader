"""ModelBest request policy at the HTTP boundary; mocked transport only."""

import json
import unittest
from unittest import mock

from module.modelbest import DEFAULT_API_BASE, DEFAULT_MODEL, DEFAULT_TEXT_MODEL
from module.resource_analysis.evidence import Evidence
from module.resource_analysis.service import (
    CompletionClient,
    ModelError,
    SYSTEM_PROMPT,
    _complete_stage,
    analyze_resource,
)
from tests.module.test_analysis_recovery import Response
from tests.module.test_resource_analysis import ScriptedModel


class RequestPolicyTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(mock.patch.dict("os.environ", {"MODELBEST_API_KEY": ""}, clear=True))
        self.evidence = Evidence("image", images=["fixture"], sources=["image"])
        self.session = mock.Mock()
        self.session.post.return_value = Response(
            data={"choices": [{"message": {"content": '{"ok": true}'}}]}
        )

    def client(self, **options):
        return CompletionClient(
            self.session, "fixture-key", DEFAULT_API_BASE, DEFAULT_MODEL, **options
        )

    async def test_visual_requests_use_the_official_model_and_disable_thinking(self):
        client = self.client()
        await client("classification", self.evidence)
        await client("details", self.evidence)
        for request in self.session.post.call_args_list:
            payload = request.kwargs["json"]
            self.assertEqual(DEFAULT_API_BASE + "/chat/completions", request.args[0])
            self.assertEqual(DEFAULT_MODEL, payload["model"])
            self.assertEqual(0, payload["temperature"])
            self.assertFalse(payload["stream"])
            self.assertEqual({"enable_thinking": False}, payload["chat_template_kwargs"])
            self.assertNotIn("reasoning_effort", payload)
            self.assertNotIn("response_format", payload)
            self.assertNotIn("json_schema", payload)
            self.assertEqual(SYSTEM_PROMPT, payload["messages"][0]["content"])
            self.assertEqual("fixture", payload["messages"][1]["content"][1]["image_url"]["url"])
            self.assertEqual("Bearer fixture-key", request.kwargs["headers"]["Authorization"])
            self.assertEqual("application/json", request.kwargs["headers"]["Content-Type"])
            self.assertFalse(request.kwargs["allow_redirects"])

    async def test_text_requests_use_a_string_and_no_unverified_thinking_options(self):
        evidence = Evidence("document", text="finite fixture text", sources=["document_text"])
        await self.client()("text-only prompt", evidence)
        payload = self.session.post.call_args.kwargs["json"]
        self.assertEqual(DEFAULT_TEXT_MODEL, payload["model"])
        self.assertEqual("text-only prompt", payload["messages"][1]["content"])
        # Thinking is disabled for the text model as well: with it on the answer
        # arrives in reasoning_content and content is empty.
        self.assertEqual({"enable_thinking": False}, payload["chat_template_kwargs"])
        self.assertNotIn("reasoning_effort", payload)
        self.assertNotIn("response_format", payload)

    async def test_explicit_modelbest_vision_and_text_variants_are_preserved(self):
        client = CompletionClient(
            self.session, "fixture-key", DEFAULT_API_BASE,
            "MiniCPM-V-4.7-1B", text_model="MiniCPM5-1B",
        )
        await client("visual", self.evidence)
        await client("text", Evidence("video", text="validated event ledger"))
        payloads = [call.kwargs["json"] for call in self.session.post.call_args_list]
        self.assertEqual(["MiniCPM-V-4.7-1B", "MiniCPM5-1B"], [row["model"] for row in payloads])
        self.assertEqual(["vision", "text"], [row["input_kind"] for row in client.diagnostics()["model_requests"]])

    async def test_retired_routing_is_normalized_and_legacy_key_is_not_forwarded(self):
        for base in ("https://fixture.invalid/v1", "https://api.openai.com/v1"):
            with self.subTest(base=base):
                client = CompletionClient(self.session, "PRIVATE_LEGACY_KEY", base, "grok-4.6")
                await client("visual", self.evidence)
                request = self.session.post.call_args
                self.assertEqual(DEFAULT_API_BASE + "/chat/completions", request.args[0])
                self.assertEqual(DEFAULT_MODEL, request.kwargs["json"]["model"])
                self.assertNotIn("PRIVATE", request.kwargs["headers"]["Authorization"])
                self.assertNotIn("PRIVATE", json.dumps(client.diagnostics()))

    async def test_only_modelbest_environment_key_replaces_a_retired_key(self):
        with mock.patch.dict("os.environ", {"MODELBEST_API_KEY": "fixture-modelbest-env", "OPENAI_API_KEY": "PRIVATE_OPENAI_KEY"}):
            client = CompletionClient(self.session, "PRIVATE_LEGACY_KEY", "https://fixture.invalid", "grok-4.6")
            await client("visual", self.evidence)
        self.assertEqual("Bearer fixture-modelbest-env", self.session.post.call_args.kwargs["headers"]["Authorization"])
        self.assertNotIn("PRIVATE", str(self.session.post.call_args))

    async def test_legacy_effort_values_are_ignored_not_transmitted_or_recorded(self):
        for effort in ("low", "medium", "high", "xhigh", "default", "unrecognized", {"PRIVATE": "VALUE"}, True):
            with self.subTest(effort=effort):
                client = self.client(reasoning_effort=effort)
                await client("visual", self.evidence)
                self.assertNotIn("reasoning_effort", self.session.post.call_args.kwargs["json"])
                self.assertNotIn("PRIVATE", json.dumps(client.diagnostics()))

    async def test_schema_is_in_the_prompt_and_still_locally_enforced(self):
        self.evidence.output_schema = {
            "type": "object", "properties": {"activity": {"type": "string", "enum": ["conversation"]}},
            "required": ["activity"], "additionalProperties": False,
        }
        self.session.post.return_value = Response(data={"choices": [{"message": {"content": '{"activity":"conversation"}'}}]})
        client = self.client()
        self.assertEqual({"activity": "conversation"}, await client("narrative", self.evidence))
        payload = self.session.post.call_args.kwargs["json"]
        prompt = payload["messages"][1]["content"][0]["text"]
        self.assertIn("本阶段 JSON 输出契约", prompt)
        self.assertIn(json.dumps(self.evidence.output_schema, ensure_ascii=False), prompt)
        # The provider now constrains decoding with the same schema; the prompt
        # still carries it and the local validator stays authoritative.
        self.assertEqual(
            {"type": "json_schema",
             "json_schema": {"name": "stage_output", "schema": self.evidence.output_schema, "strict": True}},
            payload["response_format"])
        self.session.post.return_value = Response(data={"choices": [{"message": {"content": '{"activity":"unrequested detail"}'}}]})
        with self.assertRaises(ModelError) as failure:
            await client("narrative", self.evidence)
        self.assertEqual("model_schema_mismatch", failure.exception.reason)

    async def test_schema_is_also_explicit_for_text_only_requests(self):
        evidence = Evidence("video", text="one retained subtitle", sources=["transcript"], output_schema={
            "anyOf": [{"type": "object", "properties": {"ok": {"type": "boolean"}},
                       "required": ["ok"], "additionalProperties": False}],
        })
        await self.client()("dialogue prompt", evidence)
        payload = self.session.post.call_args.kwargs["json"]
        self.assertIsInstance(payload["messages"][1]["content"], str)
        self.assertIn(json.dumps(evidence.output_schema, ensure_ascii=False), payload["messages"][1]["content"])
        self.assertEqual({"enable_thinking": False}, payload["chat_template_kwargs"])

    async def test_schema_failure_records_rules_without_values_or_unknown_keys(self):
        self.evidence.output_schema = {"type": "object", "properties": {
            "events": {"type": "array", "items": {"type": "object", "properties": {
                "action": {"type": "string", "enum": ["allowed"]}},
                "required": ["action"], "additionalProperties": False}}},
            "required": ["events"], "additionalProperties": False}
        self.session.post.return_value = Response(data={"choices": [{"message": {"content": json.dumps({
            "events": [{"action": "PRIVATE_PROSE", "PRIVATE_KEY": "PRIVATE_VALUE"}]})}}]})
        result = {"diagnostics": {"attempts": []}}
        await _complete_stage(self.client(), "narrative", self.evidence, "narrative", result, 5, lambda _: None)
        issues = result["diagnostics"]["attempts"][0]["schema_issues"]
        self.assertIn({"path": ["events", 0, "action"], "rule": "enum"}, issues)
        self.assertIn({"path": ["events", 0], "rule": "additionalProperties"}, issues)
        self.assertNotIn("PRIVATE", json.dumps(result))
        # A contract violation is retried once with the broken rules spelled out,
        # so the fix is attempted instead of discarding the whole resource.
        self.assertEqual(2, self.session.post.call_count)
        content = self.session.post.call_args_list[1].kwargs["json"]["messages"][1]["content"]
        retry_prompt = content if isinstance(content, str) else "\n".join(
            part.get("text", "") for part in content if isinstance(part, dict))
        self.assertIn("结构约束", retry_prompt)
        self.assertIn("enum", retry_prompt)
        self.assertNotIn("PRIVATE", retry_prompt)

    async def test_public_analysis_records_actual_models_options_and_numeric_usage(self):
        scripted = ScriptedModel("illustration", "image")
        self.session.post.side_effect = [Response(data={
            "model": DEFAULT_MODEL,
            "choices": [{"message": {"content": json.dumps(await scripted(stage, self.evidence)), "reasoning": "PRIVATE_REASONING"}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 2, "reasoning_tokens": 0, "total_tokens": 12,
                      "multimodal_tokens": {"image": 5, "PRIVATE": "VALUE"}, "PRIVATE": "VALUE"},
        }) for stage in ("first", "second")]
        transport = mock.MagicMock()
        transport.__aenter__ = mock.AsyncMock(return_value=self.session)
        transport.__aexit__ = mock.AsyncMock()
        with mock.patch("module.resource_analysis.service.extract_evidence", return_value=self.evidence), mock.patch(
            "module.resource_analysis.service.aiohttp.ClientSession", return_value=transport
        ):
            result = await analyze_resource(__file__, "fixture-key", resource_name="fixture.jpg")
        self.assertEqual("complete", result["status"])
        self.assertEqual("passed", result["diagnostics"]["validation"]["status"])
        diagnostics = result["diagnostics"]
        self.assertEqual("modelbest", diagnostics["provider"])
        self.assertEqual({"vision": DEFAULT_MODEL, "text": DEFAULT_TEXT_MODEL}, diagnostics["models"])
        self.assertEqual({"vision": {"chat_template_kwargs": {"enable_thinking": False}},
                          "text": {"chat_template_kwargs": {"enable_thinking": False}}}, diagnostics["request_options"])
        self.assertEqual({"prompt_tokens": 20, "completion_tokens": 4, "reasoning_tokens": 0, "total_tokens": 24,
                          "multimodal_tokens": {"image": 10}}, diagnostics["usage"])
        self.assertEqual(2, len(diagnostics["model_requests"]))
        for attempt in diagnostics["attempts"]:
            self.assertEqual(DEFAULT_MODEL, attempt["model"])
            self.assertEqual("vision", attempt["input_kind"])
            self.assertEqual(12, attempt["usage"]["total_tokens"])
            self.assertTrue(attempt["request_sent"])
        self.assertNotIn("PRIVATE", json.dumps(diagnostics))
        self.assertNotIn("fixture-key", json.dumps(diagnostics))
        self.assertEqual(2, self.session.post.call_count)
        prompt = self.session.post.call_args_list[0].kwargs["json"]["messages"][1]["content"][0]["text"]
        shape = json.loads(prompt.split("输出结构：\n", 1)[1].split("\n素材：", 1)[0])
        fields = list(shape)
        self.assertLess(fields.index("observations"), fields.index("category"))
        self.assertLess(fields.index("decision_reason"), fields.index("category"))
        self.assertLess(fields.index("evidence_sources"), fields.index("category"))


if __name__ == "__main__":
    unittest.main()
