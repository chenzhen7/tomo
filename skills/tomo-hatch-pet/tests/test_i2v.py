#!/usr/bin/env python3
"""test_i2v.py — I2V 后端接口、签名、画布铺底、渐进式调度与 WebM 转码单测。"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import i2v  # noqa: E402
import i2v_providers  # noqa: E402
import webm_pet  # noqa: E402


class _FakeHttpResponse:
    def __init__(self, body: bytes, status: int = 200) -> None:
        self._buf = io.BytesIO(body)
        self.status = status

    def read(self, n: int = -1) -> bytes:
        return self._buf.read(n)

    def __enter__(self):
        return self

    def __exit__(self, *_exc) -> bool:
        return False


def _make_transparent_sprite(path: Path) -> None:
    img = Image.new("RGBA", (200, 260), (0, 0, 0, 0))
    for y in range(30, 240):
        for x in range(40, 160):
            img.putpixel((x, y), (220, 80, 90, 255))
    img.save(path, format="PNG")


class I2VProviderTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="tomo-i2v-test-"))
        self.img_path = self.tmp / "base.png"
        _make_transparent_sprite(self.img_path)

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_hs256_jwt_signature_matches_rfc7519(self) -> None:
        token = i2v_providers.sign_hs256_jwt("ak_test", "sk_secret", ttl_sec=600)
        h_b64, p_b64, s_b64 = token.split(".")
        header = json.loads(base64.urlsafe_b64decode(h_b64 + "=="))
        payload = json.loads(base64.urlsafe_b64decode(p_b64 + "=="))
        self.assertEqual(header, {"alg": "HS256", "typ": "JWT"})
        self.assertEqual(payload["iss"], "ak_test")
        self.assertEqual(payload["exp"] - payload["nbf"], 605)

        expected_sig = base64.urlsafe_b64encode(
            hmac.new(b"sk_secret", f"{h_b64}.{p_b64}".encode("ascii"), hashlib.sha256).digest()
        ).rstrip(b"=").decode("ascii")
        self.assertEqual(s_b64, expected_sig)

    def test_prepare_i2v_canvas_green_blue_and_veo_9x16(self) -> None:
        out_12x13 = self.tmp / "canvas-12x13.png"
        w, h = i2v.prepare_i2v_canvas(self.img_path, out_12x13, bg="green", margin=0.08, target_aspect="12:13")
        self.assertEqual((w, h), (720, 780))
        with Image.open(out_12x13) as im:
            self.assertEqual(im.mode, "RGB")
            self.assertEqual(im.getpixel((0, 0)), (0, 255, 0))

        out_9x16 = self.tmp / "canvas-9x16.png"
        w2, h2 = i2v.prepare_i2v_canvas(self.img_path, out_9x16, bg="blue", margin=0.08, target_aspect="9:16")
        self.assertEqual((w2, h2), (720, 1280))
        with Image.open(out_9x16) as im:
            self.assertEqual(im.getpixel((0, 0)), (0, 0, 255))
            # 人物主体的上下外侧纯幕布边距不小于居中区域外框
            self.assertEqual(im.getpixel((360, 100)), (0, 0, 255))

    def test_minimax_h3_v2_default_with_last_frame(self) -> None:
        calls = []

        def fake_urlopen(req, timeout=0):
            calls.append((req.get_method(), req.full_url, dict(req.header_items()), req.data))
            if req.full_url.endswith("/v2/video_generation"):
                body = json.loads(req.data.decode("utf-8"))
                self.assertEqual(body["model"], "MiniMax-H3")
                self.assertEqual(body["generate_audio"], False)
                self.assertEqual(body["ratio"], "adaptive")
                roles = [item.get("role") for item in body["content"] if item.get("type") == "image_url"]
                self.assertEqual(roles, ["first_frame", "last_frame"])
                self.assertTrue(body["content"][1]["image_url"]["url"].startswith("data:image/png;base64,"))
                return _FakeHttpResponse(json.dumps({"task_id": "mm-123"}).encode())
            if req.full_url.endswith("/v2/query/video_generation/mm-123"):
                return _FakeHttpResponse(
                    json.dumps({"task": {"id": "mm-123", "status": "succeeded", "content": {"url": "https://cdn.example/mm.mp4"}}}).encode()
                )
            if req.full_url == "https://cdn.example/mm.mp4":
                return _FakeHttpResponse(b"FAKE_MP4_BYTES")
            raise AssertionError(f"unexpected URL: {req.full_url}")

        with mock.patch.dict(os.environ, {"MINIMAX_API_KEY": "mm-key"}, clear=False):
            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                provider = i2v_providers.get_provider("minimax")
                out = self.tmp / "out.mp4"
                res = provider.generate(
                    i2v_providers.I2VRequest(prompt="idle", image_path=self.img_path, last_frame_path=self.img_path),
                    out,
                    poll_interval=0.0,
                )
        self.assertEqual(res.model, "MiniMax-H3")
        self.assertEqual(res.task_id, "mm-123")
        self.assertEqual(out.read_bytes(), b"FAKE_MP4_BYTES")
        self.assertEqual(len(calls), 3)

    def test_minimax_legacy_model_uses_v1_file_retrieve(self) -> None:
        def fake_urlopen(req, timeout=0):
            if req.full_url.endswith("/v1/video_generation"):
                body = json.loads(req.data.decode("utf-8"))
                self.assertEqual(body["model"], "MiniMax-Hailuo-2.3")
                self.assertTrue(body["first_frame_image"].startswith("data:image/png;base64,"))
                return _FakeHttpResponse(json.dumps({"task_id": "mm-1", "base_resp": {"status_code": 0}}).encode())
            if "/v1/query/video_generation" in req.full_url:
                return _FakeHttpResponse(
                    json.dumps({"task_id": "mm-1", "status": "Success", "file_id": "file-9", "base_resp": {"status_code": 0}}).encode()
                )
            if "/v1/files/retrieve" in req.full_url:
                return _FakeHttpResponse(
                    json.dumps({"file": {"download_url": "https://cdn.example/mm.mp4"}, "base_resp": {"status_code": 0}}).encode()
                )
            if req.full_url == "https://cdn.example/mm.mp4":
                return _FakeHttpResponse(b"LEGACY_MP4")
            raise AssertionError(f"unexpected URL: {req.full_url}")

        with mock.patch.dict(os.environ, {"MINIMAX_API_KEY": "mm-key"}, clear=False):
            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                out = self.tmp / "legacy.mp4"
                res = i2v_providers.get_provider("minimax").generate(
                    i2v_providers.I2VRequest(prompt="idle", image_path=self.img_path, model="MiniMax-Hailuo-2.3"),
                    out,
                    poll_interval=0.0,
                )
        self.assertEqual(res.task_id, "mm-1")
        self.assertEqual(out.read_bytes(), b"LEGACY_MP4")

    def test_wan_wan3_media_protocol_default(self) -> None:
        def fake_urlopen(req, timeout=0):
            headers = {k.lower(): v for k, v in req.header_items()}
            if req.full_url.endswith("/video-synthesis"):
                self.assertEqual(headers.get("x-dashscope-async"), "enable")
                body = json.loads(req.data.decode("utf-8"))
                self.assertEqual(body["model"], "wan3.0-video")
                media = body["input"]["media"]
                self.assertEqual([item["type"] for item in media], ["first_frame", "last_frame"])
                self.assertTrue(media[0]["url"].startswith("data:image/png;base64,"))
                self.assertEqual(body["parameters"]["ratio"], "adaptive")
                self.assertFalse(body["parameters"]["prompt_extend"])
                self.assertNotIn("negative_prompt", body["input"])
                return _FakeHttpResponse(json.dumps({"output": {"task_id": "wan-1", "task_status": "PENDING"}}).encode())
            if req.full_url.endswith("/api/v1/tasks/wan-1"):
                return _FakeHttpResponse(
                    json.dumps({"output": {"task_id": "wan-1", "task_status": "SUCCEEDED", "video_url": "https://oss.example/wan.mp4"}}).encode()
                )
            if req.full_url == "https://oss.example/wan.mp4":
                return _FakeHttpResponse(b"WAN_MP4")
            raise AssertionError(f"unexpected URL: {req.full_url}")

        with mock.patch.dict(os.environ, {"DASHSCOPE_API_KEY": "sk-wan"}, clear=False):
            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                provider = i2v_providers.get_provider("wan")
                self.assertFalse(provider.supports_negative_prompt_for(None))
                self.assertTrue(provider.supports_negative_prompt_for("wan2.6-i2v"))
                self.assertTrue(provider.supports_negative_prompt_for("wan2.7-i2v-2026-04-25"))
                out = self.tmp / "wan.mp4"
                res = provider.generate(
                    i2v_providers.I2VRequest(
                        prompt="run",
                        image_path=self.img_path,
                        last_frame_path=self.img_path,
                        negative_prompt="background scenery, text",
                    ),
                    out,
                    poll_interval=0.0,
                )
        self.assertEqual(res.task_id, "wan-1")
        self.assertEqual(out.read_bytes(), b"WAN_MP4")

    def test_wan_legacy_model_uses_img_url(self) -> None:
        def fake_urlopen(req, timeout=0):
            if req.full_url.endswith("/video-synthesis"):
                body = json.loads(req.data.decode("utf-8"))
                self.assertEqual(body["model"], "wan2.6-i2v")
                self.assertTrue(body["input"]["img_url"].startswith("data:image/png;base64,"))
                self.assertEqual(body["input"]["negative_prompt"], "background scenery, text")
                return _FakeHttpResponse(json.dumps({"output": {"task_id": "wan-2", "task_status": "PENDING"}}).encode())
            if req.full_url.endswith("/api/v1/tasks/wan-2"):
                return _FakeHttpResponse(
                    json.dumps({"output": {"task_id": "wan-2", "task_status": "SUCCEEDED", "video_url": "https://oss.example/wan2.mp4"}}).encode()
                )
            if req.full_url == "https://oss.example/wan2.mp4":
                return _FakeHttpResponse(b"WAN2_MP4")
            raise AssertionError(f"unexpected URL: {req.full_url}")

        with mock.patch.dict(os.environ, {"DASHSCOPE_API_KEY": "sk-wan"}, clear=False):
            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                out = self.tmp / "wan2.mp4"
                i2v_providers.get_provider("wan").generate(
                    i2v_providers.I2VRequest(
                        prompt="run",
                        image_path=self.img_path,
                        model="wan2.6-i2v",
                        negative_prompt="background scenery, text",
                    ),
                    out,
                    poll_interval=0.0,
                )
        self.assertEqual(out.read_bytes(), b"WAN2_MP4")

    def test_kling_kling4_v2_default_with_jwt(self) -> None:
        def fake_urlopen(req, timeout=0):
            headers = {k.lower(): v for k, v in req.header_items()}
            if req.full_url == "https://cdn.example/kl.mp4":
                self.assertNotIn("authorization", headers)
                return _FakeHttpResponse(b"KLING_MP4")
            self.assertTrue(headers.get("authorization", "").startswith("Bearer "))
            if req.full_url.endswith("/image-to-video/kling-4.0"):
                body = json.loads(req.data.decode("utf-8"))
                types = [item["type"] for item in body["contents"]]
                self.assertEqual(types, ["prompt", "first_frame", "last_frame"])
                self.assertEqual(body["contents"][0]["text"], "wave")
                self.assertNotIn("negative_prompt", body)
                self.assertTrue(body["contents"][1]["url"].startswith("data:image/png;base64,"))
                self.assertEqual(body["settings"], {"resolution": "1080p", "duration": 5})
                return _FakeHttpResponse(json.dumps({"code": 0, "data": {"id": "kl-1", "status": "submitted"}}).encode())
            if req.full_url.endswith("/tasks?task_ids=kl-1"):
                return _FakeHttpResponse(
                    json.dumps({"code": 0, "data": [{"id": "kl-1", "status": "succeeded", "outputs": [{"type": "video", "url": "https://cdn.example/kl.mp4"}]}]}).encode()
                )
            raise AssertionError(f"unexpected URL: {req.full_url}")

        env = {"KLING_ACCESS_KEY": "ak", "KLING_SECRET_KEY": "sk", "KLING_API_KEY": ""}
        with mock.patch.dict(os.environ, env, clear=False):
            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                provider = i2v_providers.get_provider("kling")
                self.assertFalse(provider.supports_negative_prompt_for(None))
                self.assertTrue(provider.supports_negative_prompt_for("kling-v2-6"))
                out = self.tmp / "kling.mp4"
                res = provider.generate(
                    i2v_providers.I2VRequest(
                        prompt="wave",
                        image_path=self.img_path,
                        last_frame_path=self.img_path,
                        negative_prompt="text, camera movement",
                    ),
                    out,
                    poll_interval=0.0,
                )
        self.assertEqual(res.model, "kling-4.0")
        self.assertEqual(res.task_id, "kl-1")
        self.assertEqual(out.read_bytes(), b"KLING_MP4")

    def test_kling_legacy_model_uses_v1_and_raw_base64(self) -> None:
        def fake_urlopen(req, timeout=0):
            if req.full_url == "https://cdn.example/kl.mp4":
                return _FakeHttpResponse(b"KLING_LEGACY_MP4")
            if req.full_url.endswith("/v1/videos/image2video"):
                body = json.loads(req.data.decode("utf-8"))
                self.assertEqual(body["model_name"], "kling-v2-6")
                self.assertEqual(body["mode"], "pro")
                self.assertEqual(body["negative_prompt"], "text, camera movement")
                self.assertFalse(body["image"].startswith("data:"))
                self.assertFalse(body["image_tail"].startswith("data:"))
                return _FakeHttpResponse(json.dumps({"code": 0, "data": {"task_id": "kl-old", "task_status": "submitted"}}).encode())
            if req.full_url.endswith("/v1/videos/image2video/kl-old"):
                return _FakeHttpResponse(
                    json.dumps({"code": 0, "data": {"task_id": "kl-old", "task_status": "succeed", "task_result": {"videos": [{"url": "https://cdn.example/kl.mp4"}]}}}).encode()
                )
            raise AssertionError(f"unexpected URL: {req.full_url}")

        env = {"KLING_API_KEY": "direct-key"}
        with mock.patch.dict(os.environ, env, clear=False):
            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                out = self.tmp / "kling-legacy.mp4"
                res = i2v_providers.get_provider("kling").generate(
                    i2v_providers.I2VRequest(
                        prompt="wave",
                        image_path=self.img_path,
                        last_frame_path=self.img_path,
                        model="kling-v2-6",
                        negative_prompt="text, camera movement",
                    ),
                    out,
                    poll_interval=0.0,
                )
        self.assertEqual(res.task_id, "kl-old")
        self.assertEqual(out.read_bytes(), b"KLING_LEGACY_MP4")

    def test_veo_predict_long_running_and_authenticated_download(self) -> None:
        def fake_urlopen(req, timeout=0):
            headers = {k.lower(): v for k, v in req.header_items()}
            self.assertEqual(headers.get("x-goog-api-key"), "gem-key")
            if ":predictLongRunning" in req.full_url:
                body = json.loads(req.data.decode("utf-8"))
                inst = body["instances"][0]
                self.assertIn("bytesBase64Encoded", inst["image"])
                self.assertIn("lastFrame", inst)
                return _FakeHttpResponse(json.dumps({"name": "operations/veo-op-7"}).encode())
            if req.full_url.endswith("/operations/veo-op-7"):
                return _FakeHttpResponse(
                    json.dumps(
                        {
                            "done": True,
                            "response": {
                                "generateVideoResponse": {
                                    "generatedSamples": [{"video": {"uri": "https://generativelanguage.googleapis.com/v1beta/files/v1:download?alt=media"}}]
                                }
                            },
                        }
                    ).encode()
                )
            if "files/v1:download" in req.full_url:
                return _FakeHttpResponse(b"VEO_MP4")
            raise AssertionError(f"unexpected URL: {req.full_url}")

        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "gem-key"}, clear=False):
            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                out = self.tmp / "veo.mp4"
                res = i2v_providers.get_provider("veo").generate(
                    i2v_providers.I2VRequest(prompt="poke", image_path=self.img_path, last_frame_path=self.img_path),
                    out,
                    poll_interval=0.0,
                )
        self.assertEqual(res.task_id, "operations/veo-op-7")
        self.assertEqual(out.read_bytes(), b"VEO_MP4")

    def test_relay_base_url_priority_and_path_normalization(self) -> None:
        p = i2v_providers.get_provider("minimax")
        with mock.patch.dict(
            os.environ,
            {"MINIMAX_BASE_URL": "", "I2V_BASE_URL": "https://relay.example.com/v1/", "TOMO_I2V_BASE_URL": "https://fallback.example.com"},
            clear=False,
        ):
            self.assertEqual(p.resolve_base_url(), "https://relay.example.com/v1")
            self.assertEqual(
                i2v_providers._join_endpoint(p.resolve_base_url(), "/v1/video_generation", strip_prefix="/v1"),
                "https://relay.example.com/v1/video_generation",
            )
            with mock.patch.dict(os.environ, {"MINIMAX_BASE_URL": "https://vendor.example.com"}, clear=False):
                self.assertEqual(p.resolve_base_url(), "https://vendor.example.com")
                self.assertEqual(p.resolve_base_url("https://cli.example.com/"), "https://cli.example.com")

        self.assertEqual(i2v_providers._ensure_veo_base("https://relay.example.com"), "https://relay.example.com/v1beta")
        self.assertEqual(i2v_providers._ensure_veo_base("https://relay.example.com/proxy/gemini"), "https://relay.example.com/proxy/gemini")
        self.assertEqual(
            i2v_providers._join_endpoint("https://relay.example.com/api/v1", "/api/v1/tasks/1", strip_prefix="/api/v1"),
            "https://relay.example.com/api/v1/tasks/1",
        )

    def test_user_plugin_dir_loads_custom_provider(self) -> None:
        plugin_dir = self.tmp / "i2v-providers"
        plugin_dir.mkdir()
        (plugin_dir / "my_vendor.py").write_text(
            "from i2v_providers import I2VProvider, register_provider\n"
            "@register_provider\n"
            "class MyVendorProvider(I2VProvider):\n"
            "    id = 'my-vendor-test'\n"
            "    label = 'My Vendor'\n"
            "    default_model = 'flagship-1'\n"
            "    def submit(self, req, base_url):\n"
            "        return 'task-1'\n"
            "    def poll_once(self, task_id, base_url):\n"
            "        return 'succeeded', 'https://cdn.example/v.mp4', None\n",
            encoding="utf-8",
        )
        try:
            with mock.patch.dict(os.environ, {"TOMO_I2V_PROVIDERS_DIR": str(plugin_dir)}, clear=False):
                self.assertEqual(i2v_providers.user_providers_dir(), plugin_dir)
                errors = i2v_providers.load_user_providers()
            self.assertEqual(errors, [])
            provider = i2v_providers.get_provider("my-vendor-test")
            self.assertEqual(provider.default_model, "flagship-1")
            self.assertEqual(i2v_providers.PROVIDER_PLUGINS["my-vendor-test"], str(plugin_dir / "my_vendor.py"))
        finally:
            i2v_providers.PROVIDERS.pop("my-vendor-test", None)
            i2v_providers.PROVIDER_PLUGINS.pop("my-vendor-test", None)
            i2v_providers.load_user_providers(self.tmp / "nonexistent")

    def test_user_plugin_error_is_reported_without_blocking_others(self) -> None:
        plugin_dir = self.tmp / "i2v-providers-bad"
        plugin_dir.mkdir()
        (plugin_dir / "01_bad.py").write_text("raise RuntimeError('boom')\n", encoding="utf-8")
        (plugin_dir / "02_good.py").write_text(
            "from i2v_providers import I2VProvider, register_provider\n"
            "@register_provider\n"
            "class GoodProvider(I2VProvider):\n"
            "    id = 'good-plugin-test'\n"
            "    default_model = 'm1'\n"
            "    def submit(self, req, base_url):\n"
            "        return 't1'\n"
            "    def poll_once(self, task_id, base_url):\n"
            "        return 'pending', None, None\n",
            encoding="utf-8",
        )
        try:
            errors = i2v_providers.load_user_providers(plugin_dir)
            self.assertEqual(len(errors), 1)
            self.assertEqual(errors[0]["file"], str(plugin_dir / "01_bad.py"))
            self.assertIn("boom", errors[0]["error"])
            self.assertEqual(i2v_providers.get_provider("good-plugin-test").default_model, "m1")
        finally:
            i2v_providers.PROVIDERS.pop("good-plugin-test", None)
            i2v_providers.PROVIDER_PLUGINS.pop("good-plugin-test", None)
            i2v_providers.load_user_providers(self.tmp / "nonexistent")

    def test_custom_provider_registration_interface(self) -> None:
        @i2v_providers.register_provider
        class _DummyCustomProvider(i2v_providers.I2VProvider):
            id = "dummy-custom-test"
            label = "Dummy Custom"
            env_keys = ("DUMMY_TEST_KEY",)
            default_base = "https://dummy.local"
            default_model = "dummy-v1"

            def submit(self, req, base_url):
                return "t1"

            def poll_once(self, task_id, base_url):
                return "succeeded", "https://dummy.local/out.mp4", None

        try:
            self.assertIsInstance(i2v_providers.get_provider("dummy-custom-test"), _DummyCustomProvider)
        finally:
            i2v_providers.PROVIDERS.pop("dummy-custom-test", None)

    def test_build_state_prompt_is_positive_only_and_within_limit(self) -> None:
        action = "gently stretches arms and smiles at the viewer"
        prompt = i2v.build_state_prompt("idle", action, "green")
        self.assertTrue(prompt.startswith("Static locked-off shot on a completely uniform, flat solid chroma-key green (#00FF00)"))
        self.assertIn("unlit, flat, motionless #00FF00 solid color", prompt)
        self.assertIn("fixed tripod", prompt)
        self.assertIn("full-body at the same size and distance", prompt)
        self.assertIn("same proportions, outfit, and art style", prompt)
        self.assertIn("Start and end in the exact pose", prompt)
        self.assertIn(action, prompt)
        lowered = prompt.lower()
        for phrase in ("zero scenery", "no zoom", "no pan", "shadowless", "avoid", "without", " no "):
            self.assertNotIn(phrase, lowered)

        blue_prompt = i2v.build_state_prompt("idle", action, "blue")
        self.assertIn("chroma-key blue (#0000FF)", blue_prompt)
        self.assertIn("unlit, flat, motionless #0000FF solid color", blue_prompt)
        self.assertNotIn("green", blue_prompt)
        self.assertLessEqual(len(prompt), i2v_providers.get_provider("veo").max_prompt_chars)

        failed_prompt = i2v.build_state_prompt("failed", "slumps down and sighs", "green", anchored=False)
        self.assertIn("Start in the exact pose", failed_prompt)
        self.assertNotIn("Start and end", failed_prompt)

    def test_build_state_prompt_requires_action_text(self) -> None:
        with self.assertRaises(ValueError):
            i2v.build_state_prompt("idle", "   ", "green")
        self.assertNotIn("props", i2v.DEFAULT_NEGATIVE_PROMPT)
        self.assertIn("close-up", i2v.DEFAULT_NEGATIVE_PROMPT)
        self.assertIn("zoom in", i2v.DEFAULT_NEGATIVE_PROMPT)
        self.assertIn("extra hands", i2v.DEFAULT_NEGATIVE_PROMPT)
        self.assertIn("extra fingers", i2v.DEFAULT_NEGATIVE_PROMPT)
        self.assertIn("cast shadow", i2v.DEFAULT_NEGATIVE_PROMPT)
        self.assertIn("color shift", i2v.DEFAULT_NEGATIVE_PROMPT)
        self.assertIn("background flicker", i2v.DEFAULT_NEGATIVE_PROMPT)
        self.assertIn("vignette", i2v.DEFAULT_NEGATIVE_PROMPT)
        self.assertIn("extra limbs", i2v.DEFAULT_NEGATIVE_PROMPT)
        self.assertIn("grabbing hand", i2v.DEFAULT_NEGATIVE_PROMPT)

    def test_state_family_and_base_frame_resolution(self) -> None:
        self.assertEqual(i2v.state_family("idle-2"), "idle")
        self.assertEqual(i2v.state_family("running-3"), "running")
        self.assertEqual(i2v.state_family("extra-tea"), "extra-tea")
        self.assertEqual(i2v.state_family("extra-tea-1"), "extra-tea")
        work = self.tmp / "work"
        (work / "bases").mkdir(parents=True)
        _make_transparent_sprite(work / "bases" / "dragging.png")
        _make_transparent_sprite(work / "bases" / "running-2.png")
        for state in ("idle", "idle-2", "poke", "poke-2", "waving", "failed", "failed-2"):
            self.assertEqual(i2v.resolve_base_frame(state, self.img_path, work), self.img_path)
        self.assertEqual(i2v.resolve_base_frame("dragging", self.img_path, work), work / "bases" / "dragging.png")
        self.assertEqual(i2v.resolve_base_frame("running-2", self.img_path, work), work / "bases" / "running-2.png")
        with self.assertRaises(FileNotFoundError):
            i2v.resolve_base_frame("running", self.img_path, work)
        with self.assertRaises(FileNotFoundError):
            i2v.resolve_base_frame("extra-tea", self.img_path, work)

    def test_run_one_state_dry_run_uses_own_base_and_last_frame_rules(self) -> None:
        work = self.tmp / "work"
        bases = work / "bases"
        bases.mkdir(parents=True)
        _make_transparent_sprite(bases / "dragging.png")
        prompts = {"dragging": "dangles and sways in the air", "failed": "slumps down sadly", "idle": "breathes"}
        provider = i2v_providers.get_provider("veo")
        args = mock.Mock(
            force=False,
            skip_convert=False,
            bg="green",
            margin=0.08,
            style_notes="",
            model=None,
            negative_prompt=i2v.DEFAULT_NEGATIVE_PROMPT,
            dry_run=True,
        )
        dragging = i2v._run_one_state(
            "dragging",
            provider=provider,
            canonical_base=self.img_path,
            work_dir=work,
            args=args,
            custom_prompts=prompts,
        )
        self.assertTrue(dragging["loopFrame"])
        self.assertEqual(dragging["baseFrame"], str(bases / "dragging.png"))
        failed = i2v._run_one_state(
            "failed",
            provider=provider,
            canonical_base=self.img_path,
            work_dir=work,
            args=args,
            custom_prompts=prompts,
        )
        self.assertFalse(failed["loopFrame"])
        self.assertEqual(failed["baseFrame"], str(self.img_path))
        self.assertIn("Start in the exact pose", failed["prompt"])
        with self.assertRaises(ValueError):
            i2v._run_one_state(
                "running",
                provider=provider,
                canonical_base=self.img_path,
                work_dir=work,
                args=args,
                custom_prompts=prompts,
            )

    def test_sheet_composes_base_frames_with_action_text(self) -> None:
        work = self.tmp / "sheet-work"
        (work / "bases").mkdir(parents=True)
        _make_transparent_sprite(work / "canonical-base.png")
        _make_transparent_sprite(work / "bases" / "dragging.png")
        (work / "prompts.json").write_text(
            json.dumps({"idle": "calm breathing", "dragging": "dangles in the air"}, ensure_ascii=False),
            encoding="utf-8",
        )
        i2v.cmd_sheet(mock.Mock(work=str(work), base=None, prompt_file=None, out=None))
        out = work / "bases" / "contact-sheet.png"
        self.assertTrue(out.is_file())
        with Image.open(out) as im:
            self.assertGreater(im.width, 0)
            self.assertGreater(im.height, 0)

    def test_clamp_negative_prompt_trims_at_comma_boundary(self) -> None:
        text = "alpha, beta, gamma, delta"
        out = i2v.clamp_negative_prompt(text, len("alpha, beta, gam"))
        self.assertEqual(out, "alpha, beta")
        self.assertEqual(i2v.clamp_negative_prompt("  alpha ,  beta  ", 100), "alpha , beta")
        self.assertEqual(i2v.clamp_negative_prompt(text, 0), text)

    def test_progressive_state_selection_never_batches_without_flag(self) -> None:
        work = self.tmp / "work"
        (work / "states").mkdir(parents=True)
        self.assertEqual(
            i2v.select_target_states(states_arg=None, run_all=False, work_dir=work, skip_convert=False),
            (["idle"], "idle_preview"),
        )
        (work / "states" / "idle.webm").write_bytes(b"stub")
        self.assertEqual(
            i2v.select_target_states(states_arg=None, run_all=False, work_dir=work, skip_convert=False),
            (["idle"], "idle_ready"),
        )
        self.assertEqual(
            i2v.select_target_states(states_arg=None, run_all=True, work_dir=work, skip_convert=False),
            (list(webm_pet.WEBM_CORE_STATES), "all"),
        )

    def test_webm_pet_blue_bg_and_crop_12x13_if_ffmpeg_available(self) -> None:
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            self.skipTest("ffmpeg 未安装")
        # 先构造一张 9:16 蓝底人物图，再用 ffmpeg 转成 0.5s 测试 mp4，走 webm_pet convert 闭环验证
        canvas = self.tmp / "blue-9x16.png"
        i2v.prepare_i2v_canvas(self.img_path, canvas, bg="blue", margin=0.08, target_aspect="9:16")
        raw_mp4 = self.tmp / "raw-blue.mp4"
        subprocess.run(
            [ffmpeg, "-y", "-loop", "1", "-t", "0.5", "-i", str(canvas), "-r", "24", "-pix_fmt", "yuv420p", str(raw_mp4)],
            check=True,
            capture_output=True,
        )
        out_webm = self.tmp / "idle.webm"
        webm_pet.cmd_convert(
            mock.Mock(
                input=str(raw_mp4),
                out=str(out_webm),
                bg="blue",
                chroma="0x00FF00",
                similarity=0.14,
                blend=0.04,
                width=384,
                height=416,
                fps=24,
                bitrate="450k",
                crf=28,
                duration=None,
                crop_12x13=True,
                already_transparent=False,
            )
        )
        probed = webm_pet.probe_webm_file(out_webm)
        self.assertEqual(probed["codec"], "V_VP9")
        self.assertEqual(probed["alpha_mode"], 1)
        self.assertEqual((probed["width"], probed["height"]), (384, 416))
        # 背景 alpha 必须是真正的 0；残留 1~3 会被白色描边和命中检测当成剪影
        first_frame = subprocess.run(
            [ffmpeg, "-v", "error", "-c:v", "libvpx-vp9", "-i", str(out_webm), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
            check=True,
            capture_output=True,
        ).stdout
        self.assertEqual(first_frame[3], 0)


if __name__ == "__main__":
    unittest.main()
