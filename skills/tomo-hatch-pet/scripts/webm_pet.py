#!/usr/bin/env python3
"""webm_pet.py — tomo-webm 桌宠身体段制作与校验脚本（依赖 ffmpeg + Pillow）。

子命令：
  cover    从基准静图生成 12:13 透明 cover.webp（默认 384×416，脚底居中 contain）
  convert  将纯色幕布视频抠像去色溢并压制为透明 VP9 WebM（yuva420p），并用 EBML 头自检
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


def _parse_bg_chroma(bg: Optional[str], chroma: str) -> Tuple[str, str]:
    """根据 --bg 或 --chroma 推导 ffmpeg chromakey 颜色与 despill 通道。"""
    if bg == "blue":
        color = "0x0000FF"
    elif bg == "green":
        color = "0x00FF00"
    else:
        color = chroma
    low = color.lower().replace("#", "0x")
    despill = (
        "blue"
        if low in ("0x0000ff", "blue")
        or (low.startswith("0x") and len(low) == 8 and int(low[6:8], 16) > int(low[4:6], 16))
        else "green"
    )
    return color, despill


def cmd_cover(args: argparse.Namespace) -> None:
    src = Path(args.input)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    margin = max(0.0, min(0.35, float(args.margin)))
    with Image.open(src) as img:
        rgba = img.convert("RGBA")
        # 裁切透明边缘，按 12:13 脚底居中 contain 放到目标画布（可预留顶部与左右动作安全边距）
        bbox = rgba.getbbox()
        if bbox:
            rgba = rgba.crop(bbox)
        tw, th = args.width, args.height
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
    out.parent.mkdir(parents=True, exist_ok=True)

    tw, th = args.width, args.height
    chroma_color, despill_type = _parse_bg_chroma(args.bg, args.chroma)
    filters = []
    if not args.already_transparent:
        filters.append(f"chromakey={chroma_color}:{args.similarity}:{args.blend}")
        filters.append(f"despill=type={despill_type}:mix=0.5:expand=0")
    if args.crop_12x13:
        # 从居中垫有 12:13 画面的 9:16 / 16:9 / 1:1 视频中裁出精确 12:13 区域，避免画面被缩成细条
        filters.append("crop='min(iw,ih*12/13)':'min(ih,iw*13/12)':'(iw-ow)/2':'(ih-oh)/2'")
    filters.extend([
        "format=yuva420p",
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
    print(json.dumps({"ok": True, "out": str(out), **probe}, ensure_ascii=False))


def cmd_package(args: argparse.Namespace) -> None:
    src_dir = Path(args.source_dir)
    out_dir = Path(args.out_dir)
    cover = next((src_dir / n for n in ("cover.webp", "cover.png") if (src_dir / n).is_file()), None)
    if not cover:
        raise ValueError(f"{src_dir} 下缺少 cover.webp 或 cover.png")
    with Image.open(cover) as im:
        cw, ch = im.size
    cover_ratio = cw / ch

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
            vr = probe["width"] / probe["height"]
            if abs(vr - cover_ratio) / max(vr, cover_ratio) > 0.01:
                raise ValueError(f"{p.name} 与 {cover.name} 宽高比不一致")
            rels.append(f"states/{p.name}")
        if rels:
            states[state] = rels[0] if len(rels) == 1 else rels

    missing = [s for s in WEBM_CORE_STATES if s not in states]
    if missing and not args.allow_partial:
        raise ValueError(f"缺少 7+1 核心动作：{' / '.join(missing)}")

    extras: list[str] = []
    for p in sorted(states_dir.glob("extra-*.webm")):
        probe = probe_webm_file(p)
        vr = probe["width"] / probe["height"]
        if abs(vr - cover_ratio) / max(vr, cover_ratio) > 0.01:
            raise ValueError(f"{p.name} 与 {cover.name} 宽高比不一致")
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

    p_cover = sub.add_parser("cover", help="生成 12:13 透明 cover.webp")
    p_cover.add_argument("--input", required=True)
    p_cover.add_argument("--out", required=True)
    p_cover.add_argument("--width", type=int, default=384)
    p_cover.add_argument("--height", type=int, default=416)
    p_cover.add_argument("--margin", type=float, default=0.0, help="四周动作安全留白比例（0~0.35）")

    p_conv = sub.add_parser("convert", help="纯色幕布抠像并压制透明 VP9 WebM")
    p_conv.add_argument("--input", required=True)
    p_conv.add_argument("--out", required=True)
    p_conv.add_argument("--bg", choices=("green", "blue"), default=None, help="快捷幕布色：green (#00FF00) 或 blue (#0000FF)")
    p_conv.add_argument("--chroma", default="0x00FF00")
    p_conv.add_argument("--similarity", type=float, default=0.14)
    p_conv.add_argument("--blend", type=float, default=0.04)
    p_conv.add_argument("--width", type=int, default=384)
    p_conv.add_argument("--height", type=int, default=416)
    p_conv.add_argument("--fps", type=int, default=24)
    p_conv.add_argument("--bitrate", default="450k")
    p_conv.add_argument("--crf", type=int, default=28)
    p_conv.add_argument("--duration", type=float, default=None, help="可选最大截取秒数（需满足 0.3~15 秒上限）")
    p_conv.add_argument("--crop-12x13", action="store_true", help="按居中 12:13 画幅裁切输入视频（适配 9:16/16:9 模型输出）")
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
