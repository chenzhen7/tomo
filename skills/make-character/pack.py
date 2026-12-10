#!/usr/bin/env python3
"""pack.py — 角色目录的**合法性校验** → 写 manifest.json → 出包 out/<角色名>.zip。

用法：
  <py> <skill目录>/pack.py <角色目录>

读的是 `dialogue.json`（由 agent 按 SKILL.md 的格式直接输出）与根级可选的 `persona.txt`，
本脚本**不解析 Markdown**、**不带任何白名单常量**——事件名、音频扩展名与人格六段写法都写在
SKILL.md 里，由写 dialogue.json / persona.txt 的 agent 负责遵守。这里只管「文件在不在、结构对不对」。

只判「这个包能不能被 tomo 导入」，**不判能不能上架市场**。
上架的两道门槛（身体段齐备、8 个可绑事件各至少一条语音）写在 SKILL.md 的自查表里——
那是「分享给别人」的约束，而本脚本服务的是「本地能用」。唯一的例外是身体段：那一条是结构性的，
有就报有、没有就提一句，但不拦。

硬错误（非零退出、不写 manifest.json、不出包）——错了包导不进去：
- dialogue.json 不存在 / 不是合法 JSON / events 不是数组
- 事件项缺 event 或 items；同一个事件出现两次
- 条目的 file 不是裸文件名，或 audio/<file> 不存在；条目 text 为空
- 某个事件一条可用音频都没有；全部加起来一条都没有（门槛放宽到「至少 1 条」）
- 身体段**只在一半**：pet.json 与 spritesheet.* 必须同时有或同时无
  （只有一个 → tomo 导入侧直接拒绝，报「身体段不完整」）
- 身体段文件名**大小写不对**：导入侧按精确名字找 `pet.json` / `spritesheet.webp`，
  写成 `Pet.json` / `Spritesheet.png` 在 Windows 上看着是同一个文件，进包后却找不到
- 两种图集扩展名并存（.webp 与 .png 同时存在时「用哪张」全凭探测顺序，
  表现为「换完宠物不换脸」，是最难查的一类错）
- pet.json 不是合法 JSON
- persona.txt 不是严格 UTF-8 / 超过 10,000 个 UTF-16 码元 / 不是普通文件 / 文件名大小写不对
  （大小写不对时导入侧按精确名 `persona.txt` 找不到，等同于没有）

不做的判断（别在这里加）：图集几何、画质、9 行动作对不对——前者由渲染进程当唯一裁判
（src/lib/pet-sheet.ts），后两者没有机器判据，只能人看。

打包用 `zipfile` + **ZIP_STORED**（只存储不压缩），与应用导出的包同构。
包内条目一律在根级（`manifest.json` / `audio/<文件>` / `pet.json` / 图集 / `persona.txt`），不套目录。
manifest 一律写 v4；`persona.txt` 可选，缺失或空白只警告、不拦。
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

# 导入侧（CharacterArchiveService）按精确名字找这些文件，大小写不符等同于不存在
SHEET_NAMES = ("spritesheet.webp", "spritesheet.png")
PET_JSON = "pet.json"
PERSONA_TXT = "persona.txt"
# 与 tomo/src/shared/chat.ts 的 PERSONA_MAX_LENGTH、Java String.length() 同一口径：
# UTF-16 码元数，不是 Python 的 len()（码点数）。改上限时三处一起改。
PERSONA_MAX_LENGTH = 10_000
# 市场上传的体积上限（docs/contracts/角色库包格式.md）；本地导入不限，所以只提醒不拦
MARKET_MAX_MB = 200

_ILLEGAL_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED = {"CON", "PRN", "AUX", "NUL"} | {f"COM{i}" for i in range(1, 10)} | {
    f"LPT{i}" for i in range(1, 10)
}


def fail(msg: str) -> None:
    print(f"[pack] {msg}", file=sys.stderr)
    sys.exit(1)


def read_json(path: str):
    """一律显式 utf-8：Windows 上 open() 默认用 cp936，读中文 dialogue.json 会炸或读成乱码。"""
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def safe_filename(name: str):
    """角色名要当 zip 文件名用，先消毒（「Re:从零开始…」这类名字带冒号，不处理会直接写失败）。"""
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
    referenced = []  # 保序去重：同一音频被多个事件引用时只进包一份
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
                # v3 manifest：label 就是这条音频的原台词（dialogue.json 的 text）
                audios.append({"file": file, "label": item["text"].strip()})

            if not audios:
                errors.append(f"事件没有可用的音频条目：{event}（要么删掉它，要么补上台词）")
            manifest_events.append({"event": event, "audios": audios})

    # 门槛的放宽点就在这：从「8 个事件各至少一条」降到「至少一条」。缺哪个事件不再拦，
    # 因为本地导入侧容忍残缺（只是那个场景哑掉），只有分享到市场才要求补齐。
    clip_count = sum(len(ev["audios"]) for ev in manifest_events)
    if clip_count == 0:
        errors.append("一条音频都没有（至少要有 1 条台词）")

    # ------------------------------------------------------------ 身体段：有则齐，无则允

    root_entries = os.listdir(staging_dir)
    sheets = [n for n in root_entries if n in SHEET_NAMES]
    has_pet_json = PET_JSON in root_entries
    # 大小写不符时单报一条——此时再说「有 pet.json 但没有 spritesheet」只会让人对着屏幕找不到文件
    case_wrong = [
        n
        for n in root_entries
        if (n.lower() in SHEET_NAMES or n.lower() == PET_JSON) and n not in SHEET_NAMES and n != PET_JSON
    ]
    if case_wrong:
        errors.append(
            f"文件名大小写不对：{' / '.join(case_wrong)}"
            f"——必须是全小写的 {PET_JSON} 与 {SHEET_NAMES[0]} / {SHEET_NAMES[1]}"
            "（Windows 上看着是同一个文件，导入侧却是按精确名字找的，进包后等同于不存在）"
        )
    else:
        if len(sheets) > 1:
            errors.append(
                f"图集扩展名并存：{' / '.join(sheets)}（只能留一个——并存时用哪张全凭探测顺序，"
                "会表现成「换完宠物不换脸」。删掉不要的那张）"
            )
        if has_pet_json != bool(sheets):
            errors.append(
                f"身体段不完整：有 {PET_JSON} 但没有 {' / '.join(SHEET_NAMES)}"
                if has_pet_json
                else f"身体段不完整：有 {sheets[0]} 但没有 {PET_JSON}"
            )
    if has_pet_json:
        try:
            read_json(os.path.join(staging_dir, PET_JSON))
        except ValueError as err:
            errors.append(f"pet.json 不是合法 JSON：{err}")

    # ------------------------------------------------------------ 人格：可选，有则严格校验

    persona_value = None
    persona_note = None
    persona_case_wrong = [
        n for n in root_entries if n.lower() == PERSONA_TXT and n != PERSONA_TXT
    ]
    if persona_case_wrong:
        errors.append(
            f"文件名大小写不对：{' / '.join(persona_case_wrong)}——必须是全小写的 {PERSONA_TXT}"
            "（Windows 上看着是同一个文件，导入侧却是按精确名字找的，进包后等同于没有人格）"
        )
    elif PERSONA_TXT in root_entries:
        persona_path = os.path.join(staging_dir, PERSONA_TXT)
        if not os.path.isfile(persona_path):
            errors.append(f"{PERSONA_TXT} 必须是文件，不能是目录")
        else:
            try:
                # utf-8-sig 去 BOM；默认 strict，坏字节直接抛 UnicodeDecodeError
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

    # ------------------------------------------------------------ 写 manifest.json

    manifest_path = os.path.join(staging_dir, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(
            {
                "format": "tomochar",
                "version": 4,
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

    sheet = sheets[0] if sheets else None
    out_dir = os.path.join(staging_dir, "out")
    os.makedirs(out_dir, exist_ok=True)
    zip_name, renamed = safe_filename(name)
    zip_path = os.path.join(out_dir, f"{zip_name}.zip")

    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_STORED) as zf:
        zf.write(manifest_path, "manifest.json")
        for file in referenced:
            zf.write(os.path.join(staging_dir, "audio", file), f"audio/{file}")
        if has_pet_json:
            zf.write(os.path.join(staging_dir, PET_JSON), PET_JSON)
        if sheet:
            zf.write(os.path.join(staging_dir, sheet), sheet)
        if persona_value is not None:
            # 写 trim 后的文本：与应用导入后存进 DB 的内容一致，避免包内带着首尾空白
            zf.writestr(PERSONA_TXT, persona_value.encode("utf-8"))

    size_mb = os.path.getsize(zip_path) / 1024 / 1024
    persona_summary = "无"
    if persona_value is not None:
        persona_summary = f"{len(persona_value.encode('utf-16-le')) // 2} 字符"
    print(
        "[pack] ✓ 校验通过，已写 manifest.json 并出包\n"
        f"  角色：{name}\n"
        f"  事件 {len(manifest_events)} 个 / 音频 {clip_count} 条 / 身体段 {'有' if sheet else '无'}\n"
        f"  人格：{persona_summary}\n"
        f"  包：{zip_path}（{size_mb:.2f} MB）\n"
        f"  导入：tomo 应用 → 角色管理 → 导入"
    )
    if persona_note:
        print(f"  ⚠ {persona_note}", file=sys.stderr)
    if renamed:
        print(f"  ⚠ 角色名里有文件名非法字符，包名改成了 {zip_name}.zip", file=sys.stderr)
    if not sheet:
        print(
            "  ⚠ 无身体段：本地导入可用，但达不到上架门槛（上架要求见 SKILL.md 步骤⑦ 自查表）",
            file=sys.stderr,
        )
    if size_mb > MARKET_MAX_MB:
        print(
            f"  ⚠ 包 {size_mb:.0f} MB 超过市场上传的 {MARKET_MAX_MB:.0f} MB 上限"
            "（本地导入不受影响，上架会被服务端拒）",
            file=sys.stderr,
        )

    # 条目录进去了、盘上还躺着的那些没进包——出声，别让用户以为压漏了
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
    except Exception as err:  # noqa: BLE001 — 顶层兜底：原样报出，不吞
        fail(str(err))
