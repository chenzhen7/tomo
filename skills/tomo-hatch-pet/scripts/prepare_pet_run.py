#!/usr/bin/env python3
"""Create a Codex pet run folder, prompts, and imagegen job manifest."""

from __future__ import annotations

import argparse
import json
import math
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image, ImageDraw

import pet_geometry as geo


def atlas_spec(scale: int) -> dict[str, int]:
    cell_width, cell_height = geo.cell_size(scale)
    return {
        "columns": geo.COLUMNS,
        "rows": geo.ROWS,
        "cell_width": cell_width,
        "cell_height": cell_height,
        "width": geo.COLUMNS * cell_width,
        "height": geo.ROWS * cell_height,
    }


def parse_generation_size(value: str) -> tuple[int, int]:
    match = re.fullmatch(r"([1-9][0-9]*)x([1-9][0-9]*)", value.strip())
    if not match:
        raise SystemExit(f"invalid generation size: {value}; expected WIDTHxHEIGHT")
    width, height = int(match.group(1)), int(match.group(2))
    max_width, max_height = geo.MAX_GENERATION_SIZE
    if width % 16 or height % 16:
        raise SystemExit("generation size width and height must be multiples of 16px")
    if max(width, height) > max_width or width * height > max_width * max_height:
        raise SystemExit(
            f"generation size exceeds the official maximum {max_width}x{max_height}"
        )
    if max(width, height) / min(width, height) > 3:
        raise SystemExit("generation size aspect ratio must not exceed 3:1")
    return width, height

ROWS = [
    ("idle", 0, 6, "calm resting, breathing, and blinking loop"),
    ("running-right", 1, 8, "rightward drag movement loop"),
    ("running-left", 2, 8, "leftward drag movement loop"),
    ("waving", 3, 4, "greeting or attention gesture"),
    ("jumping", 4, 5, "hover or playful jump"),
    ("failed", 5, 8, "blocked, failed, or cancelled reaction"),
    ("waiting", 6, 6, "waiting for approval, help, or user input"),
    ("running", 7, 6, "active task work or processing"),
    ("review", 8, 6, "ready or completed output review"),
]

STATE_PROMPTS = {
    "idle": "Calm low-distraction resting loop: subtle breathing, tiny blink, slight head/body bob, and only quiet persona-preserving motion.",
    "running-right": "Dragging-right loop: show directional movement to the right through body and limb poses only.",
    "running-left": "Dragging-left loop: show directional movement to the left through body and limb poses only.",
    "waving": "Greeting loop: paw or limb down, raised, tilted, and returning in a friendly attention gesture.",
    "jumping": "Hover jump loop: anticipation, lift, airborne peak, descent, and settle through body height.",
    "failed": "Blocked/failed loop: slumped or deflated reaction with sad or closed eyes.",
    "waiting": "Needs-input loop: expectant asking pose for approval, help, or user input.",
    "running": "Working loop: focused active-task processing, thinking, typing, scanning, or effortful concentration; not literal foot-running, jogging, sprinting, treadmill motion, raised knees, long steps, pumping arms, or directional travel.",
    "review": "Ready-review loop: focused inspection of completed output with lean, blink, narrowed eyes, head tilt, or paw pose.",
}

STATE_REQUIREMENTS = {
    "idle": [
        "CRITICAL: idle is the low-distraction baseline state and the first frame is also used as the reduced-motion static pet.",
        "Use only subtle idle motion: gentle breathing, a tiny blink, a slight head or body bob, a very small material sway, or another quiet motion that fits the pet persona.",
        "Keep the pet essentially in the same pose, facing direction, silhouette, markings, palette, and prop state across all 6 frames.",
        "Idle variation must stay calm but still read as animation; do not repeat effectively identical copies across the loop.",
        "Do not show waving, walking, running, jumping, talking, working, reviewing, emotional reactions, or large gestures.",
        "Feet, base, body, or object anchor should remain planted or nearly planted.",
        "The first and last frames should be very close visually so the loop feels calm and does not pop.",
    ],
    "waving": [
        "Show the greeting through paw, hand, wing, or limb pose only.",
        "Do not draw wave marks, motion arcs, lines, sparkles, symbols, or floating effects around the gesture.",
    ],
    "jumping": [
        "Show the jump through pose and vertical body position only: anticipation, lift, airborne peak, descent, settle.",
        "Do not draw ground shadows, contact shadows, drop shadows, oval shadows, landing marks, dust, smears, bounce pads, or motion marks under the pet.",
        "Do not introduce new props during the jump.",
        "Keep the background outside the pet perfectly clean — fully transparent, or a perfectly flat chroma key if transparency is unavailable — with no darker patches.",
    ],
    "failed": [
        "Show failure through slumped pose, drooping ears/limbs, closed or sad eyes, and lower body position.",
        "Tears, small smoke puffs, or tiny stars are allowed only if attached to or overlapping the pet silhouette and kept inside the same frame slot.",
        "Do not draw red X marks, floating symbols, detached stars, separated smoke clouds, falling tear drops, dust, or other loose effects.",
    ],
    "waiting": [
        "Show that the agent needs approval, help, or user input through an expectant asking pose.",
        "Keep the motion patient and readable, without turning it into ordinary idle or review.",
    ],
    "running": [
        "Show the pet actively working or processing, as if running a task: focused posture, busy hands or paws, purposeful bobbing, thinking motion, tool or prop motion, or other non-locomotion activity.",
        "Do not show literal foot-running, jogging, sprinting, treadmill motion, raised knees, long steps, pumping arms, directional travel, speed lines, dust clouds, floor shadows, motion trails, or detached motion effects.",
    ],
    "review": [
        "Show review through lean, blink, narrowed eyes, head tilt, or paw/hand position.",
    ],
    "running-right": [
        "Show directional drag movement to the right through body, limb, and prop movement only.",
        "Do not introduce new props; only props already part of the pet identity may move.",
        "The row must unmistakably face and travel right.",
        "The movement cadence must alternate visibly across the 8 frames instead of repeating one nearly static stride.",
        "Do not draw speed lines, dust clouds, floor shadows, motion trails, or detached motion effects.",
    ],
    "running-left": [
        "Show directional drag movement to the left through body, limb, and prop movement only.",
        "Do not introduce new props; only props already part of the pet identity may move.",
        "The row must unmistakably face and travel left.",
        "The movement cadence must alternate visibly across the 8 frames instead of repeating one nearly static stride.",
        "Do not draw speed lines, dust clouds, floor shadows, motion trails, or detached motion effects.",
    ],
}

NON_DERIVABLE_STATES = {
    "waving",
    "jumping",
    "failed",
    "waiting",
    "running",
    "review",
}

PET_SAFE_STYLE = (
    "Pet-safe sprite: compact full-body mascot, readable at small desktop-pet "
    "size, clear silhouette, simple face, stable palette/materials, and crisp "
    "edges for clean alpha or chroma-key extraction."
)

# Desktop pets read best as a compact silhouette; the base prompt always locks
# this ratio, and pet_notes may describe the character but never override it.
PROPORTION_LOCK = (
    "Body proportions — ABSOLUTE LOCK: one head is measured from the top of the "
    "skull (excluding horns) to the chin; total height from the boot soles to "
    "the top of the skull is 4 to 4.5 head heights, so one head is about 22 "
    "percent of total height, tolerance plus or minus 1.5 percent.\n"
    "- It is also NOT 5 heads tall, NOT 6 heads tall, and NOT an adult fashion "
    "illustration: no long slender legs, no elongated torso, no tall narrow "
    "silhouette, no mature model proportions."
)

DELICATE_REALISTIC_STYLE = (
    "delicate refined linework with thin tapered strokes; painterly thick-paint "
    "rendering with layered opaque brushwork, soft shading, gentle rim light, "
    "and detailed hair strands; muted pastel palette; no thick black outlines, "
    "no flat cel shading, no glossy 3D toy look. Clean readable silhouette."
)

ANIME_INK_STYLE = (
    "anime style, anime coloring, clean lineart, traditional cel shading with "
    "flat color fills, simple two-tone shading, softly diffused glow, gentle "
    "ambient light, delicate highlights, pastel tones, clean color separation, "
    "Japanese game character art, light and airy atmosphere."
)

STYLE_PRESETS = {
    "anime-ink": ANIME_INK_STYLE,
    "delicate-realistic": DELICATE_REALISTIC_STYLE,
    "auto": (
        "Infer the most appropriate pet-safe style from the user request and "
        "reference images, then keep that exact style consistent across every row."
    ),
    "pixel": (
        "Pixel-art-adjacent digital mascot with a chunky silhouette, simple dark "
        "outline, limited palette, flat cel shading, and visible stepped edges."
    ),
    "plush": (
        "Soft plush toy mascot with rounded stitched forms, fuzzy fabric feel, "
        "simple sewn details, and readable toy-like proportions."
    ),
    "clay": (
        "Handmade clay or polymer-clay mascot with rounded sculpted forms, soft "
        "material texture, simple features, and clean readable edges."
    ),
    "sticker": (
        "Polished sticker mascot with bold clean shapes, crisp outline, flat "
        "colors, and minimal highlight detail."
    ),
    "flat-vector": (
        "Flat vector-style mascot with simple geometric forms, crisp color areas, "
        "clean outline, and minimal shading."
    ),
    "3d-toy": (
        "Stylized 3D toy mascot with smooth rounded forms, simple materials, "
        "clear silhouette, and no photoreal complexity."
    ),
    "painterly": (
        "Painterly mascot with simplified brush texture, readable forms, stable "
        "palette, and enough edge clarity for clean extraction."
    ),
    "brand-inspired": (
        "Brand-inspired mascot using approved public or user-provided brand cues "
        "such as colors, mascot themes, and vibe while avoiding readable text or "
        "logo copying unless explicitly approved."
    ),
}

CHROMA_KEY_CANDIDATES = [
    ("magenta", "#FF00FF"),
    ("cyan", "#00FFFF"),
    ("yellow", "#FFFF00"),
    ("blue", "#0000FF"),
    ("orange", "#FF7F00"),
    ("green", "#00FF00"),
]

DEFAULT_PET_NAME = "Sprout"
CANONICAL_BASE_PATH = "references/canonical-base.png"
BRAND_DISCOVERY_PATH = "references/brand-discovery.md"
LAYOUT_GUIDE_DIR = "references/layout-guides"
LAYOUT_GUIDE_SAFE_MARGIN_X = 18
LAYOUT_GUIDE_SAFE_MARGIN_Y = 16


def slugify(value: str) -> str:
    value = value.strip().lower()
    value = re.sub(r"[^a-z0-9]+", "-", value)
    value = re.sub(r"-{2,}", "-", value)
    return value.strip("-")


def display_from_slug(value: str) -> str:
    words = [word for word in re.split(r"[^a-zA-Z0-9]+", value.strip()) if word]
    return " ".join(word.capitalize() for word in words)


def concept_words(value: str) -> list[str]:
    stop_words = {
        "a",
        "an",
        "and",
        "app",
        "based",
        "codex",
        "compact",
        "digital",
        "for",
        "from",
        "in",
        "of",
        "on",
        "pet",
        "ready",
        "small",
        "the",
        "to",
        "with",
    }
    words = [
        word.lower()
        for word in re.findall(r"[a-zA-Z0-9]+", value)
        if word.lower() not in stop_words
    ]
    return words


def infer_name(args: argparse.Namespace, reference_paths: list[Path]) -> str:
    for raw_value in [args.display_name, args.pet_name]:
        value = raw_value.strip()
        if value:
            return value

    if args.pet_id.strip():
        display = display_from_slug(args.pet_id)
        if display:
            return display

    for raw_value in [args.pet_notes, args.description, args.brand_name]:
        words = concept_words(raw_value)
        if words:
            return words[0].capitalize()

    for path in reference_paths:
        display = display_from_slug(path.stem)
        if display:
            return display

    return DEFAULT_PET_NAME


def sentence(value: str) -> str:
    value = " ".join(value.strip().split())
    if not value:
        return value
    if value[-1] not in ".!?":
        value += "."
    return value


def infer_description(args: argparse.Namespace, reference_paths: list[Path]) -> str:
    if args.description.strip():
        return sentence(args.description)
    if args.pet_notes.strip():
        return sentence(f"A compact Codex pet: {args.pet_notes}")
    if args.brand_name.strip():
        # Brand names stay out of prompts: the endpoint refuses them and they risk
        # copying protected designs.
        return sentence("A compact original Codex pet shaped by the researched visual cues")
    if reference_paths:
        return "A compact Codex pet based on the provided reference image."
    return "A compact original Codex pet ready for animation."


def infer_pet_notes(args: argparse.Namespace, reference_paths: list[Path]) -> str:
    if args.pet_notes.strip():
        return args.pet_notes.strip()
    if args.description.strip():
        return args.description.strip().rstrip(".")
    if args.brand_name.strip():
        return "a compact original mascot shaped by the researched visual cues"
    if reference_paths:
        return "the pet shown in the reference image(s)"
    return "a compact original Codex pet"


def folder_safe(value: str) -> str:
    """角色名要当目录名用，先消毒（「Re:从零开始…」这类名字带冒号，Windows 上直接建不了目录）。"""
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", value).strip(" .")
    return cleaned or "character"


def default_output_dir(pet_id: str, display_name: str) -> Path:
    """默认落在 characters/<角色名>/hatch/ 下——与 make-character 的角色目录同居，
    pack.py 按白名单精确打包，hatch/ 永远进不了包；验收完随角色目录一起删。"""
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    return Path.cwd() / "characters" / folder_safe(display_name) / "hatch" / f"{pet_id}-{timestamp}"


def rel(path: Path, root: Path) -> str:
    return str(path.resolve().relative_to(root.resolve()))


def image_metadata(path: Path) -> dict[str, object]:
    with Image.open(path) as image:
        return {
            "path": str(path),
            "width": image.width,
            "height": image.height,
            "mode": image.mode,
            "format": image.format,
        }


def draw_dashed_line(
    draw: ImageDraw.ImageDraw,
    start: tuple[int, int],
    end: tuple[int, int],
    *,
    fill: str,
    dash: int = 8,
    gap: int = 6,
) -> None:
    x1, y1 = start
    x2, y2 = end
    if x1 == x2:
        step = dash + gap
        for y in range(min(y1, y2), max(y1, y2), step):
            draw.line((x1, y, x2, min(y + dash, max(y1, y2))), fill=fill)
        return
    if y1 == y2:
        step = dash + gap
        for x in range(min(x1, x2), max(x1, x2), step):
            draw.line((x, y1, min(x + dash, max(x1, x2)), y2), fill=fill)
        return
    raise ValueError("draw_dashed_line only supports horizontal or vertical lines")


def create_layout_guide(
    path: Path,
    state: str,
    frames: int,
    scale: int,
    generation_size: tuple[int, int],
) -> dict[str, object]:
    width, height = generation_size
    columns, rows = geo.grid_for_frames(frames)
    if width % columns or height % rows:
        raise SystemExit(
            f"generation size {width}x{height} does not divide into a {columns}x{rows} grid"
        )
    cell_width = width // columns
    cell_height = height // rows
    safe_margin_x = max(
        1, round(cell_width * LAYOUT_GUIDE_SAFE_MARGIN_X / geo.BASE_CELL_WIDTH)
    )
    safe_margin_y = max(
        1, round(cell_height * LAYOUT_GUIDE_SAFE_MARGIN_Y / geo.BASE_CELL_HEIGHT)
    )
    atlas_cell_width, atlas_cell_height = geo.cell_size(scale)
    dash = max(8, round(8 * cell_width / geo.BASE_CELL_WIDTH))
    gap = max(6, round(6 * cell_width / geo.BASE_CELL_WIDTH))

    image = Image.new("RGB", (width, height), "#f7f7f7")
    draw = ImageDraw.Draw(image)

    slot_index = 0
    for row in range(rows):
        for column in range(columns):
            left = column * cell_width
            top = row * cell_height
            right = left + cell_width - 1
            bottom = top + cell_height - 1
            used = slot_index < frames
            draw.rectangle(
                (left, top, right, bottom),
                outline="#111111" if used else "#9a9a9a",
                width=2,
            )
            if used:
                safe_left = left + safe_margin_x
                safe_top = top + safe_margin_y
                safe_right = right - safe_margin_x
                safe_bottom = bottom - safe_margin_y
                draw.rectangle(
                    (safe_left, safe_top, safe_right, safe_bottom),
                    outline="#2f80ed",
                    width=2,
                )
                center_x = left + cell_width // 2
                center_y = top + cell_height // 2
                draw_dashed_line(
                    draw,
                    (center_x, safe_top),
                    (center_x, safe_bottom),
                    fill="#b8b8b8",
                    dash=dash,
                    gap=gap,
                )
                draw_dashed_line(
                    draw,
                    (safe_left, center_y),
                    (safe_right, center_y),
                    fill="#b8b8b8",
                    dash=dash,
                    gap=gap,
                )
            slot_index += 1

    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)
    return {
        "state": state,
        "path": str(path),
        "width": width,
        "height": height,
        "frames": frames,
        "grid_columns": columns,
        "grid_rows": rows,
        "cell_width": cell_width,
        "cell_height": cell_height,
        "atlas_cell_width": atlas_cell_width,
        "atlas_cell_height": atlas_cell_height,
        "safe_margin_x": safe_margin_x,
        "safe_margin_y": safe_margin_y,
        "unused_slots": columns * rows - frames,
        "usage": "layout guide input only; do not copy visible guide lines into generated sprite strips",
    }


def create_layout_guides(
    run_dir: Path, scale: int, generation_size: tuple[int, int]
) -> list[dict[str, object]]:
    guide_dir = run_dir / LAYOUT_GUIDE_DIR
    return [
        create_layout_guide(
            guide_dir / f"{state}.png", state, frames, scale, generation_size
        )
        for state, _row, frames, _purpose in ROWS
    ]


def parse_hex_color(value: str) -> tuple[int, int, int]:
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        raise SystemExit(f"invalid chroma key color: {value}; expected #RRGGBB")
    return tuple(int(value[index : index + 2], 16) for index in (1, 3, 5))


def rgb_to_hex(rgb: tuple[int, int, int]) -> str:
    return f"#{rgb[0]:02X}{rgb[1]:02X}{rgb[2]:02X}"


def color_distance(left: tuple[int, int, int], right: tuple[int, int, int]) -> float:
    return math.sqrt(sum((left[index] - right[index]) ** 2 for index in range(3)))


def sampled_reference_pixels(paths: list[Path]) -> list[tuple[int, int, int]]:
    pixels: list[tuple[int, int, int]] = []
    for path in paths:
        with Image.open(path) as opened:
            image = opened.convert("RGBA")
            image.thumbnail((128, 128), Image.Resampling.LANCZOS)
            data = image.tobytes()
            for index in range(0, len(data), 4):
                red, green, blue, alpha = data[index : index + 4]
                if alpha <= 16:
                    continue
                pixels.append((red, green, blue))

    non_background = [
        pixel for pixel in pixels if not (pixel[0] > 244 and pixel[1] > 244 and pixel[2] > 244)
    ]
    return non_background or pixels


def choose_chroma_key(reference_paths: list[Path], requested: str) -> dict[str, object]:
    if requested.lower() != "auto":
        rgb = parse_hex_color(requested)
        hex_color = rgb_to_hex(rgb)
        # The name lands in every row prompt ("flat pure <name> #RRGGBB"), so a
        # known key must report its real color name instead of "user-selected".
        known = next((name for name, candidate in CHROMA_KEY_CANDIDATES if candidate == hex_color), "")
        return {
            "hex": hex_color,
            "rgb": list(rgb),
            "name": known or f"chroma key color {hex_color}",
            "selection": "manual",
        }

    pixels = sampled_reference_pixels(reference_paths)
    if not pixels:
        rgb = parse_hex_color("#FF00FF")
        return {
            "hex": "#FF00FF",
            "rgb": list(rgb),
            "name": "magenta",
            "selection": "fallback",
        }

    scored: list[tuple[float, int, str, tuple[int, int, int]]] = []
    for preference_index, (name, hex_color) in enumerate(CHROMA_KEY_CANDIDATES):
        rgb = parse_hex_color(hex_color)
        distances = sorted(color_distance(rgb, pixel) for pixel in pixels)
        percentile_index = max(0, min(len(distances) - 1, int(len(distances) * 0.01)))
        scored.append((distances[percentile_index], -preference_index, name, rgb))

    score, _preference, name, rgb = max(scored)
    return {
        "hex": rgb_to_hex(rgb),
        "rgb": list(rgb),
        "name": name,
        "selection": "auto",
        "score": round(score, 2),
    }


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text.rstrip() + "\n", encoding="utf-8")


def resolved_style_contract(style_preset: str, raw_style_notes: str) -> str:
    style_preset = style_preset.strip().lower()
    if style_preset not in STYLE_PRESETS:
        allowed = ", ".join(sorted(STYLE_PRESETS))
        raise SystemExit(f"invalid style preset: {style_preset}; expected one of: {allowed}")
    raw_style_notes = raw_style_notes.strip()
    preset_contract = STYLE_PRESETS[style_preset]
    if not raw_style_notes:
        return f"{PET_SAFE_STYLE} Style `{style_preset}`: {preset_contract}"
    return (
        f"{PET_SAFE_STYLE} Style `{style_preset}`: {preset_contract} "
        f"User style notes: {sentence(raw_style_notes)}"
    )


def compact(value: str) -> str:
    return " ".join(value.strip().split())


def brand_inspiration_line(args: argparse.Namespace) -> str:
    # Names stay in pet_request.json metadata; prompts get visual cues only.
    brand_brief = compact(args.brand_brief)
    if not brand_brief:
        return ""
    return (
        f"Visual cues only: {brand_brief} Use only broad mascot-safe cues; do not "
        "copy readable logos, marks, UI screenshots, or text."
    )


def base_pet_prompt(args: argparse.Namespace) -> str:
    pet_notes = args.pet_notes or "the pet shown in the reference image(s)"
    style_contract = resolved_style_contract(args.style_preset, args.style_notes)
    brand_line = brand_inspiration_line(args)
    brand_block = f"\nBrand inspiration: {brand_line}\n" if brand_line else "\n"
    chroma_key = args.chroma_key["hex"]
    chroma_name = args.chroma_key["name"]
    return f"""Create one clean full-body reference sprite for this Codex pet.

Pet identity: {sentence(pet_notes)}
{PROPORTION_LOCK}
Style: {style_contract}
{brand_block}
Place a single centered pose on a fully transparent background (true PNG alpha, never a painted checkerboard). If the renderer cannot output transparency, fall back to a perfectly flat pure {chroma_name} {chroma_key} chroma-key background. Keep the full pet visible, compact, readable at small desktop-pet size, and easy to animate. Preserve approved reference identity cues. No scenery, text, borders, shadows, glows, detached effects, or extra props. When a chroma background is used, keep {chroma_key} and close colors out of the pet, props, highlights, and effects."""


def row_stability_lock(
    frames: int,
    chroma_name: str,
    chroma_key: str,
    columns: int,
    rows: int,
) -> str:
    # The generation endpoint reliably produces three defects that no amount of
    # state wording suppresses, so every row prompt names them explicitly.
    unused = columns * rows - frames
    empty_space = (
        f"untouched background-only space (transparent, or flat {chroma_name} {chroma_key} "
        "if transparency is unavailable)"
    )
    unused_line = (
        f"\n- Leave the {unused} unused slot(s) as {empty_space}; "
        "do not place a figure or effect there."
        if unused
        else ""
    )
    return f"""Row stability lock — these override any other instruction:
- ABSOLUTE SIZE LOCK: all {frames} figures are the same drawing repeated at the same size — same head size, same torso length, same leg length, same overall height and width, same top-of-head height, same baseline. Only limbs, pose, and expression change between frames. Never draw one figure smaller, shorter, wider, or taller than its neighbours.
- CROSS-ROW SCALE LOCK: the two grid rows are one continuous animation at the identical drawing scale. Never draw the bottom row larger or smaller than the top row; compare head size, shoulder width, and ground baseline against frame 1.
- MOTION CONTINUITY LOCK: adjacent frames differ only slightly and read as one smooth loop;
- Leave a wide, clearly visible band of {empty_space} between neighbouring figures, both horizontally and vertically, and keep every figure clear of the outer edges. No hair, ear, horn, tail, sleeve, limb, or prop may touch, cross, or approach the next figure.
- Keep every grid row fully separated by background-only space; never let a figure straddle two rows.{unused_line}
- Draw nothing on the background except the {frames} complete figures: no question marks, exclamation marks, punctuation, ellipses, hearts, stars, sparkles, dots, sweat drops, motion arcs, speed lines, glow, shadow, halo, dust, smoke, icons, symbols, or logo-like marks. Express everything through pose and expression only."""


def row_reading_order(frames: int, columns: int, rows: int, chroma_name: str, chroma_key: str) -> str:
    background = (
        f"a fully transparent background (true PNG alpha, never a painted checkerboard); if "
        f"transparency is unavailable, use a perfectly flat pure {chroma_name} {chroma_key} background"
    )
    if rows == 1:
        return (
            f"Output exactly {frames} full-body frames in one left-to-right row on "
            f"{background}. Treat the row as {frames} invisible equal-width slots: "
            "one centered complete pose per slot, evenly spaced, with no overlap, clipping, "
            "unintended empty slots, labels, or borders."
        )
    unused = columns * rows - frames
    order = (
        f"Output exactly {frames} full-body frames in ONE image, arranged as {columns} columns x "
        f"{rows} rows on {background}. Reading order is row-major: the "
        f"top row is frames 1-{columns} from left to right; the bottom row is frames "
        f"{columns + 1}-{frames} from left to right."
    )
    if unused:
        order += (
            f" The remaining {unused} slot(s) stay empty background."
        )
    order += (
        f" Treat the canvas as {columns} columns x {rows} rows of invisible equal-size slots: "
        "one centered complete pose per slot, evenly spaced, with no overlap, clipping, "
        "unintended empty slots, labels, or borders."
    )
    return order


def row_prompt(
    args: argparse.Namespace,
    state: str,
    frames: int,
    columns: int,
    rows: int,
    generation_size: tuple[int, int],
) -> str:
    pet_notes = args.pet_notes or "the same pet from the approved base reference"
    style_contract = resolved_style_contract(args.style_preset, args.style_notes)
    chroma_key = args.chroma_key["hex"]
    chroma_name = args.chroma_key["name"]
    state_prompt = STATE_PROMPTS[state]
    state_requirements = "\n".join(f"- {line}" for line in STATE_REQUIREMENTS[state])
    stability_lock = row_stability_lock(
        frames, chroma_name, chroma_key, columns, rows
    )
    grid = f"{columns}x{rows}" if rows > 1 else f"{frames}x1"
    return f"""Create one animation grid for this Codex pet, state `{state}`.

Use the attached canonical base for identity. Use the attached layout guide only for slot count, spacing, centering, and padding; do not draw the guide.

{row_reading_order(frames, columns, rows, chroma_name, chroma_key)}

Identity: same pet in every frame: {sentence(pet_notes)} Preserve silhouette, face, proportions, markings, palette, material, style, and props.
Style: {style_contract}
Animation continuity: keep apparent pet scale and baseline stable across all {frames} frames. Move the pose within the slot instead of redrawing the pet larger or smaller frame to frame.

State action: {state_prompt}

State requirements:
{state_requirements}

{stability_lock}

Clean extraction: crisp edges, safe padding, no scenery, text, guide marks, painted checkerboard, shadows, glows, motion blur, speed lines, dust, detached effects, or stray pixels; when a chroma background is used, keep chroma-key colors out of the pet.

Output requirements: render this {frames}-frame {grid} grid at {generation_size[0]}x{generation_size[1]} — crisp linework, sharp facial details, fine individual hair strands, clean edges, no blur, no compression artifacts, no soft or muddy areas. Keep the same layout and identity."""


def retry_row_prompt(
    args: argparse.Namespace,
    state: str,
    frames: int,
    columns: int,
    rows: int,
    generation_size: tuple[int, int],
) -> str:
    pet_notes = args.pet_notes or "the canonical base pet"
    chroma_key = args.chroma_key["hex"]
    chroma_name = args.chroma_key["name"]
    state_prompt = STATE_PROMPTS[state]
    state_requirements = "\n".join(f"- {line}" for line in STATE_REQUIREMENTS[state])
    stability_lock = row_stability_lock(
        frames, chroma_name, chroma_key, columns, rows
    )
    grid = f"{columns}x{rows}" if rows > 1 else f"{frames}x1"
    background = (
        f"a fully transparent background (true PNG alpha, never a painted checkerboard); if "
        f"transparency is unavailable, use a perfectly flat pure {chroma_name} {chroma_key} background"
    )
    return f"""Create Codex pet row `{state}`: exactly {frames} full-body frames in a {grid} grid on {background} at {generation_size[0]}x{generation_size[1]}.

Use the attached canonical base for identity and the layout guide only for spacing. Same pet in every frame: {sentence(pet_notes)} Preserve silhouette, face, palette, material, proportions, markings, and props.

Keep apparent pet scale and baseline stable across all frames.

Action: {state_prompt}

State requirements:
{state_requirements}

{stability_lock}

{row_reading_order(frames, columns, rows, chroma_name, chroma_key)}

No text, boxes, guide marks, scenery, shadows, glows, motion blur, speed lines, dust, detached effects, or stray pixels; when a chroma background is used, keep {chroma_key} colors out of the pet."""



def make_jobs(
    run_dir: Path,
    copied_refs: list[dict[str, object]],
    scale: int,
    generation_size: tuple[int, int],
) -> list[dict[str, object]]:
    reference_inputs = [
        {"path": rel(Path(str(ref["copied_path"])), run_dir), "role": "pet reference"}
        for ref in copied_refs
    ]
    identity_reference_paths = [CANONICAL_BASE_PATH]
    jobs: list[dict[str, object]] = [
        {
            "id": "base",
            "kind": "base-pet",
            "status": "pending",
            "prompt_file": "prompts/base-pet.md",
            "input_images": reference_inputs,
            "output_path": "decoded/base.png",
            "depends_on": [],
            "generation_skill": "generation-layer",
            "requires_grounded_generation": bool(reference_inputs),
            "allow_prompt_only_generation": not reference_inputs,
        }
    ]
    for state, _row, frames, _purpose in ROWS:
        columns, grid_rows = geo.grid_for_frames(frames)
        cell_width, cell_height = geo.cell_size(scale)
        depends_on = ["base"]
        extra_inputs: list[dict[str, str]] = []
        derivation_policy: dict[str, object] = {
            "may_derive": False,
            "reason": "state requires its own generated animation semantics",
        }
        if state == "running-left":
            depends_on.append("running-right")
            extra_inputs.append(
                {
                    "path": "decoded/running-right.png",
                    "role": "rightward gait reference for leftward row decision",
                }
            )
            derivation_policy = {
                "may_derive": True,
                "may_derive_from": "running-right",
                "derivation": "framewise-horizontal-mirror-preserving-order",
                "requires_explicit_approval": True,
                "fallback_generation_skill": "generation-layer",
            }
        elif state not in NON_DERIVABLE_STATES:
            derivation_policy["reason"] = "no deterministic derivation is configured for this state"
        jobs.append(
            {
                "id": state,
                "kind": "row-strip",
                "status": "pending",
                "prompt_file": f"prompts/rows/{state}.md",
                "retry_prompt_file": f"prompts/row-retries/{state}.md",
                "input_images": [
                    {
                        "path": CANONICAL_BASE_PATH,
                        "role": "canonical identity reference",
                    },
                    {
                        "path": f"{LAYOUT_GUIDE_DIR}/{state}.png",
                        "role": (
                            f"layout guide for {columns} columns x {grid_rows} rows "
                            f"({frames} frames); use for spacing only, do not copy guide lines"
                        ),
                    },
                    *extra_inputs,
                ],
                "output_path": f"decoded/{state}.png",
                "depends_on": depends_on,
                "generation_skill": "generation-layer",
                "requires_grounded_generation": True,
                "allow_prompt_only_generation": False,
                "grid_columns": columns,
                "grid_rows": grid_rows,
                "cell_width": cell_width,
                "cell_height": cell_height,
                "generation_size": list(generation_size),
                "identity_reference_paths": identity_reference_paths,
                "parallelizable_after": depends_on,
                "derivation_policy": derivation_policy,
                "mirror_policy": derivation_policy if state == "running-left" else {},
            }
        )
    standard_job_ids = [state for state, _row, _frames, _purpose in ROWS]
    return jobs


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--pet-name",
        default="",
        help="User-facing pet name. Ask the user for this when practical; otherwise choose a short appropriate name.",
    )
    parser.add_argument(
        "--pet-id",
        default="",
        help="Stable pet folder/id slug. Defaults to the slugified pet name.",
    )
    parser.add_argument(
        "--display-name",
        default="",
        help="Display label. Defaults to the pet name.",
    )
    parser.add_argument("--description", default="")
    parser.add_argument("--reference", action="append", default=[])
    parser.add_argument("--output-dir", default="")
    parser.add_argument("--pet-notes", default="")
    parser.add_argument(
        "--brand-name",
        default="",
        help="Brand, company, or product name. Metadata label only; never written into a prompt.",
    )
    parser.add_argument(
        "--brand-brief",
        default="",
        help="Compact researched brand cue sentence for the base pet only.",
    )
    parser.add_argument(
        "--brand-source",
        action="append",
        default=[],
        help="Source URL used to produce the brand brief. May be passed multiple times.",
    )
    parser.add_argument(
        "--brand-discovery-file",
        default="",
        help="Optional markdown discovery brief to copy into the run for review.",
    )
    parser.add_argument(
        "--style-preset",
        default="auto",
        choices=sorted(STYLE_PRESETS),
        help="Pet-safe style preset to use across the base and all animation rows.",
    )
    parser.add_argument("--style-notes", default="")
    parser.add_argument(
        "--chroma-key",
        default="auto",
        help="Chroma key as #RRGGBB, or auto to choose a safe key from reference colors.",
    )
    parser.add_argument(
        "--cell-scale",
        type=int,
        default=geo.DEFAULT_CELL_SCALE,
        help=(
            f"Atlas cell scale N: cell = 192N x 208N. Default and maximum "
            f"{geo.MAX_CELL_SCALE}; larger scales exhaust memory in the despill pass."
        ),
    )
    parser.add_argument(
        "--generation-size",
        default=f"{geo.DEFAULT_GENERATION_SIZE[0]}x{geo.DEFAULT_GENERATION_SIZE[1]}",
        help="Generation canvas WIDTHxHEIGHT (official maximum 3840x2160).",
    )
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    if args.cell_scale < 1:
        raise SystemExit("--cell-scale must be greater than or equal to 1")
    if args.cell_scale > geo.MAX_CELL_SCALE:
        raise SystemExit(
            f"--cell-scale must be at most {geo.MAX_CELL_SCALE}; "
            "larger atlases exhaust memory in the despill pass"
        )
    generation_size = parse_generation_size(args.generation_size)
    atlas = atlas_spec(args.cell_scale)

    raw_reference_paths = [Path(raw_path).expanduser().resolve() for raw_path in args.reference]
    raw_brand_discovery_path = (
        Path(args.brand_discovery_file).expanduser().resolve()
        if args.brand_discovery_file.strip()
        else None
    )

    args.display_name = infer_name(args, raw_reference_paths)
    args.pet_name = (args.pet_name or args.display_name).strip()
    args.description = infer_description(args, raw_reference_paths)
    args.pet_notes = infer_pet_notes(args, raw_reference_paths)
    args.pet_id = slugify(args.pet_id or args.pet_name or args.display_name)
    args.style_preset = args.style_preset.strip().lower()
    args.style_contract = resolved_style_contract(args.style_preset, args.style_notes)
    args.brand_name = compact(args.brand_name)
    args.brand_brief = compact(args.brand_brief)
    args.brand_source = [compact(source) for source in args.brand_source if compact(source)]
    if not args.pet_id:
        raise SystemExit("pet id must contain at least one letter or digit")

    run_dir = (
        Path(args.output_dir).expanduser().resolve()
        if args.output_dir
        else default_output_dir(args.pet_id, args.display_name).resolve()
    )
    if run_dir.exists() and any(run_dir.iterdir()) and not args.force:
        raise SystemExit(f"{run_dir} already exists and is not empty; pass --force to reuse it")
    run_dir.mkdir(parents=True, exist_ok=True)

    ref_dir = run_dir / "references"
    prompt_dir = run_dir / "prompts"
    row_prompt_dir = prompt_dir / "rows"
    row_retry_prompt_dir = prompt_dir / "row-retries"
    for directory in [
        ref_dir,
        prompt_dir,
        row_prompt_dir,
        row_retry_prompt_dir,
        run_dir / "decoded",
        run_dir / "qa",
    ]:
        directory.mkdir(parents=True, exist_ok=True)

    copied_refs: list[dict[str, object]] = []
    copied_ref_paths: list[Path] = []
    for index, source in enumerate(raw_reference_paths, start=1):
        if not source.is_file():
            raise SystemExit(f"reference not found: {source}")
        suffix = source.suffix.lower() or ".png"
        copied = ref_dir / f"reference-{index:02d}{suffix}"
        shutil.copy2(source, copied)
        meta = image_metadata(copied)
        meta["source_path"] = str(source)
        meta["copied_path"] = str(copied)
        copied_refs.append(meta)
        copied_ref_paths.append(copied)

    brand_discovery_path = ""
    if raw_brand_discovery_path is not None:
        if not raw_brand_discovery_path.is_file():
            raise SystemExit(f"brand discovery file not found: {raw_brand_discovery_path}")
        copied_discovery = run_dir / BRAND_DISCOVERY_PATH
        shutil.copy2(raw_brand_discovery_path, copied_discovery)
        brand_discovery_path = rel(copied_discovery, run_dir)

    args.chroma_key = choose_chroma_key(copied_ref_paths, args.chroma_key)
    layout_guides = create_layout_guides(run_dir, args.cell_scale, generation_size)

    request = {
        "pet_id": args.pet_id,
        "display_name": args.display_name,
        "description": args.description,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "atlas": atlas,
        "cell_scale": args.cell_scale,
        "generation_size": list(generation_size),
        "rows": [
            {
                "state": state,
                "row": row,
                "frames": frames,
                "purpose": purpose,
                "grid_columns": geo.grid_for_frames(frames)[0],
                "grid_rows": geo.grid_for_frames(frames)[1],
            }
            for state, row, frames, purpose in ROWS
        ],
        "layout_guides": [
            {**guide, "path": rel(Path(str(guide["path"])), run_dir)} for guide in layout_guides
        ],
        "references": copied_refs,
        "chroma_key": args.chroma_key,
        "pet_notes": args.pet_notes,
        "style_preset": args.style_preset,
        "style_notes": args.style_notes,
        "style_contract": args.style_contract,
        "brand_name": args.brand_name,
        "brand_brief": args.brand_brief,
        "brand_sources": args.brand_source,
        "pet_safe_style": PET_SAFE_STYLE,
        "primary_generation_skill": "generation-layer",
    }
    if brand_discovery_path:
        request["brand_discovery_path"] = brand_discovery_path
    (run_dir / "pet_request.json").write_text(
        json.dumps(request, indent=2) + "\n", encoding="utf-8"
    )

    write_text(prompt_dir / "base-pet.md", base_pet_prompt(args))
    for state, _row, frames, _purpose in ROWS:
        columns, grid_rows = geo.grid_for_frames(frames)
        write_text(
            row_prompt_dir / f"{state}.md",
            row_prompt(args, state, frames, columns, grid_rows, generation_size),
        )
        write_text(
            row_retry_prompt_dir / f"{state}.md",
            retry_row_prompt(args, state, frames, columns, grid_rows, generation_size),
        )
    jobs = {
        "schema_version": 1,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "run_dir": str(run_dir),
        "primary_generation_skill": "generation-layer",
        "jobs": make_jobs(run_dir, copied_refs, args.cell_scale, generation_size),
    }
    (run_dir / "imagegen-jobs.json").write_text(json.dumps(jobs, indent=2) + "\n", encoding="utf-8")

    print(
        json.dumps(
            {
                "ok": True,
                "run_dir": str(run_dir),
                "request": str(run_dir / "pet_request.json"),
                "jobs": str(run_dir / "imagegen-jobs.json"),
                "ready_jobs": ["base"],
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
