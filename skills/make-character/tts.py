#!/usr/bin/env python3
"""tts.py — 语音合成 + 音色发现（多后端可插拔）。

用法（<角色目录> 指 characters/<角色名>；<py> 指可用的 Python 启动器，见 SKILL.md 步骤⓪）：
  <py> <skill目录>/tts.py <角色目录>                     合成全部缺失音频（幂等：已存在的跳过）
  <py> <skill目录>/tts.py <角色目录> --only <file>        只重生成指定条目
  <py> <skill目录>/tts.py <角色目录> --tts <后端>         设定/覆盖后端（写回 dialogue.json）
  <py> <skill目录>/tts.py <角色目录> --search <关键词>    ① 搜现成音色（打印候选与 --use 句柄）
  <py> <skill目录>/tts.py <角色目录> --use <句柄>         ① 选用搜到的音色（写回 voice:）
  <py> <skill目录>/tts.py <角色目录> --clone <参考音频>   ② 克隆音色（写回 voice:）
  <py> <skill目录>/tts.py <角色目录> --design <音色描述>  ③ Voice Design 生成音色（写回 voice:）
      可选 --design-text <试听文本>

读的是 `dialogue.json`——由 agent 按 SKILL.md 的格式直接输出，不是 Markdown。
所以本脚本**不解析任何格式**，也没有白名单常量：事件名与音频扩展名的白名单写在
SKILL.md 里，由写 dialogue.json 的 agent 负责遵守。
`tts:`（缺省 fish）与 `voice:` 从它读，音色发现的结果也写回它。
每条台词的 `emotion` 由各后端自行渲染，差异见下方。

零依赖：只用 Python 标准库（3.8+）。

**为什么是 Python 而不是 Node**：Node 内置 fetch 不读代理，原先靠 axios 代管——为了零依赖去掉
axios 后，国内访问 Fish / ElevenLabs 就直连出去了。Python 的 urllib 默认 opener 自带
ProxyHandler，既读 HTTPS_PROXY 这类环境变量，**在 Windows 上还读注册表里的系统代理**。
Clash 只开「系统代理」开关、不设任何环境变量时 Node 完全看不见它，这就是换语言的原因。

情绪渲染的三家差异（这是 emotion 字段「后端各自渲染」的落点）：
  fish       内联 `[值] ` 前缀——S2 家族官方明确把方括号当普通文本，标签集不固定
             （model 为 s1 时改用圆括号：S1 是固定标签集且要求圆括号）
  elevenlabs 内联 `[值] ` 前缀——仅 eleven_v3 支持 audio tags，其它 model 会**丢掉情绪**，
             所以选了非 v3 模型又写了 emotion 时打印警告（不静默）
  minimax    voice_setting.emotion 参数——**9 值严格枚举**
             （happy/sad/angry/fearful/disgusted/surprised/calm/fluent/whisper，无 neutral）

失败处理：单条重试 2 次，仍有失败 → 非零退出并逐条列出（不静默、不留半成品假象）。

⚠️ 待实机验证（官方文档未给格式，不要假装已验证）：
  fish 的 Voice Design 持久化——`POST /model` 的 `voice_design_signatures`。本脚本按
  「候选的 id 就是签名」尝试；失败时会把候选音频落盘并把服务端原文报出来，
  让用户改用 --clone 走已验证的那条路。
"""

from __future__ import annotations

import base64
import json
import os
import platform
import secrets
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# 必须先改编码再输出任何东西：Windows 上 stdout 被重定向成管道时 Python 用 cp936，
# 于是所有中文提示在 agent 眼里都是乱码。放在版本检查之前，否则版本不够时那句提示自己就是乱码。
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

if sys.version_info < (3, 8):
    sys.exit(f"[tts] 需要 Python 3.8 或更高（当前 {platform.python_version()}）")

MAX_RETRY = 2
SEARCH_LIMIT = 10
# 合成一条台词可能要十几秒（服务端排队），试听文本与列表接口给短一点就够
TIMEOUT = 120
TIMEOUT_LIST = 30

PROXY_ENV_KEYS = (
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
)


def fail(msg: str) -> None:
    print(f"[tts] {msg}", file=sys.stderr)
    sys.exit(1)


def quote(s) -> str:
    return urllib.parse.quote(str(s), safe="")


# ---------------------------------------------------------------- 代理


def proxy_status(base_url: str):
    """这个 base_url 实际会走的代理 → (代理地址 或 None, 为什么的描述 或 None)。

    判据必须与 ProxyHandler 一致，否则会**把错误指向错的方向**（明明是直连却去怪代理）：
    ① 先看 `proxy_bypass(host)`——它管 NO_PROXY 环境变量与系统代理的例外列表，命中就是直连；
    ② 再按 **scheme** 取代理——ProxyHandler 只为 getproxies() 里出现的键注册 handler，
       所以只设了 HTTP_PROXY 时 https 请求是真的直连，不会借用 http 的。
    另外 Windows 上 getproxies() 是「环境变量优先，有一个就完全不看注册表」。
    """
    parts = urllib.parse.urlsplit(base_url)
    proxies = urllib.request.getproxies()
    if not proxies:
        return None, None
    if parts.hostname and urllib.request.proxy_bypass(parts.hostname):
        return None, "命中例外列表（NO_PROXY）"
    used = proxies.get(parts.scheme)
    if not used:
        return None, f"没配 {parts.scheme} 的代理"
    source = "环境变量" if any(os.environ.get(k) for k in PROXY_ENV_KEYS) else "系统代理设置"
    return used, source


def net_error_text(err, url: str) -> str:
    """网络失败时把「走没走代理」直接说出来——这是本 skill 最常踩的一格。"""
    host = urllib.parse.urlsplit(url).hostname or url
    used, why = proxy_status(url)
    if not used:
        return (
            f"网络错误：{err.reason}\n"
            f"  当前**没有走代理**{f'（{why}）' if why else ''}，是直连 {host}。"
            "国内直连 Fish / ElevenLabs 通常不通。\n"
            "  二选一：开系统代理（Clash 的「系统代理」开关即可，本脚本会自动读到），"
            "或设 HTTPS_PROXY=http://127.0.0.1:<端口> 后重启 Claude Code。"
        )
    return (
        f"网络错误：{err.reason}\n"
        f"  当前走代理 {used}（来自{why}），但连不上——多半是代理没在跑。\n"
        f"  确认代理软件开着，或改 HTTPS_PROXY / 关掉系统代理。"
    )


_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler())

# ---------------------------------------------------------------- HTTP（标准库）


def call(
    url: str,
    method: str = "GET",
    headers=None,
    body: bytes | None = None,
    expect: str = "json",
    timeout: int = TIMEOUT,
):
    """发一次请求。expect 决定怎么读响应体：bytes（音频）/ json / text。

    非 2xx 一律抛出，并把服务端响应片段带进错误信息（不吞异常）。
    """
    req = urllib.request.Request(url, data=body, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with _OPENER.open(req, timeout=timeout) as res:
            raw = res.read()
    except urllib.error.HTTPError as err:
        # HTTPError 本身就是响应对象，服务端把原因写在 body 里
        detail = err.read().decode("utf-8", "replace")[:400]
        raise RuntimeError(f"HTTP {err.code} {detail}") from None
    except urllib.error.URLError as err:
        raise RuntimeError(net_error_text(err, url)) from None

    if expect == "bytes":
        return raw
    text = raw.decode("utf-8", "replace")
    if expect == "text":
        return text
    try:
        return json.loads(text)
    except ValueError:
        raise RuntimeError(f"响应不是合法 JSON：{text[:200]}") from None


def json_post(url: str, api, payload, timeout: int = TIMEOUT):
    headers = dict(api["auth"])
    headers["Content-Type"] = "application/json"
    return call(
        url,
        method="POST",
        headers=headers,
        body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        timeout=timeout,
    )


def encode_multipart(fields, files):
    """手搓 multipart/form-data（标准库没有编码器）。

    fields: [(名, 字符串值)]；files: [(名, 文件名, bytes)]。文件名按 UTF-8 原样写进头部，
    与浏览器 / undici 的做法一致（参考音频路径可能带中文）。
    """
    boundary = "----tomo" + secrets.token_hex(16)
    out = bytearray()
    for name, value in fields:
        out += f"--{boundary}\r\n".encode()
        out += f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode()
        out += str(value).encode("utf-8") + b"\r\n"
    for name, filename, data in files:
        out += f"--{boundary}\r\n".encode()
        out += (
            f'Content-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'
        ).encode("utf-8")
        out += b"Content-Type: application/octet-stream\r\n\r\n"
        out += data + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out), f"multipart/form-data; boundary={boundary}"


def form_post(url: str, api, fields, files):
    body, content_type = encode_multipart(fields, files)
    headers = dict(api["auth"])
    headers["Content-Type"] = content_type
    return call(url, method="POST", headers=headers, body=body)


def with_retry(fn, what: str):
    last = None
    for attempt in range(MAX_RETRY + 1):
        try:
            return fn()
        except Exception as err:  # noqa: BLE001 — 就是为了兜住任何失败再重试，最后原样抛出
            last = err
            if attempt < MAX_RETRY:
                print(f"[tts] {what} 第 {attempt + 1} 次失败，重试：{err}", file=sys.stderr)
                time.sleep(attempt + 1)
    raise last


# ---------------------------------------------------------------- 后端
#
# 每个后端一个类，接口固定五件事：render_text / synthesize / search / use / clone / design。
# 加后端 = 往 BACKENDS 里加一个类（决策 13 的「架构留位」就留在这个形状上）。
#
# search 返回 [{handle, title, note}]；handle 是原样交给 --use 的字符串，各后端形态不同
# （fish 直接是音色 id；elevenlabs 是 `publicOwnerId:voiceId` 两个 id）。


class Backend:
    id = ""
    label = ""
    key_env = ""
    key_hint = ""
    default_model = ""
    default_base = ""

    def base(self) -> str:
        return self.default_base

    def auth_header(self, key: str):
        return {"Authorization": f"Bearer {key}"}

    def render_text(self, text: str, emotion, model) -> str:
        return text

    def synthesize(self, api, text, emotion, voice, model, speed):
        raise NotImplementedError

    def search(self, api, keyword: str):
        return []

    def use(self, api, handle: str) -> str:
        return handle

    def clone(self, api, audio_path: str, name: str) -> str:
        raise NotImplementedError

    def design(self, api, description: str, preview_text, work_dir: str, name: str) -> str:
        raise NotImplementedError


class FishBackend(Backend):
    id = "fish"
    label = "Fish Audio"
    key_env = "FISH_AUDIO_API_KEY"
    key_hint = "https://fish.audio/app/api-keys"
    default_model = "s2.1-pro-free"
    default_base = "https://api.fish.audio"

    def render_text(self, text, emotion, model):
        """S2 家族把方括号当普通文本（标签集不固定、可写自然语言）；S1 是固定标签集且要圆括号。

        同一句建议最多叠 3 个情绪标签，所以这里只取一个值。
        """
        if not emotion:
            return text
        if (model or "").strip().lower() == "s1":
            return f"({emotion}) {text}"
        return f"[{emotion}] {text}"

    def synthesize(self, api, text, emotion, voice, model, speed):
        payload = {"text": text, "reference_id": voice, "format": "mp3"}
        if speed:
            payload["prosody"] = {"speed": float(speed)}
        headers = dict(api["auth"])
        headers["Content-Type"] = "application/json"
        # fish 的模型走 **header** 不是 body
        headers["model"] = model or self.default_model
        return call(
            f"{api['base']}/v1/tts",
            method="POST",
            headers=headers,
            body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            expect="bytes",
        )

    def search(self, api, keyword):
        """GET /model 是公开音色库搜索；返回的 _id 直接就是 reference_id。"""
        url = (
            f"{api['base']}/model?title={quote(keyword)}"
            f"&page_size={SEARCH_LIMIT}&self=false"
        )
        data = call(url, headers=api["auth"], timeout=TIMEOUT_LIST)
        items = data.get("items") if isinstance(data, dict) else None
        out = []
        for it in items if isinstance(items, list) else []:
            langs = it.get("languages")
            tags = it.get("tags")
            note = " · ".join(
                x
                for x in (
                    "/".join(langs) if isinstance(langs, list) else "",
                    " ".join(tags[:4]) if isinstance(tags, list) else "",
                )
                if x
            )
            out.append({"handle": it.get("_id"), "title": it.get("title") or "(无标题)", "note": note})
        return out

    def clone(self, api, audio_path, name):
        """私有模型只能通过 API 建（官方：public requests are downgraded to private）。"""
        with open(audio_path, "rb") as f:
            data = f.read()
        result = form_post(
            f"{api['base']}/model",
            api,
            [("type", "tts"), ("train_mode", "fast"), ("title", name), ("visibility", "private")],
            [("voices", os.path.basename(audio_path), data)],
        )
        voice_id = _pick(result, "_id", "id")
        if not voice_id:
            raise RuntimeError(f"克隆返回里找不到 id：{_brief(result)}")
        return voice_id

    def design(self, api, description, preview_text, work_dir, name):
        """官方：/v1/voice-design 是**无状态**的，候选 id 不是 reference_id，要持久化必须把它
        连同 `voice_design_signatures` 传给 POST /model。该字段格式官方未公布——这里按
        「候选 id 即签名」尝试；失败则把候选音频落盘并原样报错，让用户走 --clone。
        """
        payload = {"instruction": description, "n": 2}
        if preview_text:
            payload["reference_text"] = preview_text[:150]
        headers = dict(api["auth"])
        headers["Content-Type"] = "application/json"
        headers["model"] = "voice-design-1"  # 必需 header，缺了官方直接拒
        data = call(
            f"{api['base']}/v1/voice-design",
            method="POST",
            headers=headers,
            body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        )
        candidates = data.get("candidates") if isinstance(data, dict) else None
        if not isinstance(candidates, list) or not candidates:
            raise RuntimeError(f"Voice Design 没有返回候选：{_brief(data)}")

        out_dir = os.path.join(work_dir, "out")
        os.makedirs(out_dir, exist_ok=True)
        saved = []
        for i, cand in enumerate(candidates):
            path = os.path.join(out_dir, f"voice-design-{i + 1}.wav")
            with open(path, "wb") as f:
                f.write(base64.b64decode(cand.get("audio_base64") or ""))
            saved.append((cand, path))
        print(
            f"[tts] Voice Design 生成了 {len(saved)} 个候选，已落盘供试听：\n"
            + "\n".join(f"  {p}" for _, p in saved)
        )

        cand, first_path = saved[0]
        with open(first_path, "rb") as f:
            audio = f.read()
        fields = [
            ("type", "tts"),
            ("train_mode", "fast"),
            ("title", name),
            ("visibility", "private"),
        ]
        if cand.get("id"):
            fields.append(("voice_design_signatures", cand["id"]))
        try:
            result = form_post(
                f"{api['base']}/model",
                api,
                fields,
                [("voices", os.path.basename(first_path), audio)],
            )
            voice_id = _pick(result, "_id", "id")
            if not voice_id:
                raise RuntimeError(f"建档返回里找不到 id：{_brief(result)}")
            return voice_id
        except Exception as err:  # noqa: BLE001 — 换一条已验证的路，但绝不静默：原文照报
            fail(
                "Voice Design 候选已落盘，但**建档失败**"
                "（这一步官方未公布字段格式，属于已知的未验证点）：\n"
                f"  {err}\n"
                f"  改用已验证的路：<py> <skill目录>/tts.py <角色目录> --clone {first_path}"
            )


class MinimaxBackend(Backend):
    id = "minimax"
    label = "MiniMax"
    key_env = "MINIMAX_API_KEY"
    key_hint = "https://platform.minimaxi.com（账户管理 → 接口密钥）"
    default_model = "speech-2.8-hd"
    default_base = "https://api.minimaxi.com"

    def base(self):
        """密钥与域名必须同区域，混用报 Invalid API key；海外站申请的 key 要改这个。"""
        return os.environ.get("MINIMAX_BASE_URL") or self.default_base

    def render_text(self, text, emotion, model):
        """情绪是参数而非内联标签，所以 text 原样。"""
        return text

    def synthesize(self, api, text, emotion, voice, model, speed):
        voice_setting = {"voice_id": voice}
        if speed:
            voice_setting["speed"] = float(speed)
        if emotion:
            voice_setting["emotion"] = emotion
        data = json_post(
            f"{api['base']}/v1/t2a_v2",
            api,
            {
                "model": model or self.default_model,
                "text": text,
                "voice_setting": voice_setting,
                "audio_setting": {
                    "format": "mp3",
                    "sample_rate": 32000,
                    "bitrate": 128000,
                    "channel": 1,
                },
            },
        )
        _minimax_ok(data)
        hex_audio = (data.get("data") or {}).get("audio")
        if not hex_audio:
            raise RuntimeError(f"MiniMax 没有返回音频（data 为空）：{_brief(data)}")
        try:
            return bytes.fromhex(hex_audio)
        except ValueError:
            raise RuntimeError(f"MiniMax 返回的音频不是合法十六进制：{str(hex_audio)[:120]}") from None

    def search(self, api, keyword):
        """官方没有按关键词搜音色的能力，只有系统音色列表，所以只能拉全量后**本地**过滤。"""
        data = json_post(
            f"{api['base']}/v1/get_voice", api, {"voice_type": "system"}, timeout=TIMEOUT_LIST
        )
        _minimax_ok(data)
        all_voices = data.get("system_voice") if isinstance(data, dict) else None
        all_voices = all_voices if isinstance(all_voices, list) else []
        kw = keyword.lower()

        def hit(v):
            if kw in str(v.get("voice_id") or "").lower():
                return True
            if kw in str(v.get("voice_name") or "").lower():
                return True
            desc = v.get("description")
            return isinstance(desc, list) and any(kw in str(d).lower() for d in desc)

        return [
            {
                "handle": v.get("voice_id"),
                "title": v.get("voice_name") or v.get("voice_id"),
                "note": f"客户端本地过滤自 {len(all_voices)} 个系统音色",
            }
            for v in [v for v in all_voices if hit(v)][:SEARCH_LIMIT]
        ]

    def clone(self, api, audio_path, name):
        """三步里的后两步（第三步是合成）。voice_id 由**调用方自命名**，规则：8–256 字符、
        首字符字母、只含字母数字与 -/_、末位不能是 -/_。角色名可能是中文，所以用随机后缀。
        """
        with open(audio_path, "rb") as f:
            data = f.read()
        uploaded = form_post(
            f"{api['base']}/v1/files/upload",
            api,
            [("purpose", "voice_clone")],
            [("file", os.path.basename(audio_path), data)],
        )
        _minimax_ok(uploaded)
        file_id = (uploaded.get("file") or {}).get("file_id") if isinstance(uploaded, dict) else None
        if file_id is None:
            raise RuntimeError(f"上传参考音频失败：{_brief(uploaded)}")
        voice_id = f"tomo_{secrets.token_hex(6)}"
        # 丢掉这一步的响应就会返回一个**并不存在**的 voice_id，直到合成时才炸——必须过检
        _minimax_ok(
            json_post(f"{api['base']}/v1/voice_clone", api, {"file_id": file_id, "voice_id": voice_id})
        )
        return voice_id

    def design(self, api, description, preview_text, work_dir, name):
        data = json_post(
            f"{api['base']}/v1/voice_design",
            api,
            {
                "prompt": description,
                "preview_text": (preview_text or description)[:500],
            },
        )
        _minimax_ok(data)
        voice_id = data.get("voice_id") if isinstance(data, dict) else None
        if not voice_id:
            raise RuntimeError(f"音色设计没有返回 voice_id：{_brief(data)}")
        return voice_id


class ElevenlabsBackend(Backend):
    id = "elevenlabs"
    label = "ElevenLabs"
    key_env = "ELEVENLABS_API_KEY"
    key_hint = "https://elevenlabs.io（Profile → API Keys）"
    # 不用 eleven_multilingual_v2：它不支持 audio tags，emotion 会被静默丢弃
    default_model = "eleven_v3"
    default_base = "https://api.elevenlabs.io"

    def auth_header(self, key):
        return {"xi-api-key": key}

    def render_text(self, text, emotion, model):
        """audio tags 内联在 text 里——非 v3 模型会静默丢掉，调用侧会先警告。"""
        return f"[{emotion}] {text}" if emotion else text

    def synthesize(self, api, text, emotion, voice, model, speed):
        payload = {"text": text, "model_id": model or self.default_model}
        if speed:
            payload["voice_settings"] = {"speed": float(speed)}
        headers = dict(api["auth"])
        headers["Content-Type"] = "application/json"
        return call(
            f"{api['base']}/v1/text-to-speech/{quote(voice)}?output_format=mp3_44100_128",
            method="POST",
            headers=headers,
            body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            expect="bytes",
        )

    def search(self, api, keyword):
        """音色库搜到的不能直接用——必须再 add 到账户，且 add 会返回**一个新的** voice_id。"""
        data = call(
            f"{api['base']}/v1/shared-voices?search={quote(keyword)}&page_size={SEARCH_LIMIT}",
            headers=api["auth"],
            timeout=TIMEOUT_LIST,
        )
        voices = data.get("voices") if isinstance(data, dict) else None
        return [
            {
                "handle": f"{v.get('public_owner_id')}:{v.get('voice_id')}",
                "title": v.get("name") or v.get("voice_id"),
                "note": " · ".join(
                    str(x) for x in (v.get("language"), v.get("gender"), v.get("accent"), v.get("category")) if x
                ),
            }
            for v in (voices if isinstance(voices, list) else [])
        ]

    def use(self, api, handle):
        owner, _, voice_id = str(handle).partition(":")
        if not owner or not voice_id:
            raise RuntimeError(f"句柄格式应为 publicOwnerId:voiceId，收到「{handle}」")
        data = json_post(
            f"{api['base']}/v1/voices/add/{quote(owner)}/{quote(voice_id)}",
            api,
            {"new_name": voice_id},
        )
        if not (isinstance(data, dict) and data.get("voice_id")):
            raise RuntimeError(f"添加到账户失败：{_brief(data)}")
        return data["voice_id"]

    def clone(self, api, audio_path, name):
        with open(audio_path, "rb") as f:
            data = f.read()
        result = form_post(
            f"{api['base']}/v1/voices/add",
            api,
            [("name", name)],
            [("files", os.path.basename(audio_path), data)],
        )
        voice_id = result.get("voice_id") if isinstance(result, dict) else None
        if not voice_id:
            raise RuntimeError(f"克隆返回里找不到 voice_id：{_brief(result)}")
        return voice_id

    def design(self, api, description, preview_text, work_dir, name):
        """两步：先出预览、再把选中的预览转成正式音色。"""
        payload = {"voice_description": description}
        # text 有 100 字符下限；给得太短就让服务端自己生成试听文本
        if preview_text and len(preview_text) >= 100:
            payload["text"] = preview_text[:1000]
        else:
            payload["auto_generate_text"] = True
        designed = json_post(f"{api['base']}/v1/text-to-voice/design", api, payload)
        previews = designed.get("previews") if isinstance(designed, dict) else None
        first = previews[0] if isinstance(previews, list) and previews else None
        if not (first and first.get("generated_voice_id")):
            raise RuntimeError(f"Voice Design 没有返回预览：{_brief(designed)}")
        created = json_post(
            f"{api['base']}/v1/text-to-voice",
            api,
            {
                "voice_name": description[:40],
                "voice_description": description,
                "generated_voice_id": first["generated_voice_id"],
            },
        )
        voice_id = created.get("voice_id") if isinstance(created, dict) else None
        if not voice_id:
            raise RuntimeError(f"建档失败：{_brief(created)}")
        return voice_id


BACKENDS = {b.id: b for b in (FishBackend(), MinimaxBackend(), ElevenlabsBackend())}

BACKEND_IDS = " / ".join(BACKENDS)


def _pick(obj, *keys):
    if not isinstance(obj, dict):
        return None
    for k in keys:
        if obj.get(k):
            return obj[k]
    return None


def _brief(obj) -> str:
    try:
        return json.dumps(obj, ensure_ascii=False)[:300]
    except (TypeError, ValueError):
        return str(obj)[:300]


def _minimax_ok(data) -> None:
    """HTTP 200 里包着非 0 的业务错误码是 MiniMax 的常态——**每个** MiniMax 响应都要过这一关。

    实机验证过：key 无效时 /v1/get_voice 返回 200 + `{"base_resp":{"status_code":1004,...}}`。
    漏检的表现是把「鉴权失败」读成「搜不到音色」这类静默错误答案。
    """
    resp = data.get("base_resp") if isinstance(data, dict) else None
    code = (resp or {}).get("status_code")
    if code != 0:
        raise RuntimeError(f"MiniMax status_code={code}：{(resp or {}).get('status_msg') or '(无 msg)'}")


def connect(backend: Backend):
    """读环境变量拿 key；缺了就按该后端的申请地址给出指引（不猜）。"""
    key = os.environ.get(backend.key_env)
    if not key:
        fail(
            f"缺少 {backend.key_env}（{backend.label}）。\n"
            f"  申请地址：{backend.key_hint}\n"
            "  设置方式（写完**必须重启 Claude Code** 才生效）：\n"
            f'    Windows:      setx {backend.key_env} "<你的key>"\n'
            f"    macOS/Linux:  echo 'export {backend.key_env}=\"<你的key>\"' >> ~/.zshrc  然后新开终端"
        )
    return {"base": backend.base(), "auth": backend.auth_header(key)}


# ---------------------------------------------------------------- dialogue.json


def spec_path(directory: str) -> str:
    return os.path.join(directory, "dialogue.json")


def read_json_file(path: str):
    """一律显式 utf-8：Windows 上 open() 默认用 cp936，读中文 dialogue.json 会炸或读成乱码。"""
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json_file(path: str, obj) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")


def ensure_spec(directory: str) -> None:
    """读 agent 输出的 dialogue.json；不存在时先落一个空壳（音色发现会发生在台词写好之前）。"""
    path = spec_path(directory)
    if os.path.exists(path):
        return
    write_json_file(path, {"name": os.path.basename(os.path.abspath(directory)), "events": []})
    print(f"[tts] 已创建 {path}（只有 name 与空 events，台词由步骤③补）")


def read_spec(directory: str):
    path = spec_path(directory)
    if not os.path.exists(path):
        fail(f"找不到 {path}（先按 SKILL.md 步骤③ 输出 dialogue.json）")
    try:
        return read_json_file(path)
    except ValueError as err:
        fail(f"{path} 不是合法 JSON：{err}")


def write_spec_value(directory: str, key: str, value) -> None:
    """写回角色级字段（tts / voice），其余内容原样保留。"""
    spec = read_spec(directory)
    spec[key] = value
    write_json_file(spec_path(directory), spec)
    print(f"[tts] {key}={value} 已写回 dialogue.json")


def items_of(spec):
    """把所有事件下的条目拍平成一个列表。"""
    out = []
    sections = spec.get("events")
    for section in sections if isinstance(sections, list) else []:
        items = section.get("items") if isinstance(section, dict) else None
        for item in items if isinstance(items, list) else []:
            out.append(item)
    return out


# ---------------------------------------------------------------- 主流程


def main() -> None:
    argv = sys.argv[1:]
    if not argv:
        fail("用法：<py> <skill目录>/tts.py <角色目录> [--search|--use|--clone|--design|--only|--tts]")
    staging_dir, flags = argv[0], argv[1:]
    if not os.path.isdir(staging_dir):
        fail(f"找不到角色目录：{staging_dir}")

    def flag_value(name: str):
        if name not in flags:
            return None
        index = flags.index(name)
        if index + 1 >= len(flags):
            fail(f"{name} 后面要跟一个值")
        return flags[index + 1]

    ensure_spec(staging_dir)

    # --tts：设定后端（写回 dialogue.json，之后的命令都按它走）
    tts_flag = flag_value("--tts")
    if tts_flag:
        if tts_flag not in BACKENDS:
            fail(f"未知后端：{tts_flag}（可用：{BACKEND_IDS}）")
        write_spec_value(staging_dir, "tts", tts_flag)

    spec0 = read_spec(staging_dir)
    backend_id = str(tts_flag or spec0.get("tts") or "fish").lower()
    backend = BACKENDS.get(backend_id)
    if not backend:
        fail(f"dialogue.json 里的 tts: {backend_id} 不是已知后端（可用：{BACKEND_IDS}）")

    name = spec0.get("name") or os.path.basename(os.path.abspath(staging_dir))

    # 先做本地检查、再要 key、最后才报代理。顺序是有意的：错误按「离用户最近」暴露——
    # 路径写错就先说路径，别一上来喊缺 key（那是上一版把本地错误全盖住的原因）。
    search_kw = flag_value("--search")
    use_handle = flag_value("--use")
    clone_path = flag_value("--clone")
    design_desc = flag_value("--design")
    design_text = flag_value("--design-text")
    only = flag_value("--only")

    if clone_path and not os.path.exists(clone_path):
        fail(f"参考音频不存在：{clone_path}")

    api = connect(backend)

    # 把「实际会走的代理」说出来：Node 时代这一步是隐形的，国内直连失败时用户完全无从判断
    proxy_used, proxy_why = proxy_status(api["base"])
    if proxy_used:
        print(f"[tts] 走代理（{proxy_why}）：{proxy_used}")
    elif proxy_why:
        print(f"[tts] 不走代理（{proxy_why}），将直连 {api['base']}")

    # ------------------------------------------------------------ ①②③ 音色发现

    if search_kw:
        hits = with_retry(lambda: backend.search(api, search_kw), "搜索音色")
        if not hits:
            print(
                f"[tts] {backend.label} 上按「{search_kw}」没搜到现成音色。\n"
                f"  下一步：<py> <skill目录>/tts.py {staging_dir} --clone <参考音频>"
            )
            return
        lines = []
        for i, hit in enumerate(hits):
            note = f"（{hit['note']}）" if hit.get("note") else ""
            lines.append(f"  {i + 1}. {hit['title']}{note}\n     --use {hit['handle']}")
        print(
            f"[tts] {backend.label} 搜到 {len(hits)} 个候选（没有合适的就用 --clone）：\n"
            + "\n".join(lines)
        )
        return

    if use_handle:
        voice = with_retry(lambda: backend.use(api, use_handle), "选用音色")
        write_spec_value(staging_dir, "voice", voice)
        return

    if clone_path:
        print(f"[tts] {backend.label} 克隆音色中（参考音频：{clone_path}）…")
        voice = with_retry(lambda: backend.clone(api, clone_path, name), "克隆音色")
        write_spec_value(staging_dir, "voice", voice)
        return

    if design_desc:
        print(f"[tts] {backend.label} 用文字描述生成音色中…")
        voice = with_retry(
            lambda: backend.design(api, design_desc, design_text, staging_dir, name),
            "生成音色",
        )
        write_spec_value(staging_dir, "voice", voice)
        return

    # ------------------------------------------------------------ 合成

    spec = read_spec(staging_dir)
    voice = spec.get("voice")
    model = spec.get("model")
    speed = spec.get("speed")
    if not voice:
        fail(
            "dialogue.json 缺少 voice（音色 id）。先在步骤① 拿到音色：\n"
            f'  <py> <skill目录>/tts.py {staging_dir} --search "<角色名>"\n'
            f"  <py> <skill目录>/tts.py {staging_dir} --clone <参考音频>\n"
            f'  <py> <skill目录>/tts.py {staging_dir} --design "<音色描述>"'
        )

    items = items_of(spec)

    # 结构不支持情绪时出声（不是值域校验——值对不对由人耳在步骤⑤ 试听时判断）
    if backend.id == "elevenlabs" and (model or backend.default_model) != "eleven_v3":
        with_emotion = [it for it in items if isinstance(it, dict) and it.get("emotion")]
        if with_emotion:
            print(
                f"[tts] ⚠ 当前 model={model or backend.default_model} 不支持 audio tags，"
                "下面这些条目的 emotion 会被服务端丢掉：\n"
                + "\n".join(f"    {it.get('file')}" for it in with_emotion)
                + "\n  想保留情绪就把 model 改成 eleven_v3（或删掉这些 emotion）",
                file=sys.stderr,
            )

    audio_dir = os.path.join(staging_dir, "audio")
    todos = []
    for item in items:
        if not isinstance(item, dict) or not str(item.get("file") or "").strip():
            fail(f"dialogue.json 里有条目缺 file：{_brief(item)}")
        if only and item["file"] != only:
            continue
        target = os.path.join(audio_dir, item["file"])
        if not only and os.path.exists(target):
            continue
        if not str(item.get("text") or "").strip():
            fail(f"条目 {item['file']} 缺少 text")
        todos.append((item, target))

    if not todos:
        print("[tts] 没有待合成的条目（已存在的跳过；重生成请删掉对应 mp3 或用 --only）")
        return

    os.makedirs(audio_dir, exist_ok=True)
    print(f"[tts] {backend.label}｜待合成 {len(todos)} 条…")

    failures = []
    for item, target in todos:
        try:
            data = with_retry(
                lambda item=item: backend.synthesize(
                    api,
                    backend.render_text(item["text"], item.get("emotion"), model),
                    item.get("emotion"),
                    voice,
                    model,
                    speed,
                ),
                f"合成 {item['file']}",
            )
            with open(target, "wb") as f:
                f.write(data)
            print(f"[tts] ✓ {item['file']}（{len(data) / 1024:.1f} KB）")
        except Exception as err:  # noqa: BLE001 — 单条失败不打断其余，最后统一报
            failures.append((item["file"], str(err)))
            print(f"[tts] ✗ {item['file']}：{err}", file=sys.stderr)

    if failures:
        # MiniMax 的音色 7 天不被正式合成调用就会被系统删除——报错里直说，别让用户去猜
        hint = ""
        if backend.id == "minimax" and any(
            "voice" in msg.lower() or "音色" in msg or "2013" in msg for _, msg in failures
        ):
            hint = (
                "\n  提示：MiniMax 的音色 7 天内没被正式合成调用过就会被系统删除。"
                "\n  用同一段参考音频重跑 --clone 可重建（会再计费一次，¥9.90/音色）。"
            )
        fail(
            f"{len(failures)} 条合成失败：\n"
            + "\n".join(f"  - {f}: {msg}" for f, msg in failures)
            + hint
        )
    print(f"[tts] 完成，共 {len(todos)} 条")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        fail("已中断")
    except Exception as err:  # noqa: BLE001 — 顶层兜底：原样报出，不吞
        fail(str(err))
