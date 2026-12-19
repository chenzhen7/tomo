#!/usr/bin/env python3
"""i2v_providers.py — 图生视频（I2V）可插拔后端接口与官方 API 适配器（零第三方依赖）。

内置 4 家官方接口：
  - minimax : MiniMax 海螺视频（MINIMAX_API_KEY，兼容 MINIMAX_BASE_URL）
  - wan     : 阿里云百炼 通义万相（DASHSCOPE_API_KEY，兼容 DASHSCOPE_BASE_URL）
  - kling   : 可灵 Kling 官方接口（KLING_ACCESS_KEY + KLING_SECRET_KEY 或 KLING_API_KEY）
  - veo     : Google Gemini Veo（GEMINI_API_KEY，兼容 GEMINI_BASE_URL）

扩展新后端只需继承 `I2VProvider` 并用 `@register_provider` 注册：
  1. 声明类属性（id / label / env_keys / default_model / default_base / ...）
  2. 实现 `submit(req, base_url) -> task_id` 与 `poll_once(task_id, base_url) -> (state, ref, err)`
  3. 若下载链接需二次换取或鉴权头，覆盖 `resolve_download(ref, base_url)`

本文件随 tomo 更新会被整目录覆盖：自定义厂商请写成插件文件放进用户插件目录
（默认 `~/.tomo/i2v-providers/*.py`，可用 `TOMO_I2V_PROVIDERS_DIR` 指定），启动时自动加载。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import importlib.util
import json
import mimetypes
import os
import shutil
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple, Type

DEFAULT_POLL_INTERVAL = 5.0
DEFAULT_POLL_TIMEOUT = 600.0
HTTP_TIMEOUT = 90
DOWNLOAD_TIMEOUT = 180

PROXY_ENV_KEYS = (
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
)


def _quote(value: Any) -> str:
    return urllib.parse.quote(str(value), safe="")


# ---------------------------------------------------------------- 代理与 HTTP（与 tts.py 同源）


def proxy_status(base_url: str) -> Tuple[Optional[str], Optional[str]]:
    """探测该 base_url 实际生效的代理地址与来源（纯字符串匹配 NO_PROXY，避免阻塞 DNS）。"""
    parsed = urllib.parse.urlparse(base_url)
    host = (parsed.hostname or "").lower()
    scheme = parsed.scheme or "https"
    no_proxy = os.environ.get("NO_PROXY") or os.environ.get("no_proxy") or ""
    if host and any(
        token.strip() == "*"
        or (
            token.strip()
            and (host == token.strip().lstrip(".").lower() or host.endswith("." + token.strip().lstrip(".").lower()))
        )
        for token in no_proxy.split(",")
    ):
        return None, "命中 NO_PROXY（直连）"

    proxies = urllib.request.getproxies()
    target = proxies.get(scheme) or proxies.get("all")
    if not target:
        return None, None

    env_hits = [k for k in PROXY_ENV_KEYS if os.environ.get(k)]
    source = (
        f"环境变量 {'/'.join(env_hits)}" if env_hits else "系统代理（Windows Internet 设置）"
    )
    return target, source


def _brief(obj: Any, limit: int = 360) -> str:
    text = obj if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False)
    return text if len(text) <= limit else text[:limit] + "…"


def _format_url_error(err: urllib.error.URLError, url: str) -> str:
    proxy, source = proxy_status(url)
    proxy_note = f"当前代理：{proxy}（{source}）" if proxy else "当前直连（未检测到代理）"
    return f"网络请求失败（{err.reason}）[{proxy_note}]：{url}"


def http_json(
    method: str,
    url: str,
    *,
    headers: Optional[Dict[str, str]] = None,
    payload: Optional[Dict[str, Any]] = None,
    timeout: int = HTTP_TIMEOUT,
) -> Dict[str, Any]:
    """发送 JSON HTTP 请求并解析 JSON 响应；非 2xx 或连接失败抛出带细节的 RuntimeError。"""
    req_headers = {"Accept": "application/json", **(headers or {})}
    data: Optional[bytes] = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")

    req = urllib.request.Request(url, data=data, headers=req_headers, method=method.upper())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {err.code} {url}：{_brief(body)}") from None
    except (urllib.error.URLError, socket.timeout, OSError) as err:
        if isinstance(err, urllib.error.URLError):
            raise RuntimeError(_format_url_error(err, url)) from None
        raise RuntimeError(f"请求超时或网络异常：{err}（{url}）") from None

    try:
        parsed = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError:
        raise RuntimeError(f"响应不是合法 JSON（{url}）：{_brief(raw)}") from None
    if not isinstance(parsed, dict):
        raise RuntimeError(f"响应 JSON 顶层不是对象（{url}）：{_brief(parsed)}")
    return parsed


def http_download(
    url: str,
    out_path: Path,
    *,
    headers: Optional[Dict[str, str]] = None,
    timeout: int = DOWNLOAD_TIMEOUT,
) -> None:
    """流式下载视频到临时文件后原子替换目标文件，不留下损坏半成品。"""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(out_path.suffix + ".part")
    req = urllib.request.Request(url, headers=headers or {}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp, tmp_path.open("wb") as fp:
            shutil.copyfileobj(resp, fp)
        if tmp_path.stat().st_size == 0:
            raise RuntimeError(f"下载到的视频为空文件：{url}")
        tmp_path.replace(out_path)
    except urllib.error.HTTPError as err:
        tmp_path.unlink(missing_ok=True)
        body = err.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"下载视频失败 HTTP {err.code}（{url}）：{_brief(body)}") from None
    except (urllib.error.URLError, socket.timeout, OSError) as err:
        tmp_path.unlink(missing_ok=True)
        if isinstance(err, urllib.error.URLError):
            raise RuntimeError(_format_url_error(err, url)) from None
        raise RuntimeError(f"下载视频异常：{err}（{url}）") from None
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def encode_image_base64(image_path: Path) -> Tuple[str, str, str]:
    """读取图片返回 `(raw_base64, mime_type, data_uri)`。"""
    raw = image_path.read_bytes()
    mime, _ = mimetypes.guess_type(str(image_path))
    if not mime or not mime.startswith("image/"):
        mime = "image/png"
    b64 = base64.b64encode(raw).decode("ascii")
    return b64, mime, f"data:{mime};base64,{b64}"


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def sign_hs256_jwt(access_key: str, secret_key: str, *, ttl_sec: int = 1800) -> str:
    """用 Python 标准库生成 HS256 JWT（免去第三方 PyJWT 依赖）。"""
    now = int(time.time())
    header = _b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8"))
    payload = _b64url(
        json.dumps(
            {"iss": access_key, "exp": now + ttl_sec, "nbf": now - 5},
            separators=(",", ":"),
        ).encode("utf-8")
    )
    signing_input = f"{header}.{payload}".encode("ascii")
    sig = hmac.new(secret_key.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{header}.{payload}.{_b64url(sig)}"


# ---------------------------------------------------------------- 统一接口契约


@dataclass(frozen=True)
class I2VRequest:
    prompt: str
    image_path: Path
    last_frame_path: Optional[Path] = None
    negative_prompt: str = ""
    duration: Optional[int] = None
    resolution: Optional[str] = None
    aspect_ratio: Optional[str] = None
    model: Optional[str] = None
    base_url: Optional[str] = None
    extra: Dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class I2VResult:
    provider: str
    model: str
    task_id: str
    video_path: Path
    remote_url: Optional[str] = None


def _join_endpoint(base_url: str, route: str, *, strip_prefix: str = "") -> str:
    """拼接中转或官方 Base URL 与接口路径，容忍用户顺手带上末尾版本号（如 /v1 或 /api/v1）。"""
    cleaned = base_url.rstrip("/")
    if strip_prefix and cleaned.endswith(strip_prefix):
        cleaned = cleaned[: -len(strip_prefix)].rstrip("/")
    return f"{cleaned}{route}"


def _strip_api_suffix(base_url: str, suffixes: Tuple[str, ...]) -> str:
    cleaned = base_url.rstrip("/")
    for suffix in suffixes:
        if cleaned.endswith(suffix):
            return cleaned[: -len(suffix)].rstrip("/")
    return cleaned


def _ensure_veo_base(base_url: str) -> str:
    """若中转只填了主机根域名（无路径），自动补 `/v1beta`；已带 `/v1beta`、`/v1` 或自定义前缀则保留原样。"""
    cleaned = base_url.rstrip("/")
    parsed = urllib.parse.urlparse(cleaned)
    if parsed.path in ("", "/"):
        return f"{cleaned}/v1beta"
    return cleaned


COMMON_BASE_ENVS: Tuple[str, ...] = ("I2V_BASE_URL", "TOMO_I2V_BASE_URL")


class I2VProvider(ABC):
    """图生视频后端统一抽象基类。"""

    id: str = ""
    label: str = ""
    env_keys: Tuple[str, ...] = ()
    base_env: str = ""
    default_base: str = ""
    default_model: str = ""
    default_duration: int = 5
    default_resolution: str = "720P"
    preferred_canvas_aspect: str = "12:13"  # 若后端只支持特定画幅（如 9:16），覆盖此值
    supports_last_frame: bool = False
    supports_negative_prompt: bool = False
    max_prompt_chars: int = 1500
    max_negative_prompt_chars: int = 500
    key_hint: str = ""
    notes: str = ""

    def resolve_base_url(self, override: Optional[str] = None) -> str:
        """优先级：--base-url > 厂商专属 *_BASE_URL > 通用中转 I2V_BASE_URL / TOMO_I2V_BASE_URL > 官方默认。"""
        candidates = [
            override or "",
            os.environ.get(self.base_env, "") if self.base_env else "",
            *(os.environ.get(k, "") for k in COMMON_BASE_ENVS),
            self.default_base,
        ]
        for raw in candidates:
            if raw and raw.strip():
                return raw.strip().rstrip("/")
        return self.default_base.rstrip("/")

    def resolve_model(self, req: I2VRequest) -> str:
        return req.model or self.default_model

    def supports_last_frame_for(self, model: Optional[str] = None) -> bool:
        return self.supports_last_frame

    def supports_negative_prompt_for(self, model: Optional[str] = None) -> bool:
        return self.supports_negative_prompt

    def missing_env(self) -> List[str]:
        return [k for k in self.env_keys if not os.environ.get(k, "").strip()]

    def is_configured(self) -> bool:
        return len(self.missing_env()) == 0

    def descriptor(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "configured": self.is_configured(),
            "envKeys": list(self.env_keys),
            "missingEnv": self.missing_env(),
            "baseEnv": self.base_env,
            "commonBaseEnvs": list(COMMON_BASE_ENVS),
            "baseUrl": self.resolve_base_url(),
            "defaultModel": self.default_model,
            "defaultDuration": self.default_duration,
            "defaultResolution": self.default_resolution,
            "supportsLastFrame": self.supports_last_frame,
            "supportsNegativePrompt": self.supports_negative_prompt_for(self.default_model),
            "keyHint": self.key_hint,
            "notes": self.notes,
        }

    @abstractmethod
    def submit(self, req: I2VRequest, base_url: str) -> str:
        """提交异步任务并返回 task_id / operation_name。"""

    @abstractmethod
    def poll_once(self, task_id: str, base_url: str) -> Tuple[str, Optional[str], Optional[str]]:
        """查询一次任务状态，返回 `(state, video_ref, error_message)`；state ∈ {'pending','succeeded','failed'}。"""

    def poll_once_for(self, task_id: str, base_url: str, model: str) -> Tuple[str, Optional[str], Optional[str]]:
        """按提交时的模型分派到对应协议的查询实现，默认复用 `poll_once`。"""
        return self.poll_once(task_id, base_url)

    def resolve_download(self, ref: str, base_url: str) -> Tuple[str, Dict[str, str]]:
        """将 `poll_once` 返回的 ref 转成 `(download_url, extra_headers)`。"""
        return ref, {}

    def generate(
        self,
        req: I2VRequest,
        out_path: Path,
        *,
        poll_interval: float = DEFAULT_POLL_INTERVAL,
        timeout_sec: float = DEFAULT_POLL_TIMEOUT,
        progress_cb: Optional[Callable[[str], None]] = None,
    ) -> I2VResult:
        if not self.is_configured():
            missing = " / ".join(self.missing_env())
            raise RuntimeError(f"[{self.id}] 缺少环境变量 {missing}（获取地址：{self.key_hint}）")

        base_url = self.resolve_base_url(req.base_url)
        model = self.resolve_model(req)
        task_id = self.submit(req, base_url)
        if progress_cb:
            progress_cb(f"[{self.id}] 已提交任务 {task_id}（model={model}）")

        deadline = time.monotonic() + timeout_sec
        consecutive_net_err = 0
        ref: Optional[str] = None

        while time.monotonic() < deadline:
            try:
                state, candidate_ref, err_msg = self.poll_once_for(task_id, base_url, model)
                consecutive_net_err = 0
            except RuntimeError as exc:
                # 轮询期间偶发网络抖动允许最多连续重试 3 次，HTTP 4xx/业务错直接退出
                consecutive_net_err += 1
                if "HTTP 4" in str(exc) or consecutive_net_err >= 3:
                    raise
                if progress_cb:
                    progress_cb(f"[{self.id}] 轮询遇瞬时波动（第 {consecutive_net_err} 次），重试中：{exc}")
                time.sleep(poll_interval)
                continue

            if state == "succeeded":
                if not candidate_ref:
                    raise RuntimeError(f"[{self.id}] 任务 {task_id} 完成但未返回视频地址")
                ref = candidate_ref
                break
            if state == "failed":
                raise RuntimeError(f"[{self.id}] 任务 {task_id} 生成失败：{err_msg or '未知错误'}")

            time.sleep(poll_interval)

        if ref is None:
            raise RuntimeError(f"[{self.id}] 任务 {task_id} 轮询超过 {int(timeout_sec)} 秒未完成")

        download_url, dl_headers = self.resolve_download(ref, base_url)
        if progress_cb:
            progress_cb(f"[{self.id}] 任务 {task_id} 完成，正在下载视频…")
        http_download(download_url, out_path, headers=dl_headers)
        return I2VResult(
            provider=self.id,
            model=model,
            task_id=task_id,
            video_path=out_path,
            remote_url=download_url,
        )


PROVIDERS: Dict[str, Type[I2VProvider]] = {}
PROVIDER_PLUGINS: Dict[str, str] = {}
PLUGIN_ERRORS: List[Dict[str, str]] = []
PLUGIN_DIR_ENV = "TOMO_I2V_PROVIDERS_DIR"
_ACTIVE_PLUGIN_FILE: Optional[str] = None


def register_provider(cls: Type[I2VProvider]) -> Type[I2VProvider]:
    if not cls.id:
        raise ValueError(f"{cls.__name__} 缺少 id")
    PROVIDERS[cls.id] = cls
    if _ACTIVE_PLUGIN_FILE:
        PROVIDER_PLUGINS[cls.id] = _ACTIVE_PLUGIN_FILE
    else:
        PROVIDER_PLUGINS.pop(cls.id, None)
    return cls


def user_providers_dir() -> Path:
    """用户级插件目录：默认 `~/.tomo/i2v-providers`，位于内置 skill 目录之外，不随 tomo 更新被覆盖。"""
    override = os.environ.get(PLUGIN_DIR_ENV, "").strip()
    return Path(override).expanduser() if override else Path.home() / ".tomo" / "i2v-providers"


def load_user_providers(directory: Optional[Path] = None) -> List[Dict[str, str]]:
    """加载用户插件目录下全部 `*.py` 后端；同名 id 覆盖内置后端，坏插件不影响其余插件加载。"""
    global _ACTIVE_PLUGIN_FILE
    target = Path(directory) if directory is not None else user_providers_dir()
    PLUGIN_ERRORS.clear()
    if not target.is_dir():
        return []
    for file in sorted(target.glob("*.py")):
        digest = hashlib.sha1(str(file.resolve()).encode("utf-8")).hexdigest()[:10]
        module_name = f"tomo_i2v_plugin_{digest}"
        try:
            spec = importlib.util.spec_from_file_location(module_name, file)
            if spec is None or spec.loader is None:
                raise RuntimeError("无法创建模块加载器")
            module = importlib.util.module_from_spec(spec)
            _ACTIVE_PLUGIN_FILE = str(file)
            spec.loader.exec_module(module)
        except Exception as exc:  # noqa: BLE001 — 坏插件需可见地报告，但不阻断其余后端
            msg = f"{type(exc).__name__}: {exc}"
            PLUGIN_ERRORS.append({"file": str(file), "error": msg})
            print(f"[i2v] 用户插件加载失败 {file}：{msg}", file=sys.stderr)
        finally:
            _ACTIVE_PLUGIN_FILE = None
    return list(PLUGIN_ERRORS)


def get_provider(provider_id: str) -> I2VProvider:
    key = provider_id.strip().lower()
    cls = PROVIDERS.get(key)
    if not cls:
        supported = ", ".join(sorted(PROVIDERS))
        raise ValueError(f"未知图生视频后端：{provider_id!r}（支持：{supported}）")
    return cls()


def list_providers() -> List[I2VProvider]:
    return [cls() for cls in PROVIDERS.values()]


def detect_providers() -> List[I2VProvider]:
    return [p for p in list_providers() if p.is_configured()]


# ---------------------------------------------------------------- 1. MiniMax 海螺


@register_provider
class MiniMaxI2VProvider(I2VProvider):
    id = "minimax"
    label = "MiniMax 海螺（Hailuo）"
    env_keys = ("MINIMAX_API_KEY",)
    base_env = "MINIMAX_BASE_URL"
    default_base = "https://api.minimaxi.com"
    default_model = "MiniMax-H3"
    default_duration = 6
    default_resolution = "768P"
    preferred_canvas_aspect = "12:13"
    supports_last_frame = True
    key_hint = "https://platform.minimaxi.com（账户管理 → 接口密钥；海外密钥设 MINIMAX_BASE_URL=https://api.minimax.io）"
    notes = "默认使用当前旗舰 MiniMax-H3（v2 接口，768P/2K、4–15 秒，支持首尾帧闭环）；可用 --model 切到 MiniMax-Hailuo-2.3 等旧模型（走 v1 接口）。"

    def _headers(self) -> Dict[str, str]:
        return {"Authorization": f"Bearer {os.environ['MINIMAX_API_KEY'].strip()}"}

    @staticmethod
    def _uses_v2(model: str) -> bool:
        return model.strip().lower().startswith("minimax-h3")

    @staticmethod
    def _check_base_resp(data: Dict[str, Any], ctx: str) -> None:
        resp = data.get("base_resp")
        if isinstance(resp, dict):
            code = resp.get("status_code")
            if code not in (None, 0):
                raise RuntimeError(f"[minimax] {ctx}失败（{code}）：{resp.get('status_msg') or _brief(data)}")

    def _submit_v2(self, req: I2VRequest, base_url: str, model: str) -> str:
        _, _, data_uri = encode_image_base64(req.image_path)
        content: List[Dict[str, Any]] = [
            {"type": "text", "text": req.prompt},
            {"type": "image_url", "image_url": {"url": data_uri}, "role": "first_frame"},
        ]
        if req.last_frame_path:
            _, _, last_uri = encode_image_base64(req.last_frame_path)
            content.append({"type": "image_url", "image_url": {"url": last_uri}, "role": "last_frame"})
        body: Dict[str, Any] = {
            "model": model,
            "content": content,
            "resolution": req.resolution or self.default_resolution,
            "duration": int(req.duration or self.default_duration),
            "ratio": "adaptive",
            "generate_audio": False,
        }
        url = f"{_strip_api_suffix(base_url, ('/v1', '/v2'))}/v2/video_generation"
        data = http_json("POST", url, headers=self._headers(), payload=body)
        task_id = data.get("task_id")
        if not task_id:
            raise RuntimeError(f"[minimax] 未返回 task_id：{_brief(data)}")
        return str(task_id)

    def _submit_v1(self, req: I2VRequest, base_url: str, model: str) -> str:
        _, _, data_uri = encode_image_base64(req.image_path)
        body: Dict[str, Any] = {
            "model": model,
            "prompt": req.prompt,
            "first_frame_image": data_uri,
            "duration": int(req.duration or self.default_duration),
            "resolution": req.resolution or self.default_resolution,
            "prompt_optimizer": bool(req.extra.get("prompt_optimizer", False)),
        }
        if req.last_frame_path:
            _, _, last_uri = encode_image_base64(req.last_frame_path)
            body["last_frame_image"] = last_uri
        data = http_json(
            "POST",
            _join_endpoint(base_url, "/v1/video_generation", strip_prefix="/v1"),
            headers=self._headers(),
            payload=body,
        )
        self._check_base_resp(data, "提交视频任务")
        task_id = data.get("task_id")
        if not task_id:
            raise RuntimeError(f"[minimax] 未返回 task_id：{_brief(data)}")
        return str(task_id)

    def submit(self, req: I2VRequest, base_url: str) -> str:
        model = self.resolve_model(req)
        if self._uses_v2(model):
            return self._submit_v2(req, base_url, model)
        return self._submit_v1(req, base_url, model)

    def poll_once(self, task_id: str, base_url: str) -> Tuple[str, Optional[str], Optional[str]]:
        url = _join_endpoint(base_url, f"/v1/query/video_generation?task_id={_quote(task_id)}", strip_prefix="/v1")
        data = http_json("GET", url, headers=self._headers())
        self._check_base_resp(data, "查询任务")
        status = str(data.get("status") or "")
        if status == "Success":
            file_id = data.get("file_id")
            return "succeeded", str(file_id) if file_id else None, None
        if status == "Fail":
            msg = ((data.get("base_resp") or {}).get("status_msg")) or _brief(data)
            return "failed", None, str(msg)
        return "pending", None, None

    def poll_once_for(self, task_id: str, base_url: str, model: str) -> Tuple[str, Optional[str], Optional[str]]:
        if not self._uses_v2(model):
            return self.poll_once(task_id, base_url)
        url = f"{_strip_api_suffix(base_url, ('/v1', '/v2'))}/v2/query/video_generation/{_quote(task_id)}"
        data = http_json("GET", url, headers=self._headers())
        task = data.get("task") if isinstance(data.get("task"), dict) else data
        status = str(task.get("status") or "").lower()
        if status == "succeeded":
            content = task.get("content") if isinstance(task.get("content"), dict) else {}
            video_url = content.get("url")
            return "succeeded", str(video_url) if video_url else None, None
        if status in ("failed", "cancelled"):
            err = task.get("error") if isinstance(task.get("error"), dict) else {}
            msg = err.get("message") or err.get("code") or task.get("message") or _brief(data)
            return "failed", None, str(msg)
        return "pending", None, None

    def resolve_download(self, ref: str, base_url: str) -> Tuple[str, Dict[str, str]]:
        if ref.startswith(("http://", "https://")):
            return ref, {}
        url = _join_endpoint(base_url, f"/v1/files/retrieve?file_id={_quote(ref)}", strip_prefix="/v1")
        data = http_json("GET", url, headers=self._headers())
        self._check_base_resp(data, "取回视频文件")
        file_obj = data.get("file") if isinstance(data.get("file"), dict) else {}
        download_url = file_obj.get("download_url")
        if not download_url:
            raise RuntimeError(f"[minimax] 文件 {ref} 缺少 download_url：{_brief(data)}")
        return str(download_url), {}


# ---------------------------------------------------------------- 2. 阿里云百炼 通义万相（Wan）


@register_provider
class WanI2VProvider(I2VProvider):
    id = "wan"
    label = "阿里云百炼 通义万相（Wan）"
    env_keys = ("DASHSCOPE_API_KEY",)
    base_env = "DASHSCOPE_BASE_URL"
    default_base = "https://dashscope.aliyuncs.com"
    default_model = "wan3.0-video"
    default_duration = 5
    default_resolution = "720P"
    preferred_canvas_aspect = "12:13"
    supports_last_frame = True
    key_hint = "https://bailian.console.aliyun.com（API-KEY 管理）"
    notes = "默认使用当前旗舰 wan3.0-video（新协议 media：480P/720P/1080P、2–30 秒、支持首尾帧）；可用 --model 切到 wan2.7-i2v-2026-04-25、wan2.6-i2v、wan2.6-i2v-flash 等；业务空间专属域名用 DASHSCOPE_BASE_URL 指定。"

    def _headers(self, *, async_submit: bool = False) -> Dict[str, str]:
        h = {"Authorization": f"Bearer {os.environ['DASHSCOPE_API_KEY'].strip()}"}
        if async_submit:
            h["X-DashScope-Async"] = "enable"
        return h

    @staticmethod
    def _uses_media_protocol(model: str) -> bool:
        m = model.strip().lower()
        return m.startswith("wan3.") or m.startswith("wan2.7")

    def supports_last_frame_for(self, model: Optional[str] = None) -> bool:
        resolved = (model or self.default_model).strip()
        if self._uses_media_protocol(resolved):
            return True
        return "kf2v" in resolved.lower()

    def supports_negative_prompt_for(self, model: Optional[str] = None) -> bool:
        # wan2.7 支持 negative_prompt；wan2.6 系列旧协议支持；wan3.0 与更早的 2.2/2.5 无该字段
        resolved = (model or self.default_model).strip().lower()
        if resolved.startswith("wan2.7"):
            return True
        if self._uses_media_protocol(resolved):
            return False
        return resolved.startswith("wan2.6")

    def _build_media_input(self, req: I2VRequest, model: str) -> Dict[str, Any]:
        _, _, data_uri = encode_image_base64(req.image_path)
        media: List[Dict[str, Any]] = [{"type": "first_frame", "url": data_uri}]
        if req.last_frame_path:
            _, _, last_uri = encode_image_base64(req.last_frame_path)
            media.append({"type": "last_frame", "url": last_uri})
        input_obj: Dict[str, Any] = {"prompt": req.prompt, "media": media}
        if req.negative_prompt and self.supports_negative_prompt_for(model):
            input_obj["negative_prompt"] = req.negative_prompt
        return input_obj

    def _build_legacy_input(self, req: I2VRequest, model: str) -> Dict[str, Any]:
        _, _, data_uri = encode_image_base64(req.image_path)
        input_obj: Dict[str, Any] = {"prompt": req.prompt}
        if req.negative_prompt and self.supports_negative_prompt_for(model):
            input_obj["negative_prompt"] = req.negative_prompt
        if "kf2v" in model.lower() and req.last_frame_path:
            _, _, last_uri = encode_image_base64(req.last_frame_path)
            input_obj["first_frame_url"] = data_uri
            input_obj["last_frame_url"] = last_uri
        else:
            input_obj["img_url"] = data_uri
        return input_obj

    def submit(self, req: I2VRequest, base_url: str) -> str:
        model = self.resolve_model(req)
        parameters: Dict[str, Any] = {
            "resolution": req.resolution or self.default_resolution,
            "duration": int(req.duration or self.default_duration),
            "prompt_extend": bool(req.extra.get("prompt_extend", False)),
        }
        if self._uses_media_protocol(model):
            input_obj = self._build_media_input(req, model)
            parameters["ratio"] = req.aspect_ratio or "adaptive"
        else:
            input_obj = self._build_legacy_input(req, model)

        body: Dict[str, Any] = {
            "model": model,
            "input": input_obj,
            "parameters": parameters,
        }
        data = http_json(
            "POST",
            _join_endpoint(base_url, "/api/v1/services/aigc/video-generation/video-synthesis", strip_prefix="/api/v1"),
            headers=self._headers(async_submit=True),
            payload=body,
        )
        out = data.get("output") if isinstance(data.get("output"), dict) else {}
        task_id = out.get("task_id")
        if not task_id:
            raise RuntimeError(f"[wan] 提交任务未返回 output.task_id：{_brief(data)}")
        return str(task_id)

    def poll_once(self, task_id: str, base_url: str) -> Tuple[str, Optional[str], Optional[str]]:
        url = _join_endpoint(base_url, f"/api/v1/tasks/{_quote(task_id)}", strip_prefix="/api/v1")
        data = http_json("GET", url, headers=self._headers(async_submit=False))
        out = data.get("output") if isinstance(data.get("output"), dict) else {}
        status = str(out.get("task_status") or "").upper()
        if status == "SUCCEEDED":
            video_url = out.get("video_url")
            return "succeeded", str(video_url) if video_url else None, None
        if status in ("FAILED", "CANCELED"):
            msg = out.get("message") or out.get("code") or data.get("message") or _brief(data)
            return "failed", None, str(msg)
        return "pending", None, None


# ---------------------------------------------------------------- 3. 可灵 Kling


@register_provider
class KlingI2VProvider(I2VProvider):
    id = "kling"
    label = "可灵（Kling AI）"
    env_keys = ("KLING_ACCESS_KEY", "KLING_SECRET_KEY")
    base_env = "KLING_BASE_URL"
    default_base = "https://api-beijing.klingai.com"
    default_model = "kling-4.0"
    default_duration = 5
    default_resolution = "1080p"
    preferred_canvas_aspect = "12:13"
    supports_last_frame = True
    key_hint = "https://app.klingai.com/cn/dev（开发者控制台 → API 密钥，填 KLING_ACCESS_KEY 与 KLING_SECRET_KEY；若用单 Token 网关也可设 KLING_API_KEY）"
    notes = "默认使用当前旗舰 kling-4.0（新协议，720p/1080p/4k、3–30 秒、支持首尾帧）；可用 --model 切到 kling-4.0-flash（仅首帧、720p）、kling-2.6 或旧版 kling-v2-6；新协议 --resolution 取 480p/720p/1080p/4k，旧协议为 std/pro。"

    def missing_env(self) -> List[str]:
        if os.environ.get("KLING_API_KEY", "").strip():
            return []
        return super().missing_env()

    def _headers(self) -> Dict[str, str]:
        direct = os.environ.get("KLING_API_KEY", "").strip()
        token = direct or sign_hs256_jwt(
            os.environ["KLING_ACCESS_KEY"].strip(),
            os.environ["KLING_SECRET_KEY"].strip(),
        )
        return {"Authorization": f"Bearer {token}"}

    @staticmethod
    def _uses_legacy_api(model: str) -> bool:
        m = model.strip().lower()
        if m.startswith(("kling-4", "kling-3", "kling-2.6", "kling-v3", "kling-video-o1")):
            return False
        return True

    def supports_negative_prompt_for(self, model: Optional[str] = None) -> bool:
        resolved = (model or self.default_model).strip()
        return self._uses_legacy_api(resolved)

    def _normalize_v2_resolution(self, resolution: Optional[str], model: str) -> str:
        raw = (resolution or "").strip().lower()
        raw = {"std": "720p", "pro": "1080p"}.get(raw, raw)
        if not raw:
            return "720p" if "flash" in model.lower() else self.default_resolution
        if raw in ("480p", "720p", "1080p", "4k"):
            return raw
        raise ValueError(
            f"[kling] 新协议模型 {model} 的 --resolution 仅支持 480p / 720p / 1080p / 4k（收到：{resolution}）"
        )

    def _submit_v2(self, req: I2VRequest, base_url: str, model: str) -> str:
        _, _, first_uri = encode_image_base64(req.image_path)
        contents: List[Dict[str, Any]] = [
            {"type": "prompt", "text": req.prompt},
            {"type": "first_frame", "url": first_uri},
        ]
        if req.last_frame_path:
            _, _, last_uri = encode_image_base64(req.last_frame_path)
            contents.append({"type": "last_frame", "url": last_uri})

        body: Dict[str, Any] = {
            "contents": contents,
            "settings": {
                "resolution": self._normalize_v2_resolution(req.resolution, model),
                "duration": int(req.duration or self.default_duration),
            },
        }
        base = _strip_api_suffix(base_url, ("/v1",))
        data = http_json(
            "POST",
            f"{base}/image-to-video/{_quote(model)}",
            headers=self._headers(),
            payload=body,
        )
        if data.get("code") not in (None, 0):
            raise RuntimeError(f"[kling] 提交任务失败（{data.get('code')}）：{data.get('message') or _brief(data)}")
        task_id = (data.get("data") or {}).get("id")
        if not task_id:
            raise RuntimeError(f"[kling] 未返回 data.id：{_brief(data)}")
        return str(task_id)

    @staticmethod
    def _normalize_legacy_resolution(resolution: Optional[str]) -> str:
        raw = (resolution or "").strip().lower()
        if not raw:
            return "pro"
        mapping = {"pro": "pro", "1080p": "pro", "4k": "pro", "std": "std", "720p": "std", "480p": "std"}
        if raw in mapping:
            return mapping[raw]
        raise ValueError(f"[kling] 旧协议模型的 --resolution 仅支持 std / pro（收到：{resolution}）")

    def _submit_legacy(self, req: I2VRequest, base_url: str, model: str) -> str:
        # 可灵旧协议规范：image / image_tail 只传裸 base64，不带 data:image/...;base64, 前缀
        raw_b64, _, _ = encode_image_base64(req.image_path)
        body: Dict[str, Any] = {
            "model_name": model,
            "image": raw_b64,
            "prompt": req.prompt,
            "duration": str(int(req.duration or self.default_duration)),
            "mode": self._normalize_legacy_resolution(req.resolution),
        }
        if req.negative_prompt:
            body["negative_prompt"] = req.negative_prompt
        if req.last_frame_path:
            tail_b64, _, _ = encode_image_base64(req.last_frame_path)
            body["image_tail"] = tail_b64

        data = http_json(
            "POST",
            _join_endpoint(base_url, "/v1/videos/image2video", strip_prefix="/v1"),
            headers=self._headers(),
            payload=body,
        )
        if data.get("code") not in (None, 0):
            raise RuntimeError(f"[kling] 提交任务失败（{data.get('code')}）：{data.get('message') or _brief(data)}")
        task_id = ((data.get("data") or {}).get("task_id"))
        if not task_id:
            raise RuntimeError(f"[kling] 未返回 data.task_id：{_brief(data)}")
        return str(task_id)

    def submit(self, req: I2VRequest, base_url: str) -> str:
        model = self.resolve_model(req)
        if self._uses_legacy_api(model):
            return self._submit_legacy(req, base_url, model)
        return self._submit_v2(req, base_url, model)

    def poll_once(self, task_id: str, base_url: str) -> Tuple[str, Optional[str], Optional[str]]:
        url = _join_endpoint(base_url, f"/v1/videos/image2video/{_quote(task_id)}", strip_prefix="/v1")
        data = http_json("GET", url, headers=self._headers())
        if data.get("code") not in (None, 0):
            raise RuntimeError(f"[kling] 查询任务失败（{data.get('code')}）：{data.get('message') or _brief(data)}")
        inner = data.get("data") if isinstance(data.get("data"), dict) else {}
        status = str(inner.get("task_status") or "").lower()
        if status == "succeed":
            result = inner.get("task_result") if isinstance(inner.get("task_result"), dict) else {}
            videos = result.get("videos") if isinstance(result.get("videos"), list) else []
            video_url = videos[0].get("url") if videos and isinstance(videos[0], dict) else None
            return "succeeded", str(video_url) if video_url else None, None
        if status == "failed":
            msg = inner.get("task_status_msg") or data.get("message") or _brief(data)
            return "failed", None, str(msg)
        return "pending", None, None

    def poll_once_for(self, task_id: str, base_url: str, model: str) -> Tuple[str, Optional[str], Optional[str]]:
        if self._uses_legacy_api(model):
            return self.poll_once(task_id, base_url)
        base = _strip_api_suffix(base_url, ("/v1",))
        url = f"{base}/tasks?task_ids={_quote(task_id)}"
        data = http_json("GET", url, headers=self._headers())
        if data.get("code") not in (None, 0):
            raise RuntimeError(f"[kling] 查询任务失败（{data.get('code')}）：{data.get('message') or _brief(data)}")
        items = data.get("data") if isinstance(data.get("data"), list) else []
        task = next(
            (item for item in items if isinstance(item, dict) and str(item.get("id") or item.get("task_id") or "") == task_id),
            None,
        )
        if task is None:
            raise RuntimeError(f"[kling] 查询任务 {task_id} 未返回对应数据：{_brief(data)}")
        status = str(task.get("status") or "").lower()
        if status == "succeeded":
            outputs = task.get("outputs") if isinstance(task.get("outputs"), list) else []
            video_url = next(
                (
                    item.get("url")
                    for item in outputs
                    if isinstance(item, dict) and item.get("type") == "video" and item.get("url")
                ),
                None,
            )
            return "succeeded", str(video_url) if video_url else None, None
        if status == "failed":
            return "failed", None, str(task.get("message") or _brief(data))
        return "pending", None, None


# ---------------------------------------------------------------- 4. Google Gemini Veo


@register_provider
class VeoI2VProvider(I2VProvider):
    id = "veo"
    label = "Google Gemini Veo"
    env_keys = ("GEMINI_API_KEY",)
    base_env = "GEMINI_BASE_URL"
    default_base = "https://generativelanguage.googleapis.com/v1beta"
    default_model = "veo-3.1-generate-preview"
    default_duration = 4
    default_resolution = "720p"
    preferred_canvas_aspect = "9:16"
    supports_last_frame = True
    key_hint = "https://aistudio.google.com/apikey（需开启付费计费，代理环境自动随系统代理转发）"
    notes = "画幅仅支持 9:16 / 16:9（脚本会自动把 12:13 底图居中铺在 9:16 纯色幕布内再裁回 12:13），duration 支持 4 / 6 / 8 秒。"

    def _headers(self) -> Dict[str, str]:
        return {"x-goog-api-key": os.environ["GEMINI_API_KEY"].strip()}

    def submit(self, req: I2VRequest, base_url: str) -> str:
        raw_b64, mime, _ = encode_image_base64(req.image_path)
        instance: Dict[str, Any] = {
            "prompt": req.prompt,
            "image": {"bytesBase64Encoded": raw_b64, "mimeType": mime},
        }
        if req.last_frame_path:
            tail_b64, tail_mime, _ = encode_image_base64(req.last_frame_path)
            instance["lastFrame"] = {"bytesBase64Encoded": tail_b64, "mimeType": tail_mime}

        aspect = req.aspect_ratio or self.preferred_canvas_aspect
        if aspect not in ("9:16", "16:9"):
            aspect = "9:16"

        body: Dict[str, Any] = {
            "instances": [instance],
            "parameters": {
                "sampleCount": 1,
                "aspectRatio": aspect,
                "resolution": req.resolution or self.default_resolution,
                "durationSeconds": int(req.duration or self.default_duration),
            },
        }
        model = self.resolve_model(req)
        api_base = _ensure_veo_base(base_url)
        url = f"{api_base}/models/{_quote(model)}:predictLongRunning"
        data = http_json("POST", url, headers=self._headers(), payload=body)
        op_name = data.get("name")
        if not op_name:
            raise RuntimeError(f"[veo] 未返回 operation name：{_brief(data)}")
        return str(op_name)

    def poll_once(self, task_id: str, base_url: str) -> Tuple[str, Optional[str], Optional[str]]:
        api_base = _ensure_veo_base(base_url)
        op_path = task_id.lstrip("/")
        # 若中转把自定义路径前缀一起写进 operation name，避免与 api_base 前缀重复拼接
        parsed_base_path = urllib.parse.urlparse(api_base).path.strip("/")
        if parsed_base_path and op_path.startswith(parsed_base_path + "/"):
            root_origin = api_base[: len(api_base) - len(parsed_base_path) - 1]
            poll_url = f"{root_origin}/{op_path}"
        else:
            poll_url = f"{api_base}/{op_path}"
        data = http_json("GET", poll_url, headers=self._headers())
        err = data.get("error")
        if isinstance(err, dict):
            return "failed", None, str(err.get("message") or _brief(err))
        if not data.get("done"):
            return "pending", None, None

        resp = data.get("response") if isinstance(data.get("response"), dict) else {}
        gvr = resp.get("generateVideoResponse") if isinstance(resp.get("generateVideoResponse"), dict) else {}
        samples = gvr.get("generatedSamples") if isinstance(gvr.get("generatedSamples"), list) else []
        video_obj = samples[0].get("video") if samples and isinstance(samples[0], dict) else {}
        uri = video_obj.get("uri") if isinstance(video_obj, dict) else None
        return "succeeded", str(uri) if uri else None, None

    def resolve_download(self, ref: str, base_url: str) -> Tuple[str, Dict[str, str]]:
        if ref.startswith(("http://", "https://")):
            return ref, self._headers()
        return f"{_ensure_veo_base(base_url)}/{ref.lstrip('/')}", self._headers()


load_user_providers()
