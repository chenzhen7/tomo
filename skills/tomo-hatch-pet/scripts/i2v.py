#!/usr/bin/env python3
"""i2v.py — tomo-webm 图生视频编排工具（默认先试跑 idle 验货，确认后批量生成剩余 7 态）。

动作提示词读取 <work>/prompts.json；各状态首尾帧锁定自己的基准帧
（idle/poke/success/waving/failed 共用 base.png，其余用 <work>/bases/<state>.png）。

用法：
  # 1. 检查本机可用图生视频后端与环境变量
  <py> <skill>/scripts/i2v.py check

  # 2. 把基准帧拼成总览对照图给用户确认
  <py> <skill>/scripts/i2v.py sheet --work <work>

  # 3. 先试跑 1 条 idle 动作（自动垫纯绿幕 + 抠像转码为 states/idle.webm）
  <py> <skill>/scripts/i2v.py generate --base base.png --work <work> --provider minimax

  # 4. 确认 idle 满意后，补齐剩余 7 个核心动作（已成功的自动跳过）
  <py> <skill>/scripts/i2v.py generate --base base.png --work <work> --provider minimax --all

  # 5. 经用户确认后重抽单个动作
  <py> <skill>/scripts/i2v.py generate --base base.png --work <work> --provider minimax --states poke --force
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFont

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from i2v_providers import (  # noqa: E402
    DEFAULT_POLL_INTERVAL,
    DEFAULT_POLL_TIMEOUT,
    I2VProvider,
    I2VRequest,
    PLUGIN_ERRORS,
    PROVIDER_PLUGINS,
    detect_providers,
    get_provider,
    list_providers,
    proxy_status,
    user_providers_dir,
)
import webm_pet  # noqa: E402

BG_RGB: Dict[str, Tuple[int, int, int]] = {
    "green": (0, 255, 0),
    "blue": (0, 0, 255),
}

BG_HEX: Dict[str, str] = {
    "green": "#00FF00",
    "blue": "#0000FF",
}

BG_DESC: Dict[str, str] = {
    "green": "chroma-key green (#00FF00)",
    "blue": "chroma-key blue (#0000FF)",
}

DEFAULT_NEGATIVE_PROMPT = (
    "background scenery, environment, floor, ground, horizon, shadow, cast shadow, gradient, "
    "color shift, background flicker, vignette, lighting variation, texture, particles, "
    "text, watermark, logo, extra characters, cropped, out of frame, zoom, pan, tilt, "
    "camera movement, camera shake, dolly, close-up, zoom in, style change, distortion, "
    "deformed limbs, extra hands, extra fingers, extra limbs, grabbing hand"
)

# idle 与瞬时态共用 base；其余状态/变体各自使用 bases/<state>.png
SHARED_BASE_STATES = frozenset({"idle", "poke", "success", "waving", "failed"})
# failed 按设计不传末帧（起始帧为 base，动作停在下沉姿势）
FIRST_FRAME_ONLY_STATES = frozenset({"failed"})


def state_family(state: str) -> str:
    """状态名去掉 -N 变体后缀（extra-* 仍按各自文件名独立取基准帧）。"""
    name, sep, suffix = state.rpartition("-")
    if sep and suffix.isdigit():
        return name
    return state


def resolve_base_frame(state: str, canonical_base: Path, work_dir: Path) -> Path:
    if state_family(state) in SHARED_BASE_STATES:
        return canonical_base
    path = work_dir / "bases" / f"{state}.png"
    if not path.is_file():
        raise FileNotFoundError(
            f"[{state}] 缺少专用基准帧 {path}；请先按 SKILL 步骤 3 设计并生成该动作的基准帧"
        )
    return path


def build_state_prompt(
    state: str,
    action: str,
    bg: str,
    extra_style: str = "",
    *,
    anchored: bool = True,
    aspect: str = "1:1",
) -> str:
    if aspect not in webm_pet.WEBM_ALLOWED_ASPECTS:
        raise ValueError(
            f"[{state}] 非法画幅 {aspect!r}；仅允许 {' / '.join(webm_pet.WEBM_ALLOWED_ASPECTS)}"
        )
    cleaned = (action or "").strip()
    if not cleaned:
        raise ValueError(f"[{state}] 缺少动作提示词；请先按 SKILL 步骤 3 设计并写入 prompts.json")
    if cleaned[-1] not in ".!?。！？":
        cleaned += "."
    bg_text = BG_DESC[bg]
    bg_hex = BG_HEX[bg]
    frame_rule = (
        "Start and end in the exact pose and framing of the input image."
        if anchored
        else "Start in the exact pose and framing of the input image."
    )
    if aspect == "3:4":
        framing_rule = (
            f"Keep the character full-body at the exact same size, distance, and bottom standing position as the input image, "
            f"using the generous {bg_hex} space above for upward movement or jumps before settling back down to the same standing spot, "
            f"keeping the same proportions, outfit, and art style."
        )
    elif aspect == "4:3":
        framing_rule = (
            f"Keep the character full-body at the exact same size, distance, and centered standing position as the input image, "
            f"using the generous {bg_hex} space on the left and right for lateral movement before returning to the same standing spot, "
            f"keeping the same proportions, outfit, and art style."
        )
    else:
        framing_rule = (
            f"Keep the character full-body at the same size and distance, centered with clean {bg_hex} margins on every side, "
            f"keeping the same proportions, outfit, and art style."
        )
    parts = [
        f"Static locked-off shot on a completely uniform, flat solid {bg_text} digital background.",
        f"Animate only the exact character from the input image in place: {cleaned}",
        framing_rule,
        f"Keep the camera locked on a fixed tripod with constant framing and angle. {frame_rule}",
        f"Every pixel of the background remains the exact same unlit, flat, motionless {bg_hex} solid color as the input image from the first frame to the last frame.",
    ]
    if extra_style.strip():
        parts.append(extra_style.strip())
    return " ".join(parts)


def clamp_negative_prompt(text: str, limit: int) -> str:
    """负向词上限保护：仅按逗号边界截断尾部分词，绝不把负向词拼入正向提示词。"""
    cleaned = " ".join(text.split()).strip()
    if limit <= 0 or len(cleaned) <= limit:
        return cleaned
    cut = cleaned[:limit]
    comma = cut.rfind(",")
    if comma > 0:
        cut = cut[:comma]
    cut = cut.strip().rstrip(",")
    print(f"[i2v] 负向提示词超过 {limit} 字符，已截断为最后一个完整词条（{len(cut)} 字符）", file=sys.stderr)
    return cut


CANVAS_ASPECT_LAYOUTS: Dict[str, Tuple[int, int, str]] = {
    "1:1": (720, 720, "center"),
    "3:4": (720, 960, "bottom"),
    "4:3": (960, 720, "center"),
    # 仅供 Veo 等不支持 1:1 / 3:4 / 4:3 的后端输入画布使用
    "9:16": (720, 1280, "bottom"),
    "16:9": (1280, 720, "center"),
}


def prepare_i2v_canvas(
    base_image: Path,
    out_path: Path,
    *,
    bg: str,
    margin: float = 0.08,
    target_aspect: str = "1:1",
    base_size: Tuple[int, int] = (720, 720),
) -> Tuple[int, int]:
    """将透明静图锚点按安全边距垫到纯绿/蓝幕画布（内画布 720×720，脚底贴底 0%）。

    - `1:1`：直接输出 `720×720`；
    - `3:4`：将 `720×720` 内画布贴到 `720×960` 底部 `(0, 240)`；
    - `4:3`：将 `720×720` 内画布贴到 `960×720` 水平居中 `(120, 0)`；
    - `9:16`（Veo 等后端输入画布）：贴到 `720×1280` 底部 `(0, 560)`；
    - `16:9`（Veo 等后端输入画布）：贴到 `1280×720` 水平居中 `(280, 0)`。
    """
    if target_aspect not in CANVAS_ASPECT_LAYOUTS:
        raise ValueError(
            f"不支持的画布画幅 {target_aspect!r}；仅允许 {' / '.join(CANVAS_ASPECT_LAYOUTS)}"
        )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    bw, bh = base_size
    safe_margin = max(0.0, min(0.35, float(margin)))
    bg_color = BG_RGB[bg]

    with Image.open(base_image) as img:
        rgba = img.convert("RGBA")
        bbox = rgba.getbbox()
        if bbox:
            rgba = rgba.crop(bbox)
        avail_w = max(1, round(bw * (1.0 - 2.0 * safe_margin)))
        avail_h = max(1, round(bh * (1.0 - safe_margin)))
        scale = min(avail_w / rgba.width, avail_h / rgba.height)
        nw = max(1, round(rgba.width * scale))
        nh = max(1, round(rgba.height * scale))
        resized = rgba.resize((nw, nh), Image.Resampling.LANCZOS)

    inner = Image.new("RGBA", (bw, bh), (*bg_color, 255))
    inner.paste(resized, ((bw - nw) // 2, bh - nh), resized)

    ow, oh, align = CANVAS_ASPECT_LAYOUTS[target_aspect]
    if (ow, oh) == (bw, bh):
        inner.convert("RGB").save(out_path, format="PNG")
        return bw, bh

    outer = Image.new("RGB", (ow, oh), bg_color)
    ox = (ow - bw) // 2
    oy = oh - bh if align == "bottom" else (oh - bh) // 2
    outer.paste(inner.convert("RGB"), (ox, oy))
    outer.save(out_path, format="PNG")
    return ow, oh


def parse_states_arg(states_raw: Optional[str]) -> List[str]:
    if not states_raw:
        return []
    tokens = [s.strip() for s in states_raw.replace(",", " ").split() if s.strip()]
    seen: set[str] = set()
    ordered: List[str] = []
    for t in tokens:
        if t not in seen:
            seen.add(t)
            ordered.append(t)
    return ordered


def select_target_states(
    *,
    states_arg: Optional[str],
    run_all: bool,
    work_dir: Path,
    skip_convert: bool,
) -> Tuple[List[str], str]:
    """按渐进式策略决定本次执行的动作列表：未传 --all 或 --states 时只负责 idle 预览，绝不静默发全套付费任务。"""
    explicit = parse_states_arg(states_arg)
    if explicit:
        return explicit, "explicit"
    if run_all:
        return list(webm_pet.WEBM_CORE_STATES), "all"
    idle_done = (
        (work_dir / "raw" / "idle.mp4").is_file()
        if skip_convert
        else (work_dir / "states" / "idle.webm").is_file()
    )
    if not idle_done:
        return ["idle"], "idle_preview"
    return ["idle"], "idle_ready"


def resolve_provider(provider_id: Optional[str]) -> I2VProvider:
    if provider_id:
        return get_provider(provider_id)
    configured = detect_providers()
    if not configured:
        hints = "\n".join(
            f"  - {p.id}（{p.label}）：需设置 {' + '.join(p.env_keys)}｜{p.key_hint}"
            for p in list_providers()
        )
        raise RuntimeError(
            "未检测到可用的图生视频 API 密钥，请先配置至少一家后再运行：\n" + hints
        )
    if len(configured) == 1:
        return configured[0]
    ids = ", ".join(f"{p.id}（{p.label}）" for p in configured)
    raise RuntimeError(
        f"检测到多家已配置的图生视频后端：{ids}。请显式传入 --provider <id> 指定要使用哪一家（费用由所选平台扣除）。"
    )


def cmd_check(_args: argparse.Namespace) -> None:
    providers = list_providers()
    configured = [p for p in providers if p.is_configured()]
    rows = []
    for p in providers:
        proxy, source = proxy_status(p.resolve_base_url())
        rows.append(
            {
                **p.descriptor(),
                "pluginFile": PROVIDER_PLUGINS.get(p.id),
                "proxy": {"url": proxy, "source": source} if proxy else None,
            }
        )
    print(
        json.dumps(
            {
                "configuredIds": [p.id for p in configured],
                "providersDir": str(user_providers_dir()),
                "pluginErrors": PLUGIN_ERRORS,
                "providers": rows,
            },
            ensure_ascii=False,
            indent=2,
        )
    )


def _load_custom_prompts(path: Optional[Path]) -> Dict[str, Dict[str, str]]:
    """读取 prompts.json：支持纯字符串（默认 aspect='1:1'）或 {'prompt': '...', 'aspect': '...'} 对象。"""
    if path is None:
        return {}
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"找不到动作提示词文件：{p}；请先按 SKILL 步骤 3 写入各状态动作描述")
    data = json.loads(p.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"动作提示词文件顶层必须是 JSON 对象：{p}")
    parsed: Dict[str, Dict[str, str]] = {}
    for k, v in data.items():
        key = str(k)
        if isinstance(v, str):
            if v.strip():
                parsed[key] = {"prompt": v.strip(), "aspect": webm_pet.DEFAULT_ASPECT}
        elif isinstance(v, dict):
            prompt = v.get("prompt")
            if not isinstance(prompt, str) or not prompt.strip():
                raise ValueError(f"[{key}] prompts.json 对象格式缺少非空字符串字段 prompt")
            aspect = v.get("aspect", webm_pet.DEFAULT_ASPECT)
            if not isinstance(aspect, str) or aspect not in webm_pet.WEBM_ALLOWED_ASPECTS:
                raise ValueError(
                    f"[{key}] 非法 aspect 值 {aspect!r}；仅允许 {' / '.join(webm_pet.WEBM_ALLOWED_ASPECTS)}"
                )
            parsed[key] = {"prompt": prompt.strip(), "aspect": aspect}
        else:
            raise ValueError(f"[{key}] prompts.json 值必须是字符串或 {{prompt, aspect}} 对象")
    return parsed


def _resolve_canvas_aspect(provider: I2VProvider, target_aspect: str) -> str:
    """目标画幅不受后端原生支持时（如 Veo 仅支持 9:16/16:9），映射至后端最匹配的原生画布（1:1/3:4 → 9:16 贴底，4:3 → 16:9 居中）。"""
    supported = tuple(getattr(provider, "supported_aspects", webm_pet.WEBM_ALLOWED_ASPECTS))
    if target_aspect in supported:
        return target_aspect
    if target_aspect == "4:3" and "16:9" in supported:
        return "16:9"
    if target_aspect in ("1:1", "3:4") and "9:16" in supported:
        return "9:16"
    preferred = getattr(provider, "preferred_canvas_aspect", "adaptive")
    if preferred in supported:
        return preferred
    if "9:16" in supported:
        return "9:16"
    if supported:
        return supported[0]
    raise ValueError(f"[{provider.id}] 未声明可用的 supported_aspects")


def _run_one_state(
    state: str,
    *,
    provider: I2VProvider,
    canonical_base: Path,
    work_dir: Path,
    args: argparse.Namespace,
    custom_prompts: Dict[str, Dict[str, str]],
) -> Dict[str, object]:
    raw_mp4 = work_dir / "raw" / f"{state}.mp4"
    out_webm = work_dir / "states" / f"{state}.webm"

    if not args.force:
        if args.skip_convert and raw_mp4.is_file():
            return {"state": state, "status": "skipped", "raw": str(raw_mp4)}
        if not args.skip_convert and out_webm.is_file():
            return {"state": state, "status": "skipped", "webm": str(out_webm)}

    entry = custom_prompts.get(state)
    action = entry["prompt"] if isinstance(entry, dict) else str(entry or "")
    declared_aspect = entry.get("aspect", webm_pet.DEFAULT_ASPECT) if isinstance(entry, dict) else webm_pet.DEFAULT_ASPECT
    if not action.strip():
        raise ValueError(
            f"[{state}] 缺少动作提示词；请先按 SKILL 步骤 3 设计并写入 {work_dir / 'prompts.json'}"
        )
    target_aspect = getattr(args, "aspect", None) or declared_aspect
    if target_aspect not in webm_pet.WEBM_ALLOWED_ASPECTS:
        raise ValueError(
            f"[{state}] 非法目标画幅 {target_aspect!r}；仅允许 {' / '.join(webm_pet.WEBM_ALLOWED_ASPECTS)}"
        )
    canvas_aspect = _resolve_canvas_aspect(provider, target_aspect)

    base_image = resolve_base_frame(state, canonical_base, work_dir)
    anchored = state_family(state) not in FIRST_FRAME_ONLY_STATES
    prompt = build_state_prompt(
        state,
        action,
        args.bg,
        args.style_notes,
        anchored=anchored,
        aspect=target_aspect,
    )
    max_prompt_chars = getattr(provider, "max_prompt_chars", 1500)
    if len(prompt) > max_prompt_chars:
        raise ValueError(
            f"[{state}] 正向提示词过长（{len(prompt)} 字符 > 上限 {max_prompt_chars}）。"
            "请精简 prompts.json / --style-notes；负向约束请通过 --negative-prompt 传入。"
        )
    supports_negative = provider.supports_negative_prompt_for(args.model)
    negative_prompt = ""
    if supports_negative:
        negative_prompt = clamp_negative_prompt(
            args.negative_prompt,
            getattr(provider, "max_negative_prompt_chars", 500),
        )
    canvas_path = work_dir / "raw" / "canvas" / f"{state}-{canvas_aspect.replace(':', 'x')}-{args.bg}.png"
    if args.dry_run:
        return {
            "state": state,
            "status": "dry_run",
            "provider": provider.id,
            "model": args.model or provider.default_model,
            "targetAspect": target_aspect,
            "canvasAspect": canvas_aspect,
            "baseFrame": str(base_image),
            "loopFrame": anchored,
            "canvas": str(canvas_path),
            "prompt": prompt,
            "negativePrompt": negative_prompt or None,
            "supportsNegativePrompt": supports_negative,
            "raw": str(raw_mp4),
            "webm": str(out_webm),
        }

    generated_now = False
    if args.force or not raw_mp4.is_file():
        prepare_i2v_canvas(
            base_image,
            canvas_path,
            bg=args.bg,
            margin=args.margin,
            target_aspect=canvas_aspect,
        )
        req = I2VRequest(
            prompt=prompt,
            image_path=canvas_path,
            last_frame_path=canvas_path if anchored else None,
            negative_prompt=negative_prompt,
            duration=args.duration,
            resolution=args.resolution,
            aspect_ratio=canvas_aspect,
            model=args.model,
            base_url=args.base_url,
        )
        res = provider.generate(
            req,
            raw_mp4,
            poll_interval=args.poll_interval,
            timeout_sec=args.timeout,
            progress_cb=lambda msg: print(f"  [{state}] {msg}", file=sys.stderr),
        )
        task_id = res.task_id
        generated_now = True
    else:
        task_id = "cached-raw"

    if args.skip_convert:
        return {
            "state": state,
            "status": "generated",
            "targetAspect": target_aspect,
            "canvasAspect": canvas_aspect,
            "taskId": task_id,
            "raw": str(raw_mp4),
        }

    webm_pet.cmd_convert(
        SimpleNamespace(
            input=str(raw_mp4),
            out=str(out_webm),
            bg=args.bg,
            chroma="0x00FF00" if args.bg == "green" else "0x0000FF",
            similarity=args.similarity,
            blend=args.blend,
            aspect=target_aspect,
            size=getattr(args, "size", webm_pet.DEFAULT_SHORT_SIDE),
            width=getattr(args, "width", None),
            height=getattr(args, "height", None),
            fps=args.fps,
            bitrate=args.bitrate,
            crf=args.crf,
            duration=args.trim_duration,
            already_transparent=False,
        )
    )
    return {
        "state": state,
        "status": "generated" if generated_now else "reconverted",
        "targetAspect": target_aspect,
        "canvasAspect": canvas_aspect,
        "taskId": task_id,
        "raw": str(raw_mp4),
        "webm": str(out_webm),
    }


def cmd_generate(args: argparse.Namespace) -> None:
    base_path = Path(args.base)
    if not base_path.is_file():
        raise FileNotFoundError(f"找不到基准静图：{base_path}")

    work_dir = Path(args.work)
    work_dir.mkdir(parents=True, exist_ok=True)
    provider = resolve_provider(args.provider)
    prompt_path = Path(args.prompt_file) if args.prompt_file else work_dir / "prompts.json"
    custom_prompts = _load_custom_prompts(prompt_path)
    targets, mode = select_target_states(
        states_arg=args.states,
        run_all=args.all,
        work_dir=work_dir,
        skip_convert=args.skip_convert,
    )

    cover_path = work_dir / "cover.webp"
    if args.force or not cover_path.is_file():
        if not args.dry_run:
            webm_pet.cmd_cover(
                SimpleNamespace(
                    input=str(base_path),
                    out=str(cover_path),
                    size=args.size,
                    width=None,
                    height=None,
                    margin=args.margin,
                )
            )

    workers = max(1, min(int(args.concurrency), len(targets)))
    results: List[Dict[str, object]] = []
    if workers == 1 or args.dry_run:
        for st in targets:
            results.append(
                _run_one_state(
                    st,
                    provider=provider,
                    canonical_base=base_path,
                    work_dir=work_dir,
                    args=args,
                    custom_prompts=custom_prompts,
                )
            )
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            futs = {
                pool.submit(
                    _run_one_state,
                    st,
                    provider=provider,
                    canonical_base=base_path,
                    work_dir=work_dir,
                    args=args,
                    custom_prompts=custom_prompts,
                ): st
                for st in targets
            }
            by_state: Dict[str, Dict[str, object]] = {}
            errors: List[str] = []
            for fut in concurrent.futures.as_completed(futs):
                st = futs[fut]
                try:
                    by_state[st] = fut.result()
                except Exception as exc:  # noqa: BLE001 — 汇总并发失败，绝不吞异常
                    errors.append(f"{st}: {exc}")
            for st in targets:
                if st in by_state:
                    results.append(by_state[st])
            if errors:
                raise RuntimeError("部分动作生成失败：\n  - " + "\n  - ".join(errors))

    summary: Dict[str, object] = {
        "ok": True,
        "mode": mode,
        "provider": provider.id,
        "model": args.model or provider.default_model,
        "bg": args.bg,
        "base": str(base_path),
        "cover": str(cover_path),
        "results": results,
    }
    if mode in ("idle_preview", "idle_ready") and not args.dry_run:
        summary["nextStep"] = (
            f"请先检查 {work_dir / 'states' / 'idle.webm'} 与 {cover_path} 效果；"
            f"确认满意后加 --all 继续补全剩余 7 个核心动作；重抽前须先征得用户同意再加 --force。"
        )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


_SHEET_FONT_CANDIDATES = (
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/arial.ttf",
    "/System/Library/Fonts/PingFang.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
)


def _sheet_font(size: int):
    for candidate in _SHEET_FONT_CANDIDATES:
        try:
            return ImageFont.truetype(candidate, size)
        except OSError:
            continue
    return ImageFont.load_default()


def _wrap_text(draw: ImageDraw.ImageDraw, text: str, font, max_width: int) -> List[str]:
    lines: List[str] = []
    for paragraph in text.splitlines() or [""]:
        current = ""
        for ch in paragraph:
            trial = current + ch
            if current and draw.textlength(trial, font=font) > max_width:
                lines.append(current.rstrip())
                current = "" if ch == " " else ch
            else:
                current = trial
        lines.append(current.rstrip())
    return lines


def cmd_sheet(args: argparse.Namespace) -> None:
    """把所有基准帧（base + bases/*.png）拼成带状态与动作设计的总览对照图。"""
    work_dir = Path(args.work)
    base_path = Path(args.base) if args.base else work_dir / "base.png"
    if not base_path.is_file():
        raise FileNotFoundError(f"找不到基准静图：{base_path}")
    if args.prompt_file:
        prompt_path = Path(args.prompt_file)
        if not prompt_path.is_file():
            raise FileNotFoundError(f"找不到动作提示词文件：{prompt_path}")
        prompts = _load_custom_prompts(prompt_path)
    else:
        default_prompt = work_dir / "prompts.json"
        prompts = _load_custom_prompts(default_prompt) if default_prompt.is_file() else {}

    entries: List[Tuple[str, str, Path]] = [("idle", "base.png", base_path)]
    bases_dir = work_dir / "bases"
    if bases_dir.is_dir():
        for p in sorted(bases_dir.glob("*.png")):
            if p.name != "contact-sheet.png":
                entries.append((p.stem, p.name, p))

    columns = 4
    col_w, img_h, pad = 260, 280, 10
    label_font = _sheet_font(16)
    body_font = _sheet_font(12)
    line_h = 16
    max_body_lines = 14
    probe = ImageDraw.Draw(Image.new("RGB", (10, 10)))

    tiles = []
    for state, name, path in entries:
        entry = prompts.get(state)
        action = entry["prompt"].strip() if isinstance(entry, dict) else ""
        aspect = entry.get("aspect", webm_pet.DEFAULT_ASPECT) if isinstance(entry, dict) else webm_pet.DEFAULT_ASPECT
        lines = _wrap_text(probe, action, body_font, col_w - 2 * pad) if action else ["（未写入动作设计）"]
        if len(lines) > max_body_lines:
            lines = lines[:max_body_lines]
            lines[-1] = lines[-1].rstrip() + "…"
        tile_h = pad + img_h + 26 + len(lines) * line_h + pad
        tiles.append((state, name, path, aspect, lines, tile_h))

    rows = [tiles[i : i + columns] for i in range(0, len(tiles), columns)]
    sheet_w = columns * col_w
    sheet_h = sum(max(t[5] for t in row) for row in rows)
    sheet = Image.new("RGB", (sheet_w, sheet_h), (255, 255, 255))
    draw = ImageDraw.Draw(sheet)

    y = 0
    for row in rows:
        row_h = max(t[5] for t in row)
        for idx, (state, name, path, aspect, lines, _tile_h) in enumerate(row):
            x = idx * col_w
            draw.rectangle((x + pad, y + pad, x + col_w - pad, y + pad + img_h), fill=(242, 242, 242), outline=(200, 200, 200))
            with Image.open(path) as src:
                rgba = src.convert("RGBA")
                rgba.thumbnail((col_w - 2 * pad, img_h - 2 * pad), Image.Resampling.LANCZOS)
                ox = x + (col_w - rgba.width) // 2
                oy = y + pad + (img_h - 2 * pad - rgba.height) // 2
                sheet.paste(rgba, (ox, oy), rgba)
            label = f"{state} [{aspect}]" if state == Path(name).stem else f"{state} [{aspect}]  ({name})"
            draw.text((x + pad, y + pad + img_h + 6), label, fill=(20, 20, 20), font=label_font)
            ty = y + pad + img_h + 26
            for line in lines:
                draw.text((x + pad, ty), line, fill=(70, 70, 70), font=body_font)
                ty += line_h
        y += row_h

    out_path = Path(args.out) if args.out else work_dir / "bases" / "contact-sheet.png"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, format="PNG")
    print(
        json.dumps(
            {
                "ok": True,
                "out": str(out_path),
                "width": sheet_w,
                "height": sheet_h,
                "states": [t[0] for t in tiles],
            },
            ensure_ascii=False,
            indent=2,
        )
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="tomo-webm 图生视频编排工具")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("check", help="检测已配置的图生视频后端与代理状态")

    p_sheet = sub.add_parser("sheet", help="把各状态基准帧拼成带动作设计的总览对照图")
    p_sheet.add_argument("--work", required=True, help="工作目录（默认读取 <work>/base.png 与 <work>/bases/*.png）")
    p_sheet.add_argument("--base", default=None, help="base.png 路径（默认 <work>/base.png）")
    p_sheet.add_argument("--prompt-file", default=None, help="动作提示词 JSON（默认 <work>/prompts.json）")
    p_sheet.add_argument("--out", default=None, help="总览图输出路径（默认 <work>/bases/contact-sheet.png）")

    p_gen = sub.add_parser("generate", help="从静图锚点生成动作视频并压制透明 WebM")
    p_gen.add_argument("--base", required=True, help="静态基准立绘路径")
    p_gen.add_argument("--work", required=True, help="工作目录（保存 cover.webp / raw/*.mp4 / states/*.webm）")
    p_gen.add_argument("--provider", default=None, help="指定后端（minimax / wan / kling / veo）")
    p_gen.add_argument("--model", default=None, help="覆盖默认模型名（不传则使用该后端当前旗舰模型）")
    p_gen.add_argument("--base-url", default=None, help="覆盖接口域名")
    p_gen.add_argument("--duration", type=int, default=None, help="请求生成的视频秒数")
    p_gen.add_argument("--resolution", default=None, help="分辨率/档位（如 768P / 720P / pro）")
    p_gen.add_argument("--bg", choices=("green", "blue"), default="green", help="抠像幕布色（绿发/绿衣角色改用 blue）")
    p_gen.add_argument("--margin", type=float, default=0.08, help="动作安全留白比例")
    p_gen.add_argument("--states", default=None, help="显式指定动作列表（逗号或空格分隔）")
    p_gen.add_argument("--all", action="store_true", help="生成全部 7+1 核心动作（跳过已存在项）")
    p_gen.add_argument("--force", action="store_true", help="经用户确认后强制重抽指定动作，不复用已有 raw/webm")
    p_gen.add_argument("--prompt-file", default=None, help="各状态动作提示词 JSON（默认 <work>/prompts.json）")
    p_gen.add_argument("--style-notes", default="", help="附加画风或动作细节描述")
    p_gen.add_argument(
        "--negative-prompt",
        default=DEFAULT_NEGATIVE_PROMPT,
        help="负向提示词（仅传给支持负向字段的后端，不拼入正向提示词；超长时按词条截断）",
    )
    p_gen.add_argument("--concurrency", type=int, default=3, help="批量生成并发数")
    p_gen.add_argument("--poll-interval", type=float, default=DEFAULT_POLL_INTERVAL)
    p_gen.add_argument("--timeout", type=float, default=DEFAULT_POLL_TIMEOUT)
    p_gen.add_argument("--aspect", choices=webm_pet.WEBM_ALLOWED_ASPECTS, default=None, help="临时覆盖目标动作画幅（默认读取 prompts.json 声明或 1:1）")
    p_gen.add_argument("--size", type=int, default=webm_pet.DEFAULT_SHORT_SIDE, help="目标短边像素（默认 432，可选 360 / 540）")
    p_gen.add_argument("--width", type=int, default=None, help="显式覆盖视频输出宽度（需与 --height 同传）")
    p_gen.add_argument("--height", type=int, default=None, help="显式覆盖视频输出高度（需与 --width 同传）")
    p_gen.add_argument("--fps", type=int, default=24)
    p_gen.add_argument("--bitrate", default="450k")
    p_gen.add_argument("--crf", type=int, default=28)
    p_gen.add_argument("--similarity", type=float, default=0.14)
    p_gen.add_argument("--blend", type=float, default=0.04)
    p_gen.add_argument("--trim-duration", type=float, default=None, help="转码时最大截取秒数")
    p_gen.add_argument("--skip-convert", action="store_true", help="只下载 raw/*.mp4，不转码 WebM")
    p_gen.add_argument("--dry-run", action="store_true", help="只预览配置与提示词，不真正调用付费 API")

    args = parser.parse_args()
    if args.cmd == "check":
        cmd_check(args)
    elif args.cmd == "sheet":
        cmd_sheet(args)
    elif args.cmd == "generate":
        cmd_generate(args)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"[i2v] {exc}", file=sys.stderr)
        sys.exit(1)
