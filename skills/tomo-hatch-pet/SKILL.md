---
name: tomo-hatch-pet
description: Create transparent tomo-webm desktop pets (`cover.webp` + `states/*.webm` + `pet.json`) from character art using built-in Image-to-Video APIs and ffmpeg VP9 alpha encoding.
---

# Hatch Pet (`tomo-webm`)

产出透明通道 VP9 WebM 格式的 tomo 桌宠身体资产（`cover.webp` + `states/*.webm` + `pet.json`），包含 **7 + 1 核心动作**（`idle` / `running` / `poke` / `success` / `waving` / `waiting` / `failed` + `dragging`）、可选 `review`、每态多变体及 `extra-*.webm` 额外互动动作。

- **`<skill>`** = 本 skill 所在目录；**`<py>`** = 可用 Python 3.8+ 启动器（Windows 先试 `py -3` 再试 `python`，macOS/Linux 先试 `python3` 再试 `python`）。
- 依赖：Python 3.8+ 与 Pillow（`<py> -m pip install Pillow`）、带 `libvpx-vp9` 的 ffmpeg。

## 核心规则

- **中文提示词**：选定中国厂商视频后端（`minimax` / `wan` / `kling`）时，将视频提示词（含 `prompts.json` 中的动作词）翻译为中文后再生成。
- **禁止擅自重试**：生成过程中第一次失败或效果不合格（图片、视频）时，必须把失败的图或视频**本身**展示给用户；未经用户明确同意，禁止重新生成第二次或自动重抽，避免额度被额外扣减。
- **产物展示要求**：每次生图、出视频（含质检不通过时），都要把实际产物（如 `base.png`、`cover.webp`、`states/*.webm`）交给用户查看，禁止只给文字结论或只提抽帧 QA 路径；支持媒体预览的环境直接内联展示，不支持时给出完整路径/可点击链接（需要时附关键帧拼图辅助）。
- **正负向词隔离**：正向提示词只写肯定句；负向词仅通过 `--negative-prompt` 单独传给支持的后端，绝不拼进正向词。每个状态的动作词写入 `<work>/prompts.json`，缺失直接报错。
- **首尾帧锁定基准帧**：除 `failed` 仅传首帧外，所有动作首尾帧都等于自己的基准帧；缺少 `bases/<state>.png` 直接报错。
- 参考文档：`references/style-presets.md`（风格预设与头身比例锁）、`references/prompt-templates.md`（基准图与动作提示词模板）、`references/specs.md`（资产规格、时长与脚本细节）、`references/providers.md`（后端、中转与插件）。

## 制作流程

1. **检查后端**：`<py> <skill>/scripts/i2v.py check`，按 `references/providers.md` 选定用户已配置 Key 的后端。
2. **准备基准图**：先按 `references/style-presets.md` 让用户选定风格预设；再按 `references/prompt-templates.md` 的通用基准图模板写 `<work>/base-prompt.md`，得到主体完整、正微侧立姿、透明底的全身图 `<work>/base.png`（即 `idle` 基准帧），并同步留存到角色目录 `characters/<角色名>/base.png`；来源可为用户提供、Agent 内置图像工具，或 `<skill>/vendor/image_gen.py`（`generate` / `edit`，见 `--help`）。生成后展示 `<work>/base.png` 给用户确认。
3. **确认设计并生成基准帧**：按 `references/prompt-templates.md` 与用户确认每个状态的动作、姿势与画幅（默认 `1:1`，跳跃/悬空建议 `3:4`，横向大动作可选 `4:3`），写入 `<work>/prompts.json` 与 `<work>/base-prompts/<state>.md`；以 `base.png` 为源编辑生成 `<work>/bases/<state>.png`，运行 `<py> <skill>/scripts/i2v.py sheet --work <work>`，把基准图与总览图（含各状态画幅标签）交给用户确认。
4. **试跑 `idle`**：`<py> <skill>/scripts/i2v.py generate --base <work>/base.png --work <work> --provider <后端ID>`（按 `references/specs.md` 推荐时长传 `--duration`，避免落回后端默认值），展示 `cover.webp` 与 `states/idle.webm` 给用户确认。可用 `--dry-run` 预览最终提示词与画幅；临时覆盖画幅加 `--aspect {1:1,3:4,4:3}`；角色主色含亮绿时加 `--bg blue`。
5. **批量与重抽**：用户确认 `idle` 后加 `--all` 生成剩余核心动作（已成功的自动跳过）；按 `references/specs.md` 推荐时长分批传入 `--duration`（避免全部落回后端默认值，模型最短档位为 4s 时按 4s 生成）。经用户同意后，重抽单条加 `--states <state> --force`；新增 `extra-*.webm` 用 `--states extra-<name>`。外部生成的视频用 `webm_pet.py cover` / `convert` 转码进 `<work>/states/`。生成或重抽完成后，展示对应 `states/*.webm` 产物给用户确认后再打包。
6. **校验落盘**：`<py> <skill>/scripts/webm_pet.py package --source-dir <work> --out-dir characters/<角色名> --name "<角色名>"`，并确保基准图 `base.png`（及需要复用的 `bases/`）位于 `characters/<角色名>/` 下；`bases/` 与 `states/*.webm` 不加入 git。
