#!/usr/bin/env python3
"""i2v.py — tomo-webm 图生视频编排工具（默认先试跑 idle 验货，确认后批量生成剩余 6 态）。

用法：
  # 1. 检查本机可用图生视频后端与环境变量
  <py> <skill>/scripts/i2v.py check

  # 2. 先试跑 1 条 idle 动作（自动垫纯绿幕 + 抠像转码为 states/idle.webm）
  <py> <skill>/scripts/i2v.py generate --base canonical-base.png --work <work> --provider minimax

  # 3. 确认 idle 满意后，补齐剩余 6 个核心动作（已成功的自动跳过）
  <py> <skill>/scripts/i2v.py generate --base canonical-base.png --work <work> --provider minimax --all

  # 4. 单个动作重抽
  <py> <skill>/scripts/i2v.py generate --base canonical-base.png --work <work> --provider minimax --states jumping --force
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Dict, List, Optional, Tuple

from PIL import Image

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

BG_DESC: Dict[str, str] = {
    "green": "chroma-key green (#00FF00)",
    "blue": "chroma-key blue (#0000FF)",
}

DEFAULT_NEGATIVE_PROMPT = (
    "background scenery, environment, floor, ground, horizon, shadow, gradient, "
    "lighting variation, texture, particles, text, watermark, logo, extra characters, "
    "cropped, out of frame, zoom, pan, tilt, camera movement, camera shake, dolly, "
    "style change, distortion, deformed limbs"
)

# 循环态优先使用首尾帧闭环；瞬时态以动作幅度为主，默认单首帧起步
LOOP_STATES = frozenset({"idle", "running", "waiting", "dragging", "review"})

STATE_MOTION_HINTS: Dict[str, str] = {
    "idle": (
        "Calm resting idle loop: stands softly in place with gentle breathing, slow natural blinks, "
        "tiny head bob, and slight hair or clothing sway, keeping a relaxed neutral expression and "
        "returning smoothly to the exact starting pose."
    ),
    "running": (
        "Working loop: actively processing a task with focused energy, holding and operating a small prop such as "
        "a keyboard, tablet, or hand tool in front of the body, hands moving rapidly in typing, tapping, or "
        "scribbling motions, brows knitting in concentration, eyes scanning left and right, purposeful shoulders "
        "and head bobbing, and a quick satisfied nod before returning to the starting pose."
    ),
    "jumping": (
        "Playful jump loop: brief anticipation crouch, energetic hop upward into the air with lifted arms and "
        "bent knees, a cheerful airborne peak, then a soft landing back at the starting stance and baseline."
    ),
    "waving": (
        "Friendly greeting loop: bright warm smile, raises one hand high beside the head and waves it side to "
        "side two or three times with a cheerful small bounce, then lowers the hand back to the starting pose."
    ),
    "waiting": (
        "Expectant waiting loop: leans slightly forward toward the viewer with raised brows and wide hopeful eyes, "
        "hands clasped in front or one hand raised palm-up asking for a reply, shifting weight side to side with "
        "a tiny impatient foot tap and curious head tilt, clearly waiting for the user's approval or input."
    ),
    "failed": (
        "Deflated failure loop: shoulders slump, head drops forward, arms hang limp, and the body sinks lower, "
        "with sad downcast or squeezed-shut eyes, a small defeated head shake, and a slow heavy sigh, settling "
        "at the lower slumped pose."
    ),
    "dragging": (
        "Dangling drag loop: lifted up in mid-air as if held by the collar or shoulders, arms and legs hanging "
        "loosely and swaying with the lift, tiny kicking or gentle swinging motion, body angled slightly while "
        "dangling in place."
    ),
    "review": (
        "Focused review loop: leans in slightly and tilts the head to one side while carefully inspecting the "
        "result, eyes narrowing with a thoughtful satisfied look, one hand raised to the chin or paw lifted in "
        "thought, slow blink, and a small approving nod."
    ),
}


def build_state_prompt(
    state: str,
    bg: str,
    custom_prompts: Optional[Dict[str, str]] = None,
    extra_style: str = "",
) -> str:
    if custom_prompts and state in custom_prompts:
        action = custom_prompts[state].strip()
    elif state in STATE_MOTION_HINTS:
        action = STATE_MOTION_HINTS[state]
    else:
        readable = state.replace("extra-", "").replace("-", " ")
        action = f"Expressive cute desktop mascot gesture performing {readable}, staying centered in place."

    bg_text = BG_DESC[bg]
    parts = [
        f"Animate the exact character from the input image with one desktop-pet action: {action}",
        f"Keep the entire background the same flat solid {bg_text} color as the input image, filling the whole frame edge to edge, evenly lit and smooth in every frame.",
        "Keep the character centered and fully visible with clean margins, maintaining the same proportions, outfit, and art style from the first frame to the last frame.",
        "Keep the camera locked on a fixed tripod, with constant framing, angle, and subject scale from the first frame to the last frame.",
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


def prepare_i2v_canvas(
    base_image: Path,
    out_path: Path,
    *,
    bg: str,
    margin: float = 0.08,
    target_aspect: str = "12:13",
    base_size: Tuple[int, int] = (720, 780),
) -> Tuple[int, int]:
    """将透明（或已有）静图锚点按安全边距垫到纯绿/蓝幕画布，确保视频第 0 帧即纯正抠像底。

    若目标画幅为 `9:16`（如 Google Veo），先构建 `720×780`（12:13）主体画幅，再居中贴入
    `720×1280`（9:16）同色纯幕布，配合 `webm_pet.py convert --crop-12x13` 可无损裁回精确 12:13。
    """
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

    if target_aspect == "9:16":
        ow, oh = 720, 1280
        outer = Image.new("RGB", (ow, oh), bg_color)
        outer.paste(inner.convert("RGB"), ((ow - bw) // 2, (oh - bh) // 2))
        outer.save(out_path, format="PNG")
        return ow, oh

    if target_aspect == "16:9":
        ow, oh = 1280, 720
        fit_scale = min(ow / bw, oh / bh)
        fw, fh = round(bw * fit_scale), round(bh * fit_scale)
        outer = Image.new("RGB", (ow, oh), bg_color)
        outer.paste(inner.resize((fw, fh), Image.Resampling.LANCZOS).convert("RGB"), ((ow - fw) // 2, (oh - fh) // 2))
        outer.save(out_path, format="PNG")
        return ow, oh

    inner.convert("RGB").save(out_path, format="PNG")
    return bw, bh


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


def _load_custom_prompts(path_str: Optional[str]) -> Dict[str, str]:
    if not path_str:
        return {}
    p = Path(path_str)
    data = json.loads(p.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"--prompt-file 顶层必须是 JSON 对象：{p}")
    return {str(k): str(v) for k, v in data.items() if isinstance(v, str) and v.strip()}


def _run_one_state(
    state: str,
    *,
    provider: I2VProvider,
    canvas_path: Path,
    work_dir: Path,
    args: argparse.Namespace,
    custom_prompts: Dict[str, str],
) -> Dict[str, object]:
    raw_mp4 = work_dir / "raw" / f"{state}.mp4"
    out_webm = work_dir / "states" / f"{state}.webm"

    if not args.force:
        if args.skip_convert and raw_mp4.is_file():
            return {"state": state, "status": "skipped", "raw": str(raw_mp4)}
        if not args.skip_convert and out_webm.is_file():
            return {"state": state, "status": "skipped", "webm": str(out_webm)}

    prompt = build_state_prompt(state, args.bg, custom_prompts=custom_prompts, extra_style=args.style_notes)
    max_prompt_chars = getattr(provider, "max_prompt_chars", 1500)
    if len(prompt) > max_prompt_chars:
        raise ValueError(
            f"[{state}] 正向提示词过长（{len(prompt)} 字符 > 上限 {max_prompt_chars}）。"
            "请精简 --prompt-file / --style-notes；负向约束请通过 --negative-prompt 传入。"
        )
    supports_negative = provider.supports_negative_prompt_for(args.model)
    negative_prompt = ""
    if supports_negative:
        negative_prompt = clamp_negative_prompt(
            args.negative_prompt,
            getattr(provider, "max_negative_prompt_chars", 500),
        )
    use_last_frame = (
        not args.no_loop_frame
        and provider.supports_last_frame_for(args.model)
        and state in LOOP_STATES
    )
    if args.dry_run:
        return {
            "state": state,
            "status": "dry_run",
            "provider": provider.id,
            "model": args.model or provider.default_model,
            "loopFrame": use_last_frame,
            "prompt": prompt,
            "negativePrompt": negative_prompt or None,
            "supportsNegativePrompt": supports_negative,
            "raw": str(raw_mp4),
            "webm": str(out_webm),
        }

    generated_now = False
    if args.force or not raw_mp4.is_file():
        req = I2VRequest(
            prompt=prompt,
            image_path=canvas_path,
            last_frame_path=canvas_path if use_last_frame else None,
            negative_prompt=negative_prompt,
            duration=args.duration,
            resolution=args.resolution,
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
        return {"state": state, "status": "generated", "taskId": task_id, "raw": str(raw_mp4)}

    webm_pet.cmd_convert(
        SimpleNamespace(
            input=str(raw_mp4),
            out=str(out_webm),
            bg=args.bg,
            chroma="0x00FF00" if args.bg == "green" else "0x0000FF",
            similarity=args.similarity,
            blend=args.blend,
            width=args.width,
            height=args.height,
            fps=args.fps,
            bitrate=args.bitrate,
            crf=args.crf,
            duration=args.trim_duration,
            crop_12x13=True,
            already_transparent=False,
        )
    )
    return {
        "state": state,
        "status": "generated" if generated_now else "reconverted",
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
    custom_prompts = _load_custom_prompts(args.prompt_file)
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
                    width=args.width,
                    height=args.height,
                    margin=args.margin,
                )
            )

    canvas_aspect = provider.preferred_canvas_aspect
    canvas_path = work_dir / f"i2v-input-{canvas_aspect.replace(':', 'x')}-{args.bg}.png"
    cw, ch = prepare_i2v_canvas(
        base_path,
        canvas_path,
        bg=args.bg,
        margin=args.margin,
        target_aspect=canvas_aspect,
    )

    workers = max(1, min(int(args.concurrency), len(targets)))
    results: List[Dict[str, object]] = []
    if workers == 1 or args.dry_run:
        for st in targets:
            results.append(
                _run_one_state(
                    st,
                    provider=provider,
                    canvas_path=canvas_path,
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
                    canvas_path=canvas_path,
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
        "canvas": {"path": str(canvas_path), "width": cw, "height": ch, "aspect": canvas_aspect},
        "cover": str(cover_path),
        "results": results,
    }
    if mode in ("idle_preview", "idle_ready") and not args.dry_run:
        summary["nextStep"] = (
            f"请先检查 {work_dir / 'states' / 'idle.webm'} 与 {cover_path} 效果；"
            f"确认满意后加 --all 继续补全剩余 6 个核心动作，重抽请加 --force。"
        )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


def main() -> None:
    parser = argparse.ArgumentParser(description="tomo-webm 图生视频编排工具")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("check", help="检测已配置的图生视频后端与代理状态")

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
    p_gen.add_argument("--all", action="store_true", help="生成全部 6+1 核心动作（跳过已存在项）")
    p_gen.add_argument("--force", action="store_true", help="强制重抽指定动作，不复用已有 raw/webm")
    p_gen.add_argument("--prompt-file", default=None, help="自定义各动作描述的 JSON 文件")
    p_gen.add_argument("--style-notes", default="", help="附加画风或动作细节描述")
    p_gen.add_argument(
        "--negative-prompt",
        default=DEFAULT_NEGATIVE_PROMPT,
        help="负向提示词（仅传给支持负向字段的后端，不拼入正向提示词；超长时按词条截断）",
    )
    p_gen.add_argument("--no-loop-frame", action="store_true", help="关闭循环态首尾同图闭环")
    p_gen.add_argument("--concurrency", type=int, default=3, help="批量生成并发数")
    p_gen.add_argument("--poll-interval", type=float, default=DEFAULT_POLL_INTERVAL)
    p_gen.add_argument("--timeout", type=float, default=DEFAULT_POLL_TIMEOUT)
    p_gen.add_argument("--width", type=int, default=384)
    p_gen.add_argument("--height", type=int, default=416)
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
    elif args.cmd == "generate":
        cmd_generate(args)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"[i2v] {exc}", file=sys.stderr)
        sys.exit(1)
