#!/usr/bin/env python3
"""webm_probe.py — 纯 Python WebM（EBML）容器、封面图尺寸及 tomo-webm pet.json 校验器。

与 tomo/src/shared/webm-probe.ts 及 tomo/src/shared/pet.ts 保持同一把尺子（零外部依赖）。
契约依据：docs/contracts/WebM宠物包格式.md
"""

from __future__ import annotations

import math
import struct

WEBM_MAX_FILE_BYTES = 10 * 1024 * 1024
WEBM_COVER_MAX_BYTES = 5 * 1024 * 1024
WEBM_MIN_DIMENSION = 128
WEBM_MAX_DIMENSION = 1920
WEBM_MIN_DURATION_MS = 300
WEBM_MAX_DURATION_MS = 15_000
WEBM_ASPECT_TOLERANCE = 0.01
WEBM_ALLOWED_ASPECTS = ("1:1", "9:16", "16:9")
_WEBM_ASPECT_RATIOS = {
    "1:1": 1.0,
    "9:16": 9.0 / 16.0,
    "16:9": 16.0 / 9.0,
}

WEBM_BODY_FORMAT = "tomo-webm"
WEBM_BODY_VERSION = 1
WEBM_MAX_VARIANTS_PER_STATE = 8
WEBM_MAX_EXTRAS = 16

WEBM_CORE_STATES = (
    "idle",
    "running",
    "poke",
    "success",
    "waving",
    "waiting",
    "failed",
    "dragging",
)
WEBM_ALL_STATES = WEBM_CORE_STATES + ("review",)

ID_EBML = 0x1A45DFA3
ID_DOC_TYPE = 0x4282
ID_SEGMENT = 0x18538067
ID_SEEK_HEAD = 0x114D9B74
ID_SEEK = 0x4DBB
ID_SEEK_ID = 0x53AB
ID_SEEK_POSITION = 0x53AC
ID_INFO = 0x1549A966
ID_TIMECODE_SCALE = 0x2AD7B1
ID_DURATION = 0x4489
ID_TRACKS = 0x1654AE6B
ID_TRACK_ENTRY = 0xAE
ID_TRACK_TYPE = 0x83
ID_CODEC_ID = 0x86
ID_VIDEO = 0xE0
ID_PIXEL_WIDTH = 0xB0
ID_PIXEL_HEIGHT = 0xBA
ID_ALPHA_MODE = 0x53C0
ID_CLUSTER = 0x1F43B675


def _vint_length(first_byte: int) -> int:
    if first_byte == 0:
        return 0
    mask = 0x80
    for length in range(1, 9):
        if (first_byte & mask) != 0:
            return length
        mask >>= 1
    return 0


def _read_element_id(buf: bytes, offset: int):
    if offset >= len(buf):
        return None
    length = _vint_length(buf[offset])
    if length == 0 or length > 4 or offset + length > len(buf):
        return None
    val = 0
    for i in range(length):
        val = (val << 8) | buf[offset + i]
    return val, length


def _read_element_size(buf: bytes, offset: int):
    if offset >= len(buf):
        return None
    length = _vint_length(buf[offset])
    if length == 0 or offset + length > len(buf):
        return None
    first_mask = 0xFF >> length
    val = buf[offset] & first_mask
    all_ones = val == first_mask
    for i in range(1, length):
        b = buf[offset + i]
        if b != 0xFF:
            all_ones = False
        val = (val << 8) | b
    return val, length, all_ones


def _read_uint(buf: bytes, start: int, size: int) -> int:
    val = 0
    for i in range(size):
        val = (val << 8) | buf[start + i]
    return val


def _read_float(buf: bytes, start: int, size: int) -> float:
    if size == 4:
        return struct.unpack(">f", buf[start : start + 4])[0]
    if size == 8:
        return struct.unpack(">d", buf[start : start + 8])[0]
    return float("nan")


def _read_ascii(buf: bytes, start: int, size: int) -> str:
    return buf[start : start + size].rstrip(b"\x00").decode("ascii", errors="replace")


def _parse_info(buf: bytes, start: int, end: int):
    timecode_scale = 1_000_000
    duration_raw = None
    pos = start
    while pos < end:
        eid = _read_element_id(buf, pos)
        if not eid:
            break
        val_id, id_len = eid
        sz = _read_element_size(buf, pos + id_len)
        if not sz or sz[2]:
            break
        size_val, sz_len, _ = sz
        d_start = pos + id_len + sz_len
        d_end = min(d_start + size_val, end)
        if val_id == ID_TIMECODE_SCALE:
            timecode_scale = _read_uint(buf, d_start, d_end - d_start)
        elif val_id == ID_DURATION:
            duration_raw = _read_float(buf, d_start, d_end - d_start)
        pos = d_end
    return timecode_scale, duration_raw


def _parse_video(buf: bytes, start: int, end: int):
    width = 0
    height = 0
    alpha_mode = 0
    pos = start
    while pos < end:
        eid = _read_element_id(buf, pos)
        if not eid:
            break
        val_id, id_len = eid
        sz = _read_element_size(buf, pos + id_len)
        if not sz or sz[2]:
            break
        size_val, sz_len, _ = sz
        d_start = pos + id_len + sz_len
        d_end = min(d_start + size_val, end)
        if val_id == ID_PIXEL_WIDTH:
            width = _read_uint(buf, d_start, d_end - d_start)
        elif val_id == ID_PIXEL_HEIGHT:
            height = _read_uint(buf, d_start, d_end - d_start)
        elif val_id == ID_ALPHA_MODE:
            alpha_mode = _read_uint(buf, d_start, d_end - d_start)
        pos = d_end
    return width, height, alpha_mode


def _parse_tracks(buf: bytes, start: int, end: int):
    pos = start
    while pos < end:
        eid = _read_element_id(buf, pos)
        if not eid:
            break
        val_id, id_len = eid
        sz = _read_element_size(buf, pos + id_len)
        if not sz or sz[2]:
            break
        size_val, sz_len, _ = sz
        d_start = pos + id_len + sz_len
        d_end = min(d_start + size_val, end)
        if val_id == ID_TRACK_ENTRY:
            track_type = 0
            codec = ""
            width = 0
            height = 0
            alpha_mode = 0
            has_video = False
            t_pos = d_start
            while t_pos < d_end:
                tid = _read_element_id(buf, t_pos)
                if not tid:
                    break
                t_val_id, t_id_len = tid
                tsz = _read_element_size(buf, t_pos + t_id_len)
                if not tsz or tsz[2]:
                    break
                t_size, t_sz_len, _ = tsz
                t_start = t_pos + t_id_len + t_sz_len
                t_end = min(t_start + t_size, d_end)
                if t_val_id == ID_TRACK_TYPE:
                    track_type = _read_uint(buf, t_start, t_end - t_start)
                elif t_val_id == ID_CODEC_ID:
                    codec = _read_ascii(buf, t_start, t_end - t_start)
                elif t_val_id == ID_VIDEO:
                    has_video = True
                    width, height, alpha_mode = _parse_video(buf, t_start, t_end)
                t_pos = t_end
            if track_type == 1 or has_video:
                return {
                    "track_type": track_type,
                    "codec": codec,
                    "width": width,
                    "height": height,
                    "alpha_mode": alpha_mode,
                }
        pos = d_end
    return None


def _parse_seek_head_info_offset(buf: bytes, start: int, end: int):
    pos = start
    while pos < end:
        eid = _read_element_id(buf, pos)
        if not eid:
            break
        val_id, id_len = eid
        sz = _read_element_size(buf, pos + id_len)
        if not sz or sz[2]:
            break
        size_val, sz_len, _ = sz
        d_start = pos + id_len + sz_len
        d_end = min(d_start + size_val, end)
        if val_id == ID_SEEK:
            seek_id = None
            seek_pos = None
            s_pos = d_start
            while s_pos < d_end:
                sid = _read_element_id(buf, s_pos)
                if not sid:
                    break
                s_val_id, s_id_len = sid
                ssz = _read_element_size(buf, s_pos + s_id_len)
                if not ssz or ssz[2]:
                    break
                s_size, s_sz_len, _ = ssz
                s_start = s_pos + s_id_len + s_sz_len
                s_end = min(s_start + s_size, d_end)
                if s_val_id == ID_SEEK_ID:
                    seek_id = _read_uint(buf, s_start, s_end - s_start)
                elif s_val_id == ID_SEEK_POSITION:
                    seek_pos = _read_uint(buf, s_start, s_end - s_start)
                s_pos = s_end
            if seek_id == ID_INFO and seek_pos is not None:
                return seek_pos
        pos = d_end
    return None


def probe_webm(buf: bytes) -> dict:
    if len(buf) < 12:
        raise ValueError("WebM 文件过小，不是有效的 EBML 容器")
    ebml_id = _read_element_id(buf, 0)
    if not ebml_id or ebml_id[0] != ID_EBML:
        raise ValueError("缺少 EBML 魔数（0x1A45DFA3），不是有效的 WebM 文件")
    ebml_sz = _read_element_size(buf, ebml_id[1])
    if not ebml_sz or ebml_sz[2]:
        raise ValueError("EBML 头部长度无效")
    ebml_start = ebml_id[1] + ebml_sz[1]
    ebml_end = min(ebml_start + ebml_sz[0], len(buf))

    doc_type = ""
    pos = ebml_start
    while pos < ebml_end:
        eid = _read_element_id(buf, pos)
        if not eid:
            break
        val_id, id_len = eid
        sz = _read_element_size(buf, pos + id_len)
        if not sz or sz[2]:
            break
        d_start = pos + id_len + sz[1]
        d_end = min(d_start + sz[0], ebml_end)
        if val_id == ID_DOC_TYPE:
            doc_type = _read_ascii(buf, d_start, d_end - d_start)
        pos = d_end
    if doc_type != "webm":
        raise ValueError(f'容器 DocType 不是 "webm"（实际：{doc_type or "空"}）')

    seg_id = _read_element_id(buf, ebml_end)
    if not seg_id or seg_id[0] != ID_SEGMENT:
        raise ValueError("缺少 WebM Segment 块")
    seg_sz = _read_element_size(buf, ebml_end + seg_id[1])
    if not seg_sz:
        raise ValueError("WebM Segment 长度无效")
    seg_start = ebml_end + seg_id[1] + seg_sz[1]
    seg_end = len(buf) if seg_sz[2] else min(seg_start + seg_sz[0], len(buf))

    info = None
    track = None
    seek_info_offset = None

    pos = seg_start
    while pos < seg_end:
        eid = _read_element_id(buf, pos)
        if not eid:
            break
        val_id, id_len = eid
        sz = _read_element_size(buf, pos + id_len)
        if not sz:
            break
        d_start = pos + id_len + sz[1]
        if val_id == ID_CLUSTER:
            if info and track:
                break
            if sz[2]:
                break
        if sz[2]:
            break
        d_end = min(d_start + sz[0], seg_end)
        if val_id == ID_SEEK_HEAD and seek_info_offset is None:
            seek_info_offset = _parse_seek_head_info_offset(buf, d_start, d_end)
        elif val_id == ID_INFO:
            info = _parse_info(buf, d_start, d_end)
        elif val_id == ID_TRACKS:
            track = _parse_tracks(buf, d_start, d_end)
        if info and track:
            break
        pos = d_end

    if not info and seek_info_offset is not None:
        target = seg_start + seek_info_offset
        if seg_start <= target < seg_end:
            eid = _read_element_id(buf, target)
            sz = _read_element_size(buf, target + eid[1]) if eid else None
            if eid and eid[0] == ID_INFO and sz and not sz[2]:
                d_start = target + eid[1] + sz[1]
                d_end = min(d_start + sz[0], seg_end)
                info = _parse_info(buf, d_start, d_end)

    if not track:
        raise ValueError("WebM 缺少视频轨道（Tracks）")
    if not info or info[1] is None or not math.isfinite(info[1]):
        raise ValueError("WebM 缺少有效的时长元数据（Info.Duration）")

    duration_ms = round((info[1] * info[0]) / 1_000_000)
    return {
        "codec": track["codec"],
        "alpha_mode": track["alpha_mode"],
        "width": track["width"],
        "height": track["height"],
        "duration_ms": duration_ms,
    }


def validate_webm_bytes(buf: bytes, label: str = "video.webm") -> dict:
    if len(buf) > WEBM_MAX_FILE_BYTES:
        raise ValueError(f"{label} 体积超过 10MB 上限")
    probe = probe_webm(buf)
    if probe["codec"] != "V_VP9":
        raise ValueError(f"{label} 视频编码必须为 V_VP9（当前：{probe['codec'] or '未知'}）")
    if probe["alpha_mode"] != 1:
        raise ValueError(f"{label} 缺少透明通道（要求 AlphaMode=1，请确认已用 yuva420p 压制）")
    w, h = probe["width"], probe["height"]
    if not (WEBM_MIN_DIMENSION <= w <= WEBM_MAX_DIMENSION and WEBM_MIN_DIMENSION <= h <= WEBM_MAX_DIMENSION):
        raise ValueError(f"{label} 分辨率 {w}×{h} 超出范围（要求 {WEBM_MIN_DIMENSION}–{WEBM_MAX_DIMENSION}）")
    dur = probe["duration_ms"]
    if not (WEBM_MIN_DURATION_MS <= dur <= WEBM_MAX_DURATION_MS):
        raise ValueError(f"{label} 时长 {dur}ms 超出范围（要求 {WEBM_MIN_DURATION_MS}–{WEBM_MAX_DURATION_MS}ms）")
    return probe


def probe_image_dimensions(buf: bytes, label: str = "cover") -> tuple[int, int]:
    if len(buf) >= 24 and buf[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack(">II", buf[16:24])
        if w > 0 and h > 0:
            return w, h
    if len(buf) >= 30 and buf[0:4] == b"RIFF" and buf[8:12] == b"WEBP":
        chunk = buf[12:16]
        if chunk == b"VP8 " and buf[23:26] == b"\x9d\x01\x2a":
            w = struct.unpack("<H", buf[26:28])[0] & 0x3FFF
            h = struct.unpack("<H", buf[28:30])[0] & 0x3FFF
            if w > 0 and h > 0:
                return w, h
        elif chunk == b"VP8L" and buf[20] == 0x2F:
            bits = struct.unpack("<I", buf[21:25])[0]
            w = (bits & 0x3FFF) + 1
            h = ((bits >> 14) & 0x3FFF) + 1
            if w > 0 and h > 0:
                return w, h
        elif chunk == b"VP8X":
            w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
            h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
            if w > 0 and h > 0:
                return w, h
    raise ValueError(f"{label} 不是有效的 PNG 或 WebP 图片")


def _matches_ratio(dim: tuple[int, int], target_ratio: float, tolerance: float = WEBM_ASPECT_TOLERANCE) -> bool:
    w, h = dim
    if w <= 0 or h <= 0 or target_ratio <= 0:
        return False
    r = w / h
    return abs(r - target_ratio) / max(r, target_ratio) <= tolerance


def classify_webm_aspect(dim: tuple[int, int], tolerance: float = WEBM_ASPECT_TOLERANCE) -> str | None:
    for aspect, ratio in _WEBM_ASPECT_RATIOS.items():
        if _matches_ratio(dim, ratio, tolerance):
            return aspect
    return None


def is_square_aspect(dim: tuple[int, int], tolerance: float = WEBM_ASPECT_TOLERANCE) -> bool:
    return _matches_ratio(dim, 1.0, tolerance)


def is_safe_rel_path(rel: object) -> bool:
    if not isinstance(rel, str) or not rel:
        return False
    if "\0" in rel or "\\" in rel or rel.startswith("/"):
        return False
    if len(rel) >= 2 and rel[1] == ":" and rel[0].isalpha():
        return False
    return all(seg not in ("", ".", "..") for seg in rel.split("/"))


def parse_webm_pet_json(raw: object) -> dict:
    if not isinstance(raw, dict) or raw.get("format") != WEBM_BODY_FORMAT:
        raise ValueError(f'pet.json 缺少 "format": "{WEBM_BODY_FORMAT}"')
    if raw.get("version") != WEBM_BODY_VERSION:
        raise ValueError(f"pet.json version 不支持（要求 {WEBM_BODY_VERSION}）")
    cover = raw.get("cover")
    if not is_safe_rel_path(cover) or not (cover.lower().endswith(".webp") or cover.lower().endswith(".png")):
        raise ValueError("pet.json cover 必须是安全的 .webp 或 .png 相对路径")
    states_raw = raw.get("states")
    if not isinstance(states_raw, dict):
        raise ValueError("pet.json states 必须是对象")

    allowed = set(WEBM_ALL_STATES)
    states: dict[str, list[str]] = {}
    for key, val in states_raw.items():
        if key not in allowed:
            raise ValueError(f"pet.json states 包含未知状态：{key}")
        items = [val] if isinstance(val, str) else val if isinstance(val, list) else None
        if not items:
            raise ValueError(f"pet.json states.{key} 必须是非空路径或路径数组")
        deduped = []
        seen = set()
        for item in items:
            if not is_safe_rel_path(item) or not item.lower().endswith(".webm"):
                raise ValueError(f"pet.json states.{key} 包含非法 .webm 路径：{item}")
            if item not in seen:
                seen.add(item)
                deduped.append(item)
        if len(deduped) > WEBM_MAX_VARIANTS_PER_STATE:
            raise ValueError(f"pet.json states.{key} 变体数量超过上限（{WEBM_MAX_VARIANTS_PER_STATE}）")
        states[key] = deduped

    extras: list[str] = []
    if "extras" in raw and raw["extras"] is not None:
        if not isinstance(raw["extras"], list):
            raise ValueError("pet.json extras 必须是字符串数组")
        seen = set()
        for item in raw["extras"]:
            if not is_safe_rel_path(item) or not item.lower().endswith(".webm"):
                raise ValueError(f"pet.json extras 包含非法 .webm 路径：{item}")
            if item not in seen:
                seen.add(item)
                extras.append(item)
        if len(extras) > WEBM_MAX_EXTRAS:
            raise ValueError(f"pet.json extras 数量超过上限（{WEBM_MAX_EXTRAS}）")

    return {"format": WEBM_BODY_FORMAT, "version": WEBM_BODY_VERSION, "cover": cover, "states": states, "extras": extras}


def missing_webm_core_states(states: dict[str, list[str]]) -> list[str]:
    return [s for s in WEBM_CORE_STATES if not states.get(s)]
