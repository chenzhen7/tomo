#!/usr/bin/env python3
"""pack.py — 角色目录合法性校验 → 写 manifest.json (v5) → 出包 out/<角色名>.zip。

用法：
  <py> <skill目录>/pack.py <角色目录>

读的是 `dialogue.json`（由 agent 按 SKILL.md 格式直接输出）与根级可选的 `persona.txt`、`pet.json` +
`cover.(webp|png)` + `states/*.webm`。本脚本只做结构与容器契约校验：
- dialogue.json 存在、结构合法、至少有 1 条可用音频条目；
- 身体段存在时必须符合 tomo-webm 规范（pet.json + cover + states/*.webm 全量 EBML 与宽高比校验）；
- persona.txt 可选，存在时必须是合法 UTF-8 且 <= 10,000 个 UTF-16 码元；
- 打包使用 zipfile + ZIP_STORED（level 0），manifest.json 统一写 version: 5。
"""

from __future__ import annotations

import json
import os
import platform
import re
import sys
import zipfile

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

if sys.version_info < (3, 8):
    sys.exit(f"[pack] 需要 Python 3.8 或更高（当前 {platform.python_version()}）")

PET_JSON = "pet.json"
WEBM_COVER_NAMES = ("cover.webp", "cover.png")
PERSONA_TXT = "persona.txt"
PERSONA_MAX_LENGTH = 10_000
MARKET_MAX_MB = 200

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from webm_probe import (  # noqa: E402
    WEBM_ALLOWED_ASPECTS,
    WEBM_COVER_MAX_BYTES,
    classify_webm_aspect,
    is_square_aspect,
    missing_webm_core_states,
    parse_webm_pet_json,
    probe_image_dimensions,
    validate_webm_bytes,
)

_ILLEGAL_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED = {"CON", "PRN", "AUX", "NUL"} | {f"COM{i}" for i in range(1, 10)} | {
    f"LPT{i}" for i in range(1, 10)
}


def fail(msg: str) -> None:
    print(f"[pack] {msg}", file=sys.stderr)
    sys.exit(1)


def read_json(path: str):
    """一律显式 utf-8，避免 Windows 默认编码读中文 JSON 出错。"""
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def safe_filename(name: str):
    cleaned = _ILLEGAL_FILENAME.sub("_", name).strip(" .")
    if not cleaned:
        return "character", True
    if cleaned.upper().split(".")[0] in _RESERVED:
        cleaned += "_"
    return cleaned, cleaned != name


def main() -> None:
    argv = sys.argv[1:]
    if not argv:
        fail("用法：<py> <skill目录>/pack.py <角色目录>")
    staging_dir = argv[0]
    if not os.path.isdir(staging_dir):
        fail(f"找不到角色目录：{staging_dir}")

    spec_path = os.path.join(staging_dir, "dialogue.json")
    if not os.path.exists(spec_path):
        fail(f"找不到 {spec_path}（先按 SKILL.md 步骤③ 输出 dialogue.json）")
    try:
        spec = read_json(spec_path)
    except ValueError as err:
        fail(f"dialogue.json 不是合法 JSON：{err}")

    # ------------------------------------------------------------ 台词与事件

    name = spec.get("name")
    name = name.strip() if isinstance(name, str) and name.strip() else os.path.basename(
        os.path.abspath(staging_dir)
    )

    errors = []
    manifest_events = []
    referenced = []
    seen_files = set()

    sections = spec.get("events")
    if not isinstance(sections, list) or not sections:
        errors.append("dialogue.json 的 events 为空或不是数组（至少要有一个事件和一条台词）")
    else:
        audio_dir = os.path.join(staging_dir, "audio")
        seen_events = set()
        for section in sections:
            event = section.get("event") if isinstance(section, dict) else None
            if not isinstance(event, str) or not event.strip():
                errors.append(f"事件项缺 event 字段：{json.dumps(section, ensure_ascii=False)[:120]}")
                continue
            if event in seen_events:
                errors.append(f"事件重复：{event}（同一个事件只能出现一次）")
                continue
            seen_events.add(event)

            items = section.get("items")
            audios = []
            for item in items if isinstance(items, list) else []:
                file = item.get("file") if isinstance(item, dict) else None
                if not isinstance(file, str) or not file.strip():
                    errors.append(
                        f"条目缺 file：{json.dumps(item, ensure_ascii=False)[:120]}"
                    )
                    continue
                if any(c in file for c in ("/", "\\")) or file in (".", ".."):
                    errors.append(f"非法文件名（必须是 audio/ 下的裸文件名）：{file}")
                    continue
                if not isinstance(item.get("text"), str) or not item["text"].strip():
                    errors.append(f"条目缺少 text：{file}")
                    continue
                if not os.path.exists(os.path.join(audio_dir, file)):
                    errors.append(f"音频未生成：audio/{file}（先跑 tts.py）")
                    continue
                if file not in seen_files:
                    seen_files.add(file)
                    referenced.append(file)
                audios.append({"file": file, "label": item["text"].strip()})

            if not audios:
                errors.append(f"事件没有可用的音频条目：{event}（要么删掉它，要么补上台词）")
            manifest_events.append({"event": event, "audios": audios})

    clip_count = sum(len(ev["audios"]) for ev in manifest_events)
    if clip_count == 0:
        errors.append("一条音频都没有（至少要有 1 条台词）")

    # ------------------------------------------------------------ 身体段：tomo-webm (v5)

    root_entries = os.listdir(staging_dir)
    has_pet_json = PET_JSON in root_entries
    covers_found = [n for n in root_entries if n in WEBM_COVER_NAMES]
    has_states_dir = os.path.isdir(os.path.join(staging_dir, "states"))
    has_body = False
    webm_body_files = []
    webm_missing_core = []

    case_wrong = [
        n
        for n in root_entries
        if (n.lower() in WEBM_COVER_NAMES or n.lower() == PET_JSON)
        and n not in WEBM_COVER_NAMES
        and n != PET_JSON
    ]
    if case_wrong:
        errors.append(
            f"文件名大小写不对：{' / '.join(case_wrong)}"
            f"——必须是全小写的 {PET_JSON} 与 {' / '.join(WEBM_COVER_NAMES)}"
        )
    elif not has_pet_json and (covers_found or has_states_dir):
        errors.append(f"身体段不完整：存在封面或 states/ 但缺少 {PET_JSON}")
    elif has_pet_json:
        try:
            pet_obj = read_json(os.path.join(staging_dir, PET_JSON))
        except ValueError as err:
            errors.append(f"pet.json 不是合法 JSON：{err}")
            pet_obj = None

        if pet_obj is not None:
            has_body = True
            try:
                parsed_webm = parse_webm_pet_json(pet_obj)
            except ValueError as err:
                errors.append(str(err))
                parsed_webm = None

            if parsed_webm:
                cover_rel = parsed_webm["cover"]
                cover_abs = os.path.join(staging_dir, cover_rel)
                if not os.path.isfile(cover_abs):
                    errors.append(f"WebM 宠物包缺少封面文件：{cover_rel}")
                    cover_dim = None
                else:
                    with open(cover_abs, "rb") as f:
                        cover_bytes = f.read()
                    if len(cover_bytes) > WEBM_COVER_MAX_BYTES:
                        errors.append(f"封面 {cover_rel} 体积超过 5MB 上限")
                        cover_dim = None
                    else:
                        try:
                            cover_dim = probe_image_dimensions(cover_bytes, cover_rel)
                            if not is_square_aspect(cover_dim):
                                errors.append(
                                    f"封面 {cover_rel}（{cover_dim[0]}×{cover_dim[1]}）宽高比必须为 1:1（误差 ≤ 1%）"
                                )
                            else:
                                webm_body_files.append(cover_rel)
                        except ValueError as err:
                            errors.append(str(err))
                            cover_dim = None

                video_rels = []
                for rel_list in parsed_webm["states"].values():
                    for r in rel_list:
                        if r not in video_rels:
                            video_rels.append(r)
                for r in parsed_webm["extras"]:
                    if r not in video_rels:
                        video_rels.append(r)

                if not video_rels:
                    errors.append("WebM 宠物包缺少动作视频")
                for rel in video_rels:
                    v_abs = os.path.join(staging_dir, rel)
                    if not os.path.isfile(v_abs):
                        errors.append(f"WebM 宠物包缺少动作视频：{rel}")
                        continue
                    with open(v_abs, "rb") as f:
                        v_bytes = f.read()
                    try:
                        v_probe = validate_webm_bytes(v_bytes, rel)
                        if classify_webm_aspect((v_probe["width"], v_probe["height"])) is None:
                            errors.append(
                                f"{rel}（{v_probe['width']}×{v_probe['height']}）画幅不合法；"
                                f"仅允许 {' / '.join(WEBM_ALLOWED_ASPECTS)}（误差 ≤ 1%）"
                            )
                        else:
                            webm_body_files.append(rel)
                    except ValueError as err:
                        errors.append(str(err))

                webm_missing_core = missing_webm_core_states(parsed_webm["states"])

    # ------------------------------------------------------------ 人格：可选，有则严格校验

    persona_value = None
    persona_note = None
    persona_case_wrong = [
        n for n in root_entries if n.lower() == PERSONA_TXT and n != PERSONA_TXT
    ]
    if persona_case_wrong:
        errors.append(
            f"文件名大小写不对：{' / '.join(persona_case_wrong)}——必须是全小写的 {PERSONA_TXT}"
        )
    elif PERSONA_TXT in root_entries:
        persona_path = os.path.join(staging_dir, PERSONA_TXT)
        if not os.path.isfile(persona_path):
            errors.append(f"{PERSONA_TXT} 必须是文件，不能是目录")
        else:
            try:
                with open(persona_path, "rb") as f:
                    text = f.read().decode("utf-8-sig")
            except UnicodeDecodeError as err:
                errors.append(f"{PERSONA_TXT} 不是有效的 UTF-8：{err}")
            else:
                value = text.strip()
                if not value:
                    persona_note = f"{PERSONA_TXT} 为空，按没有人格处理，未打进包"
                else:
                    length = len(value.encode("utf-16-le")) // 2
                    if length > PERSONA_MAX_LENGTH:
                        errors.append(
                            f"{PERSONA_TXT} 不能超过 {PERSONA_MAX_LENGTH} 个字符"
                            f"（当前 {length} 个）"
                        )
                    else:
                        persona_value = value
    else:
        persona_note = (
            f"未找到 {PERSONA_TXT}：包仍可导入，聊天会使用内核提示词；"
            "要角色人格就回到 SKILL.md 步骤②"
        )

    if errors:
        fail("校验未通过，未写 manifest.json、未出包：\n" + "\n".join(f"  - {e}" for e in errors))

    # ------------------------------------------------------------ 写 manifest.json (v5)

    manifest_path = os.path.join(staging_dir, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(
            {
                "format": "tomochar",
                "version": 5,
                "name": name,
                "exportedAt": _iso_now(),
                "events": manifest_events,
            },
            f,
            ensure_ascii=False,
            indent=2,
        )
        f.write("\n")

    # ------------------------------------------------------------ 出包

    out_dir = os.path.join(staging_dir, "out")
    os.makedirs(out_dir, exist_ok=True)
    zip_name, renamed = safe_filename(name)
    zip_path = os.path.join(out_dir, f"{zip_name}.zip")

    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_STORED) as zf:
        zf.write(manifest_path, "manifest.json")
        for file in referenced:
            zf.write(os.path.join(staging_dir, "audio", file), f"audio/{file}")
        if has_body:
            zf.write(os.path.join(staging_dir, PET_JSON), PET_JSON)
            for rel in webm_body_files:
                zf.write(os.path.join(staging_dir, rel), rel)
        if persona_value is not None:
            zf.writestr(PERSONA_TXT, persona_value.encode("utf-8"))

    size_mb = os.path.getsize(zip_path) / 1024 / 1024
    persona_summary = "无"
    if persona_value is not None:
        persona_summary = f"{len(persona_value.encode('utf-16-le')) // 2} 字符"
    body_summary = "tomo-webm (v5)" if has_body else "无"
    print(
        "[pack] ✓ 校验通过，已写 manifest.json 并出包\n"
        f"  角色：{name}\n"
        f"  事件 {len(manifest_events)} 个 / 音频 {clip_count} 条 / 身体段：{body_summary}\n"
        f"  人格：{persona_summary}\n"
        f"  包：{zip_path}（{size_mb:.2f} MB）\n"
        f"  导入：tomo 应用 → 角色管理 → 导入"
    )
    if persona_note:
        print(f"  ⚠ {persona_note}", file=sys.stderr)
    if renamed:
        print(f"  ⚠ 角色名里有文件名非法字符，包名改成了 {zip_name}.zip", file=sys.stderr)
    if not has_body:
        print(
            "  ⚠ 无身体段：本地导入可用，但达不到上架门槛（上架要求见 SKILL.md 步骤⑦ 自查表）",
            file=sys.stderr,
        )
    elif webm_missing_core:
        print(
            f"  ⚠ WebM 身体缺少 7+1 核心态（{' / '.join(webm_missing_core)}）：本地导入可用，但上架市场会被拒绝",
            file=sys.stderr,
        )
    if size_mb > MARKET_MAX_MB:
        print(
            f"  ⚠ 包 {size_mb:.0f} MB 超过市场上传的 {MARKET_MAX_MB:.0f} MB 上限"
            "（本地导入不受影响，上架会被服务端拒）",
            file=sys.stderr,
        )

    audio_dir = os.path.join(staging_dir, "audio")
    on_disk = sorted(n for n in os.listdir(audio_dir) if os.path.isfile(os.path.join(audio_dir, n)))
    orphans = [n for n in on_disk if n not in seen_files]
    subdirs = sorted(n for n in os.listdir(audio_dir) if os.path.isdir(os.path.join(audio_dir, n)))
    if orphans:
        print(
            f"  ⚠ audio/ 下有 {len(orphans)} 个文件没被 dialogue.json 引用，未打进包：\n"
            + "\n".join(f"      {n}" for n in orphans)
            + "\n    要收进包就把它写进 dialogue.json 的某个事件；不要就删掉",
            file=sys.stderr,
        )
    if subdirs:
        print(
            f"  ⚠ audio/ 下有子目录，音频条目只能是裸文件名，未打进包：{' / '.join(subdirs)}",
            file=sys.stderr,
        )


def _iso_now() -> str:
    """与应用导出的 exportedAt 同形（JS `new Date().toISOString()`）：毫秒 + Z。"""
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        fail("已中断")
    except Exception as err:  # noqa: BLE001
        fail(str(err))
