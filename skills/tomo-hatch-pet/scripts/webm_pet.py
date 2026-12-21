#!/usr/bin/env python3
"""webm_pet.py — tomo-webm 桌宠身体段制作与校验脚本（依赖 ffmpeg + Pillow）。

子命令：
  cover    从基准静图生成 1:1 透明 cover.webp（默认 432×432，脚底居中）
  convert  将纯色幕布视频抠像去色溢并压制为透明 VP9 WebM（yuva420p），含越界拦截与 EBML 头自检
  package  校验 cover + states/*.webm，生成 pet.json 并落盘到角色目录
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import struct
import subprocess
import sys
from pathlib import Path
from typing import Optional, Tuple

from PIL import Image

WEBM_CORE_STATES = ("idle", "running", "poke", "success", "waving", "waiting", "failed", "dragging")
WEBM_ALL_STATES = WEBM_CORE_STATES + ("review",)

WEBM_ASPECT_TOLERANCE = 0.01
# 仅用于输入原视频画幅识别：如 480×864 对齐 16/32 倍数时相对 9:16 误差约 1.23%
SOURCE_ASPECT_TOLERANCE = 0.03
WEBM_ALLOWED_ASPECTS = ("1:1", "3:4", "4:3")
ASPECT_RATIOS: dict[str, float] = {
    "1:1": 1.0,
    "3:4": 3.0 / 4.0,
    "4:3": 4.0 / 3.0,
}
_SOURCE_ONLY_ASPECT_RATIOS: dict[str, float] = {
    "9:16": 9.0 / 16.0,
    "16:9": 16.0 / 9.0,
}
DEFAULT_ASPECT = "1:1"
DEFAULT_SHORT_SIDE = 432
ASPECT_PRESETS: dict[str, Tuple[int, int]] = {
    "1:1": (DEFAULT_SHORT_SIDE, DEFAULT_SHORT_SIDE),
    "3:4": (DEFAULT_SHORT_SIDE, DEFAULT_SHORT_SIDE * 4 // 3),
    "4:3": (DEFAULT_SHORT_SIDE * 4 // 3, DEFAULT_SHORT_SIDE),
}

OOB_ALPHA_THRESHOLD = 128
OOB_MIN_AREA_RATIO = 0.0005
OOB_MIN_PIXELS = 20
EDGE_STRIP_PX = 2
EDGE_MIN_PIXELS = 10
INSPECT_FPS = 10


def _matches_ratio(w: int, h: int, target_ratio: float, tolerance: float = WEBM_ASPECT_TOLERANCE) -> bool:
    if w <= 0 or h <= 0 or target_ratio <= 0:
        return False
    r = w / h
    return abs(r - target_ratio) / max(r, target_ratio) <= tolerance


def classify_aspect(w: int, h: int, tolerance: float = WEBM_ASPECT_TOLERANCE) -> Optional[str]:
    """返回匹配的规范画幅档位（'1:1' / '3:4' / '4:3'），不匹配返回 None。"""
    for aspect, ratio in ASPECT_RATIOS.items():
        if _matches_ratio(w, h, ratio, tolerance):
            return aspect
    return None


def _classify_source_aspect(w: int, h: int, tolerance: float = SOURCE_ASPECT_TOLERANCE) -> Optional[str]:
    """识别输入原视频画幅：除规范档位外，亦识别 Veo 等后端原生输出的 9:16 / 16:9。"""
    hit = classify_aspect(w, h, tolerance)
    if hit is not None:
        return hit
    for aspect, ratio in _SOURCE_ONLY_ASPECT_RATIOS.items():
        if _matches_ratio(w, h, ratio, tolerance):
            return aspect
    return None


def is_square_aspect(w: int, h: int, tolerance: float = WEBM_ASPECT_TOLERANCE) -> bool:
    return _matches_ratio(w, h, 1.0, tolerance)


def aspect_dimensions(aspect: str, size: int = DEFAULT_SHORT_SIDE) -> Tuple[int, int]:
    """按画幅档位与短边推导精确像素尺寸（要求偶数；3:4/4:3 额外要求为 3 的倍数）。"""
    if aspect not in ASPECT_RATIOS:
        raise ValueError(f"不支持的画幅 {aspect!r}；仅允许 {' / '.join(WEBM_ALLOWED_ASPECTS)}")
    s = int(size)
    if s <= 0 or s % 2 != 0:
        raise ValueError(f"--size 必须是正偶数（收到：{size}）")
    if aspect == "1:1":
        dims = (s, s)
    else:
        if s % 3 != 0:
            raise ValueError(f"画幅 {aspect} 的 --size 必须是 3 的倍数且为偶数（如 360 / 432 / 540，收到：{size}）")
        long_side = s * 4 // 3
        dims = (s, long_side) if aspect == "3:4" else (long_side, s)
    if not (128 <= dims[0] <= 1920 and 128 <= dims[1] <= 1920):
        raise ValueError(f"推导分辨率 {dims[0]}×{dims[1]} 超出 128–1920 范围")
    return dims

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


def _vint_len(b: int) -> int:
    if b == 0:
        return 0
    m = 0x80
    for i in range(1, 9):
        if b & m:
            return i
        m >>= 1
    return 0


def _read_id(buf: bytes, off: int):
    if off >= len(buf):
        return None
    l = _vint_len(buf[off])
    if l == 0 or l > 4 or off + l > len(buf):
        return None
    v = 0
    for i in range(l):
        v = (v << 8) | buf[off + i]
    return v, l


def _read_sz(buf: bytes, off: int):
    if off >= len(buf):
        return None
    l = _vint_len(buf[off])
    if l == 0 or off + l > len(buf):
        return None
    mask = 0xFF >> l
    v = buf[off] & mask
    unk = v == mask
    for i in range(1, l):
        b = buf[off + i]
        if b != 0xFF:
            unk = False
        v = (v << 8) | b
    return v, l, unk


def _uint(buf: bytes, s: int, n: int) -> int:
    v = 0
    for i in range(n):
        v = (v << 8) | buf[s + i]
    return v


def probe_webm_file(path: Path) -> dict:
    buf = path.read_bytes()
    if len(buf) > 10 * 1024 * 1024:
        raise ValueError(f"{path} 超过 10MB 上限")
    eid = _read_id(buf, 0)
    if not eid or eid[0] != ID_EBML:
        raise ValueError(f"{path} 缺少 EBML 魔数")
    esz = _read_sz(buf, eid[1])
    if not esz or esz[2]:
        raise ValueError(f"{path} EBML 头部无效")
    ebml_end = min(eid[1] + esz[1] + esz[0], len(buf))
    doc_type = ""
    pos = eid[1] + esz[1]
    while pos < ebml_end:
        i = _read_id(buf, pos)
        if not i:
            break
        s = _read_sz(buf, pos + i[1])
        if not s or s[2]:
            break
        ds, de = pos + i[1] + s[1], min(pos + i[1] + s[1] + s[0], ebml_end)
        if i[0] == ID_DOC_TYPE:
            doc_type = buf[ds:de].rstrip(b"\x00").decode("ascii", errors="replace")
        pos = de
    if doc_type != "webm":
        raise ValueError(f"{path} DocType={doc_type!r} != 'webm'")

    seg_id = _read_id(buf, ebml_end)
    if not seg_id or seg_id[0] != ID_SEGMENT:
        raise ValueError(f"{path} 缺少 Segment")
    seg_sz = _read_sz(buf, ebml_end + seg_id[1])
    if not seg_sz:
        raise ValueError(f"{path} Segment 无效")
    seg_start = ebml_end + seg_id[1] + seg_sz[1]
    seg_end = len(buf) if seg_sz[2] else min(seg_start + seg_sz[0], len(buf))

    info = None
    track = None
    seek_info = None
    pos = seg_start
    while pos < seg_end:
        i = _read_id(buf, pos)
        if not i:
            break
        s = _read_sz(buf, pos + i[1])
        if not s:
            break
        if i[0] == ID_CLUSTER and ((info and track) or s[2]):
            break
        if s[2]:
            break
        ds, de = pos + i[1] + s[1], min(pos + i[1] + s[1] + s[0], seg_end)
        if i[0] == ID_INFO:
            info = _parse_info(buf, ds, de)
        elif i[0] == ID_TRACKS:
            track = _parse_tracks(buf, ds, de)
        elif i[0] == ID_SEEK_HEAD and seek_info is None:
            seek_info = _parse_seek_info(buf, ds, de)
        if info and track:
            break
        pos = de

    if not info and seek_info is not None and seg_start <= seg_start + seek_info < seg_end:
        t = seg_start + seek_info
        i = _read_id(buf, t)
        s = _read_sz(buf, t + i[1]) if i else None
        if i and i[0] == ID_INFO and s and not s[2]:
            info = _parse_info(buf, t + i[1] + s[1], min(t + i[1] + s[1] + s[0], seg_end))

    if not track:
        raise ValueError(f"{path} 缺少视频轨道")
    if not info or info[1] is None or not math.isfinite(info[1]):
        raise ValueError(f"{path} 缺少 Duration")
    dur_ms = round((info[1] * info[0]) / 1_000_000)
    if track["codec"] != "V_VP9":
        raise ValueError(f"{path} 编码必须为 V_VP9（实际：{track['codec']}）")
    if track["alpha_mode"] != 1:
        raise ValueError(f"{path} AlphaMode={track['alpha_mode']} != 1（缺少透明通道）")
    if not (128 <= track["width"] <= 1920 and 128 <= track["height"] <= 1920):
        raise ValueError(f"{path} 分辨率超出 128–1920 范围：{track['width']}×{track['height']}")
    if not (300 <= dur_ms <= 15_000):
        raise ValueError(f"{path} 时长超出 300–15000ms 范围：{dur_ms}ms")
    return {**track, "duration_ms": dur_ms}


def _parse_info(buf: bytes, start: int, end: int):
    scale, dur = 1_000_000, None
    pos = start
    while pos < end:
        i = _read_id(buf, pos)
        if not i:
            break
        s = _read_sz(buf, pos + i[1])
        if not s or s[2]:
            break
        ds, de = pos + i[1] + s[1], min(pos + i[1] + s[1] + s[0], end)
        if i[0] == ID_TIMECODE_SCALE:
            scale = _uint(buf, ds, de - ds)
        elif i[0] == ID_DURATION:
            n = de - ds
            dur = struct.unpack(">f" if n == 4 else ">d", buf[ds:de])[0] if n in (4, 8) else float("nan")
        pos = de
    return scale, dur


def _parse_tracks(buf: bytes, start: int, end: int):
    pos = start
    while pos < end:
        i = _read_id(buf, pos)
        if not i:
            break
        s = _read_sz(buf, pos + i[1])
        if not s or s[2]:
            break
        ds, de = pos + i[1] + s[1], min(pos + i[1] + s[1] + s[0], end)
        if i[0] == ID_TRACK_ENTRY:
            tt, codec, w, h, alpha, has_v = 0, "", 0, 0, 0, False
            p = ds
            while p < de:
                ti = _read_id(buf, p)
                if not ti:
                    break
                ts = _read_sz(buf, p + ti[1])
                if not ts or ts[2]:
                    break
                tds, tde = p + ti[1] + ts[1], min(p + ti[1] + ts[1] + ts[0], de)
                if ti[0] == ID_TRACK_TYPE:
                    tt = _uint(buf, tds, tde - tds)
                elif ti[0] == ID_CODEC_ID:
                    codec = buf[tds:tde].rstrip(b"\x00").decode("ascii", errors="replace")
                elif ti[0] == ID_VIDEO:
                    has_v = True
                    vp = tds
                    while vp < tde:
                        vi = _read_id(buf, vp)
                        if not vi:
                            break
                        vs = _read_sz(buf, vp + vi[1])
                        if not vs or vs[2]:
                            break
                        vds, vde = vp + vi[1] + vs[1], min(vp + vi[1] + vs[1] + vs[0], tde)
                        if vi[0] == ID_PIXEL_WIDTH:
                            w = _uint(buf, vds, vde - vds)
                        elif vi[0] == ID_PIXEL_HEIGHT:
                            h = _uint(buf, vds, vde - vds)
                        elif vi[0] == ID_ALPHA_MODE:
                            alpha = _uint(buf, vds, vde - vds)
                        vp = vde
                p = tde
            if tt == 1 or has_v:
                return {"codec": codec, "width": w, "height": h, "alpha_mode": alpha}
        pos = de
    return None


def _parse_seek_info(buf: bytes, start: int, end: int):
    pos = start
    while pos < end:
        i = _read_id(buf, pos)
        if not i:
            break
        s = _read_sz(buf, pos + i[1])
        if not s or s[2]:
            break
        ds, de = pos + i[1] + s[1], min(pos + i[1] + s[1] + s[0], end)
        if i[0] == ID_SEEK:
            sid, spos = None, None
            p = ds
            while p < de:
                si = _read_id(buf, p)
                if not si:
                    break
                ss = _read_sz(buf, p + si[1])
                if not ss or ss[2]:
                    break
                sds, sde = p + si[1] + ss[1], min(p + si[1] + ss[1] + ss[0], de)
                if si[0] == ID_SEEK_ID:
                    sid = _uint(buf, sds, sde - sds)
                elif si[0] == ID_SEEK_POSITION:
                    spos = _uint(buf, sds, sde - sds)
                p = sde
            if sid == ID_INFO and spos is not None:
                return spos
        pos = de
    return None


def _parse_bg_chroma(bg: Optional[str], chroma: str) -> Tuple[str, Optional[str]]:
    """根据 --bg 或 --chroma 推导 ffmpeg chromakey 颜色与 despill 通道（仅绿/蓝主导色启用）。"""
    if bg == "blue":
        return "0x0000FF", "blue"
    if bg == "green":
        return "0x00FF00", "green"

    color = chroma
    low = color.strip().lower().replace("#", "0x")
    if low == "green":
        return color, "green"
    if low == "blue":
        return color, "blue"
    if low.startswith("0x") and len(low) == 8:
        try:
            r, g, b = int(low[2:4], 16), int(low[4:6], 16), int(low[6:8], 16)
        except ValueError:
            return color, None
        if g > r and g > b:
            return color, "green"
        if b > r and b > g:
            return color, "blue"
    return color, None


def _probe_video_dimensions(src: Path) -> Tuple[int, int]:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        raise RuntimeError("未找到 ffprobe，请先安装 ffmpeg（含 ffprobe）并加入 PATH")
    res = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "json",
            str(src),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if res.returncode != 0:
        raise RuntimeError(f"ffprobe 读取视频尺寸失败：{src}\n{res.stderr[-400:]}")
    data = json.loads(res.stdout or "{}")
    streams = data.get("streams") or []
    if not streams or not streams[0].get("width") or not streams[0].get("height"):
        raise ValueError(f"无法读取视频分辨率：{src}")
    return int(streams[0]["width"]), int(streams[0]["height"])


def _count_fg(alpha_img: Image.Image, box: Tuple[int, int, int, int]) -> int:
    x0, y0, x1, y1 = box
    if x1 <= x0 or y1 <= y0:
        return 0
    return sum(alpha_img.crop(box).histogram()[OOB_ALPHA_THRESHOLD + 1 :])


def _resolve_convert_target(args: argparse.Namespace) -> Tuple[int, int, Optional[str], int]:
    """返回 (width, height, target_aspect, size_for_hint)。"""
    raw_w = getattr(args, "width", None)
    raw_h = getattr(args, "height", None)
    raw_aspect = getattr(args, "aspect", None)
    raw_size = getattr(args, "size", None)
    size = int(raw_size) if raw_size is not None else DEFAULT_SHORT_SIDE

    if (raw_w is None) != (raw_h is None):
        raise ValueError("--width 与 --height 必须同时指定")
    if raw_w is not None and raw_h is not None:
        tw, th = int(raw_w), int(raw_h)
        if not (128 <= tw <= 1920 and 128 <= th <= 1920):
            raise ValueError(f"输出分辨率 {tw}×{th} 超出 128–1920 范围")
        aspect = raw_aspect or classify_aspect(tw, th)
        return tw, th, aspect, min(tw, th)

    aspect = raw_aspect or DEFAULT_ASPECT
    tw, th = aspect_dimensions(aspect, size)
    return tw, th, aspect, size


def _despill_filter(despill_type: Optional[str]) -> Optional[str]:
    if despill_type is None:
        return None
    # FFmpeg despill 默认 green=-1、blue=0；蓝幕不显式覆盖会保留蓝边并误扣绿色通道
    if despill_type == "blue":
        return "despill=type=blue:mix=0.5:expand=0:green=0:blue=-1"
    return f"despill=type={despill_type}:mix=0.5:expand=0"


def _inspect_foreground_alpha(
    ffmpeg: str,
    src: Path,
    *,
    iw: int,
    ih: int,
    tw: int,
    th: int,
    bg: Optional[str],
    chroma: str,
    similarity: float,
    blend: float,
    duration: Optional[float],
    already_transparent: bool,
    crop_mode: Optional[str],
) -> dict:
    """抽样检查抠像后 alpha：裁切框外越界（拦截）与最终画幅上/左/右 2px 贴边（告警）。"""
    chroma_color, despill_type = _parse_bg_chroma(bg, chroma)
    filters = []
    if not already_transparent:
        filters.append(f"chromakey={chroma_color}:{similarity}:{blend}")
        despill = _despill_filter(despill_type)
        if despill:
            filters.append(despill)
    filters.extend([
        "format=yuva420p",
        "lutyuv=a='if(lt(val,8),0,val)'",
        f"fps={INSPECT_FPS}",
        "alphaextract",
        "format=gray",
    ])
    cmd = [ffmpeg, "-v", "error", "-i", str(src)]
    if duration is not None:
        cmd.extend(["-t", str(duration)])
    cmd.extend(["-vf", ",".join(filters), "-f", "rawvideo", "-"])

    res = subprocess.run(cmd, capture_output=True)
    if res.returncode != 0:
        err = res.stderr.decode("utf-8", errors="replace")[-600:]
        raise RuntimeError(f"ffmpeg 抽帧检测失败：\n{err}")

    frame_bytes = iw * ih
    raw = res.stdout
    n_frames = len(raw) // frame_bytes
    if n_frames == 0:
        return {"oob": {}, "edge": {"top": 0, "left": 0, "right": 0}, "framesChecked": 0}

    if crop_mode == "center_v_square":
        cx0, cy0, cw, ch = 0, (ih - iw) // 2, iw, iw
    elif crop_mode == "center_square":
        cx0, cy0, cw, ch = (iw - ih) // 2, 0, ih, ih
    elif crop_mode == "center_v_3x4":
        ch = min(ih, iw * 4 // 3)
        cx0, cy0, cw = 0, (ih - ch) // 2, iw
    elif crop_mode == "center_4x3":
        cw = min(iw, ih * 4 // 3)
        cx0, cy0, ch = (iw - cw) // 2, 0, ih
    else:
        cx0, cy0, cw, ch = 0, 0, iw, ih

    border_x = max(EDGE_STRIP_PX, round(EDGE_STRIP_PX * cw / tw))
    border_y = max(EDGE_STRIP_PX, round(EDGE_STRIP_PX * ch / th))
    border_x = min(border_x, cw)
    border_y = min(border_y, ch)

    max_oob = {"top": 0, "bottom": 0, "left": 0, "right": 0}
    max_edge = {"top": 0, "left": 0, "right": 0}
    max_bottom = -1
    for idx in range(n_frames):
        buf = raw[idx * frame_bytes : (idx + 1) * frame_bytes]
        alpha = Image.frombytes("L", (iw, ih), buf)
        inner_mask = alpha.crop((cx0, cy0, cx0 + cw, cy0 + ch)).point(
            lambda v: 255 if v > OOB_ALPHA_THRESHOLD else 0
        )
        inner_bbox = inner_mask.getbbox()
        if inner_bbox and inner_bbox[3] > max_bottom:
            max_bottom = inner_bbox[3]
        if crop_mode in ("center_v_square", "center_v_3x4"):
            top_oob = _count_fg(alpha, (0, 0, iw, cy0))
            bottom_oob = _count_fg(alpha, (0, cy0 + ch, iw, ih))
            if top_oob > max_oob["top"]:
                max_oob["top"] = top_oob
            if bottom_oob > max_oob["bottom"]:
                max_oob["bottom"] = bottom_oob
        elif crop_mode in ("center_square", "center_4x3"):
            left_oob = _count_fg(alpha, (0, 0, cx0, ih))
            right_oob = _count_fg(alpha, (cx0 + cw, 0, iw, ih))
            if left_oob > max_oob["left"]:
                max_oob["left"] = left_oob
            if right_oob > max_oob["right"]:
                max_oob["right"] = right_oob

        top_edge = _count_fg(alpha, (cx0, cy0, cx0 + cw, cy0 + border_y))
        left_edge = _count_fg(alpha, (cx0, cy0, cx0 + border_x, cy0 + ch))
        right_edge = _count_fg(alpha, (cx0 + cw - border_x, cy0, cx0 + cw, cy0 + ch))
        if top_edge > max_edge["top"]:
            max_edge["top"] = top_edge
        if left_edge > max_edge["left"]:
            max_edge["left"] = left_edge
        if right_edge > max_edge["right"]:
            max_edge["right"] = right_edge

    bottom_gap = ch - max_bottom if max_bottom > 0 else 0
    return {
        "oob": max_oob,
        "edge": max_edge,
        "framesChecked": n_frames,
        "cropHeight": ch,
        "bottomGap": bottom_gap,
    }


def cmd_cover(args: argparse.Namespace) -> None:
    src = Path(args.input)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    margin = max(0.0, min(0.35, float(args.margin)))
    raw_w = getattr(args, "width", None)
    raw_h = getattr(args, "height", None)
    if (raw_w is None) != (raw_h is None):
        raise ValueError("--width 与 --height 必须同时指定")
    if raw_w is not None and raw_h is not None:
        tw, th = int(raw_w), int(raw_h)
        if not is_square_aspect(tw, th):
            raise ValueError(f"cover 宽高比必须为 1:1（误差 ≤ 1%），收到 {tw}×{th}")
    else:
        size = int(getattr(args, "size", None) or DEFAULT_SHORT_SIDE)
        tw, th = aspect_dimensions("1:1", size)
    with Image.open(src) as img:
        rgba = img.convert("RGBA")
        # 裁切透明边缘，按 1:1 脚底居中 contain 放到目标画布（保留顶部与左右动作安全边距）
        bbox = rgba.getbbox()
        if bbox:
            rgba = rgba.crop(bbox)
        avail_w = max(1, round(tw * (1.0 - 2.0 * margin)))
        avail_h = max(1, round(th * (1.0 - margin)))
        scale = min(avail_w / rgba.width, avail_h / rgba.height)
        nw = max(1, round(rgba.width * scale))
        nh = max(1, round(rgba.height * scale))
        resized = rgba.resize((nw, nh), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
        canvas.paste(resized, ((tw - nw) // 2, th - nh), resized)
        canvas.save(out, format="WEBP", quality=92, method=6)
    print(json.dumps({"ok": True, "cover": str(out), "width": tw, "height": th}, ensure_ascii=False))


def cmd_convert(args: argparse.Namespace) -> None:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("未找到 ffmpeg，请先安装 ffmpeg 并加入 PATH")
    src = Path(args.input)
    out = Path(args.out)

    tw, th, target_aspect, size_hint = _resolve_convert_target(args)
    iw, ih = _probe_video_dimensions(src)
    src_aspect = _classify_source_aspect(iw, ih)

    crop_mode: Optional[str] = None
    crop_filter: Optional[str] = None
    if target_aspect == "1:1" and src_aspect in ("3:4", "9:16"):
        crop_mode = "center_v_square"
        crop_filter = "crop=iw:iw:0:(ih-iw)/2"
    elif target_aspect == "1:1" and src_aspect in ("4:3", "16:9"):
        crop_mode = "center_square"
        crop_filter = "crop=ih:ih:(iw-ih)/2:0"
    elif target_aspect == "3:4" and src_aspect == "9:16":
        crop_mode = "center_v_3x4"
        crop_filter = "crop=iw:iw*4/3:0:(ih-iw*4/3)/2"
    elif target_aspect == "4:3" and src_aspect == "16:9":
        crop_mode = "center_4x3"
        crop_filter = "crop=ih*4/3:ih:(iw-ih*4/3)/2:0"

    inspection = _inspect_foreground_alpha(
        ffmpeg,
        src,
        iw=iw,
        ih=ih,
        tw=tw,
        th=th,
        bg=args.bg,
        chroma=args.chroma,
        similarity=args.similarity,
        blend=args.blend,
        duration=args.duration,
        already_transparent=args.already_transparent,
        crop_mode=crop_mode,
    )

    if crop_mode is not None:
        min_oob = max(OOB_MIN_PIXELS, math.ceil(iw * ih * OOB_MIN_AREA_RATIO))
        oob = inspection["oob"]
        hit_dirs = [d for d in ("top", "bottom", "left", "right") if oob.get(d, 0) >= min_oob]
        if hit_dirs:
            dir_labels = {"top": "顶部", "bottom": "底部", "left": "左侧", "right": "右侧"}
            detail = "、".join(f"{dir_labels[d]}({oob[d]} px)" for d in hit_dirs)
            if crop_mode in ("center_v_square", "center_square"):
                suggest_aspect = "3:4" if crop_mode == "center_v_square" else "4:3"
                bg_flag = f"--bg {args.bg}" if args.bg else f"--chroma {args.chroma}"
                reuse_cmd = (
                    f"python skills/tomo-hatch-pet/scripts/webm_pet.py convert "
                    f'--input "{src}" --out "{out}" {bg_flag} '
                    f"--aspect {suggest_aspect} --size {size_hint}"
                )
                raise ValueError(
                    f"前景越界拦截：{src.name}（{iw}×{ih}）裁切为 1:1 时在 {detail} 检测到有效前景"
                    f"（阈值 ≥ {min_oob} px），已中止转码且未生成 {out.name}。\n"
                    f"可直接复用已有原视频并改用 --aspect {suggest_aspect} 重转，无需重新调用图生视频 API：\n"
                    f"  {reuse_cmd}"
                )
            raise ValueError(
                f"前景越界拦截：{src.name}（{iw}×{ih}）裁切为 {target_aspect} 时在 {detail} 检测到有效前景"
                f"（阈值 ≥ {min_oob} px），已中止转码且未生成 {out.name}。\n"
                f"请先向用户展示该原视频，经用户确认后再调整动作幅面或重新生成。"
            )

    edge = inspection["edge"]
    edge_clipped = {k: v >= EDGE_MIN_PIXELS for k, v in edge.items()}
    has_edge_clip = any(edge_clipped.values())
    if has_edge_clip:
        clipped_detail = "、".join(f"{k}({edge[k]} px)" for k, v in edge_clipped.items() if v)
        print(
            f"[webm_pet] 警告：{out.name} 最终画幅 2px 边缘检测到贴边前景：{clipped_detail}",
            file=sys.stderr,
        )

    out.parent.mkdir(parents=True, exist_ok=True)
    chroma_color, despill_type = _parse_bg_chroma(args.bg, args.chroma)
    filters = []
    if not args.already_transparent:
        filters.append(f"chromakey={chroma_color}:{args.similarity}:{args.blend}")
        despill = _despill_filter(despill_type)
        if despill:
            filters.append(despill)
        else:
            print(
                f"[webm_pet] 警告：幕色 {chroma_color} 不是绿/蓝主导色，FFmpeg despill 不支持，已跳过溢色消除",
                file=sys.stderr,
            )
    filters.append("format=yuva420p")
    if crop_filter:
        filters.append(crop_filter)
    trimmed_bottom = 0
    if target_aspect == "3:4":
        crop_h = int(inspection.get("cropHeight") or 0)
        bottom_gap = int(inspection.get("bottomGap") or 0)
        if bottom_gap >= 2 and crop_h - bottom_gap >= 16:
            filters.append(f"crop=iw:{crop_h - bottom_gap}:0:0")
            trimmed_bottom = bottom_gap
    filters.extend([
        f"scale={tw}:{th}:force_original_aspect_ratio=decrease:flags=lanczos",
        f"pad={tw}:{th}:(ow-iw)/2:oh-ih:color=0x00000000",
        # lanczos/bicubic 会把 alpha=0 抬成 1~3；这点底噪会让按 alpha>0 取剪影的白描边把整张画布叠出一层透明膜
        "lutyuv=a='if(lt(val,8),0,val)'",
        f"fps={args.fps}",
    ])
    vf = ",".join(filters)
    cmd = [ffmpeg, "-y", "-i", str(src)]
    if args.duration is not None:
        cmd.extend(["-t", str(args.duration)])
    cmd.extend([
        "-vf", vf,
        "-c:v", "libvpx-vp9",
        "-pix_fmt", "yuva420p",
        "-b:v", args.bitrate,
        "-crf", str(args.crf),
        "-auto-alt-ref", "0",
        "-an",
        str(out),
    ])
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg 转码失败：\n{res.stderr[-800:]}")
    probe = probe_webm_file(out)
    payload: dict = {"ok": True, "out": str(out), **probe}
    if target_aspect:
        payload["aspect"] = target_aspect
    if has_edge_clip:
        payload["edgeClipped"] = edge_clipped
    if trimmed_bottom > 0:
        payload["trimmedBottomPx"] = trimmed_bottom
    print(json.dumps(payload, ensure_ascii=False))


def cmd_package(args: argparse.Namespace) -> None:
    src_dir = Path(args.source_dir)
    out_dir = Path(args.out_dir)
    cover = next((src_dir / n for n in ("cover.webp", "cover.png") if (src_dir / n).is_file()), None)
    if not cover:
        raise ValueError(f"{src_dir} 下缺少 cover.webp 或 cover.png")
    with Image.open(cover) as im:
        cw, ch = im.size
    if not is_square_aspect(cw, ch):
        raise ValueError(f"{cover.name}（{cw}×{ch}）宽高比必须为 1:1（误差 ≤ 1%）")

    states_dir = src_dir / "states"
    if not states_dir.is_dir():
        raise ValueError(f"{src_dir} 下缺少 states/ 目录")

    states: dict[str, object] = {}
    for state in WEBM_ALL_STATES:
        single = states_dir / f"{state}.webm"
        variants = sorted(states_dir.glob(f"{state}-*.webm"))
        rels: list[str] = []
        for p in ([single] if single.is_file() else []) + variants:
            probe = probe_webm_file(p)
            if classify_aspect(probe["width"], probe["height"]) is None:
                raise ValueError(
                    f"{p.name}（{probe['width']}×{probe['height']}）画幅不合法；"
                    f"仅允许 {' / '.join(WEBM_ALLOWED_ASPECTS)}（误差 ≤ 1%）"
                )
            rels.append(f"states/{p.name}")
        if rels:
            states[state] = rels[0] if len(rels) == 1 else rels

    missing = [s for s in WEBM_CORE_STATES if s not in states]
    if missing and not args.allow_partial:
        raise ValueError(f"缺少 7+1 核心动作：{' / '.join(missing)}")

    extras: list[str] = []
    for p in sorted(states_dir.glob("extra-*.webm")):
        probe = probe_webm_file(p)
        if classify_aspect(probe["width"], probe["height"]) is None:
            raise ValueError(
                f"{p.name}（{probe['width']}×{probe['height']}）画幅不合法；"
                f"仅允许 {' / '.join(WEBM_ALLOWED_ASPECTS)}（误差 ≤ 1%）"
            )
        extras.append(f"states/{p.name}")

    # 重置目标目录中的身体段文件后整体写入
    out_dir.mkdir(parents=True, exist_ok=True)
    for target_file in ("cover.webp", "cover.png", "pet.json"):
        (out_dir / target_file).unlink(missing_ok=True)
    shutil.rmtree(out_dir / "states", ignore_errors=True)

    shutil.copy2(cover, out_dir / cover.name)
    out_states = out_dir / "states"
    out_states.mkdir(parents=True, exist_ok=True)
    copied = []
    for val in states.values():
        for rel in ([val] if isinstance(val, str) else val):
            shutil.copy2(src_dir / rel, out_dir / rel)
            copied.append(rel)
    for rel in extras:
        shutil.copy2(src_dir / rel, out_dir / rel)
        copied.append(rel)

    pet_json = {
        "format": "tomo-webm",
        "version": 1,
        **({"name": args.name} if args.name else {}),
        "cover": cover.name,
        "states": states,
        **({"extras": extras} if extras else {}),
    }
    (out_dir / "pet.json").write_text(
        json.dumps(pet_json, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps({"ok": True, "outDir": str(out_dir), "missingCore": missing, "files": [cover.name, *copied]}, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="tomo-webm 身体段制作工具")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_cover = sub.add_parser("cover", help="生成 1:1 透明 cover.webp")
    p_cover.add_argument("--input", required=True)
    p_cover.add_argument("--out", required=True)
    p_cover.add_argument("--size", type=int, default=DEFAULT_SHORT_SIDE, help="1:1 边长（默认 432）")
    p_cover.add_argument("--width", type=int, default=None, help="显式覆盖输出宽度（需与 --height 同传且为 1:1）")
    p_cover.add_argument("--height", type=int, default=None, help="显式覆盖输出高度（需与 --width 同传且为 1:1）")
    p_cover.add_argument("--margin", type=float, default=0.08, help="左右与顶部动作安全留白比例（0~0.35，脚底贴底 0%%）")

    p_conv = sub.add_parser("convert", help="纯色幕布抠像并压制透明 VP9 WebM")
    p_conv.add_argument("--input", required=True)
    p_conv.add_argument("--out", required=True)
    p_conv.add_argument("--bg", choices=("green", "blue"), default=None, help="快捷幕布色：green (#00FF00) 或 blue (#0000FF)")
    p_conv.add_argument("--chroma", default="0x00FF00")
    p_conv.add_argument("--similarity", type=float, default=0.14)
    p_conv.add_argument("--blend", type=float, default=0.04)
    p_conv.add_argument("--aspect", choices=WEBM_ALLOWED_ASPECTS, default=DEFAULT_ASPECT, help="目标输出画幅（默认 1:1）")
    p_conv.add_argument("--size", type=int, default=DEFAULT_SHORT_SIDE, help="目标短边像素（默认 432，可选 360 / 540）")
    p_conv.add_argument("--width", type=int, default=None, help="显式覆盖输出宽度（需与 --height 同传）")
    p_conv.add_argument("--height", type=int, default=None, help="显式覆盖输出高度（需与 --width 同传）")
    p_conv.add_argument("--fps", type=int, default=24)
    p_conv.add_argument("--bitrate", default="450k")
    p_conv.add_argument("--crf", type=int, default=28)
    p_conv.add_argument("--duration", type=float, default=None, help="可选最大截取秒数（需满足 0.3~15 秒上限）")
    p_conv.add_argument("--already-transparent", action="store_true")

    p_pkg = sub.add_parser("package", help="校验并落盘 tomo-webm 身体段到角色目录")
    p_pkg.add_argument("--source-dir", required=True)
    p_pkg.add_argument("--out-dir", required=True)
    p_pkg.add_argument("--name", default="")
    p_pkg.add_argument("--allow-partial", action="store_true")

    args = parser.parse_args()
    if args.cmd == "cover":
        cmd_cover(args)
    elif args.cmd == "convert":
        cmd_convert(args)
    elif args.cmd == "package":
        cmd_package(args)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"[webm_pet] {exc}", file=sys.stderr)
        sys.exit(1)
