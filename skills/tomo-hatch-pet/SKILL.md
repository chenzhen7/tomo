---
name: tomo-hatch-pet
description: Create, animate, key, validate, and package tomo-webm desktop pets (`cover.webp` + `states/*.webm` + `pet.json`) from character art, generated images, or visual references using built-in Image-to-Video APIs (MiniMax Hailuo, Alibaba Wan, Kling, Google Veo) and ffmpeg VP9 alpha encoding.
---

# Hatch Pet (`tomo-webm`)

产出透明通道 VP9 WebM 格式的 tomo 桌宠身体资产（`cover.webp` + `states/*.webm` + `pet.json`），支持 **6 + 1 核心动作**（`idle` / `running` / `poke` / `waving` / `waiting` / `failed` + `dragging`）、可选 `review`、每态多变体及 `extra-*.webm` 额外互动动作。

> 本文档两个命令占位符：
> **`<skill>`** = 本 skill 所在目录；
> **`<py>`** = 可用的 Python 3.8+ 启动器（Windows 先试 `py -3` 再试 `python`，macOS/Linux 先试 `python3` 再试 `python`，以打印版本号为准）。

## 运行依赖

- **Python 3.8+ 与 Pillow**：验证 `<py> -c "import PIL"`，缺失则 `<py> -m pip install Pillow`。
- **ffmpeg（带 `libvpx-vp9`）**：验证 `ffmpeg -version`，缺失则提示用户安装并加入 `PATH`。

## 全局规则

- **禁止擅自重试**：生成过程中第一次失败或效果不合格（图片、视频）时，必须把失败的图或视频展示给用户；未经用户明确同意，禁止重新生成第二次或自动重抽，避免额度被额外扣减。

## 动作资产规格

- 推荐输出尺寸：`384x416` 或 `576x624`（`12:13` 比例，24 FPS）。
- 容器要求：`DocType=webm`、`CodecID=V_VP9`、`AlphaMode=1`（`yuva420p` 透明通道）、时长 `300ms–15000ms`、单文件 `<= 10MB`、`cover <= 5MB`，且全包 `.webm` 与 `cover` 宽高比误差 `<= 1%`。
- 角色目录下 `pet.json`、封面与 `states/*.webm` 文件名一律全小写。
- **推荐动作时长（仅作节奏参考，不作硬性约束）**：
  - **基础循环态**：`idle` **4.5–6s**（最耐看，适合配 2–3 个变体）、`running` **3–4s**（节拍稳不易飘移）、`waiting` **4–5s**、`dragging` **2.5–4s**（基准帧即悬空姿势，全程悬空摇摆弹动且无缝循环）、`review` **4–5s**；
  - **瞬时反应态**：`poke` **1.5–2.5s**、`waving` **2–3s**、`failed` **2–3s**（简短干脆，其中 `failed` 播放期间会屏蔽点击交互，不宜过长）；
  - **额外互动 `extra-*`**：**3–6s**（低频触发且可被打断，可按表现需要适当放宽）；若所选模型最短档位为 `4s`（如 MiniMax / Veo），瞬时态直接按 `4s` 自然生成即可。

## 标准制作流程

### 1. 检查图生视频后端与代理环境

先执行密钥扫描，查看本机已配置哪些官方图生视频后端与代理状态：

```bash
<py> <skill>/scripts/i2v.py check
```

| 后端 ID | 厂商 / 模型系列 | 密钥环境变量 | Base URL 环境变量（中转/多区域） | 默认模型 | 备注 |
|---|---|---|---|---|---|
| `minimax` | MiniMax 海螺（Hailuo） | `MINIMAX_API_KEY` | `MINIMAX_BASE_URL` | `MiniMax-H3` | 语音阶段若已配 `MINIMAX_API_KEY` 可直接复用；新协议支持首尾帧闭环、768P/2K；`--model MiniMax-Hailuo-2.3` 可切回旧模型；海外默认可设 `https://api.minimax.io` |
| `wan` | 阿里云百炼 通义万相 | `DASHSCOPE_API_KEY` | `DASHSCOPE_BASE_URL` | `wan3.0-video` | 新协议 `media` 支持首尾帧、480P/720P/1080P、2–30 秒；`--model` 可切 `wan2.7-i2v-2026-04-25` / `wan2.6-i2v` / `wan2.6-i2v-flash` 等；业务空间专属域名用 `DASHSCOPE_BASE_URL` 指定，新加坡区可设 `https://dashscope-intl.aliyuncs.com` |
| `kling` | 可灵 Kling AI | `KLING_ACCESS_KEY` + `KLING_SECRET_KEY`（或 `KLING_API_KEY`） | `KLING_BASE_URL` | `kling-4.0` | 新协议支持首尾帧、720p/1080p/4k、3–30 秒；`--model` 可切 `kling-4.0-flash` / `kling-2.6` / 旧版 `kling-v2-6`；新协议 `--resolution` 取 `480p`/`720p`/`1080p`/`4k`（旧模型为 `std`/`pro`） |
| `veo` | Google Gemini Veo | `GEMINI_API_KEY` | `GEMINI_BASE_URL` | `veo-3.1-generate-preview` | 画幅固定 `9:16` / `16:9`，脚本自动铺 9:16 纯色幕布并无损裁回 `12:13`；支持官方代理或中转 |

> **默认模型可覆盖**：表内默认模型均为各后端当前旗舰，仅在不传 `--model` 时生效；用户要求换模型或省成本时直接加 `--model <模型ID>` 即可，不要改脚本。
> **统一中转环境变量**：所有后端均按 `--base-url` ＞ 厂商专属 `*_BASE_URL` ＞ 通用 `I2V_BASE_URL`（或 `TOMO_I2V_BASE_URL`）＞ 官方默认地址的顺序解析，末尾是否带 `/v1`、`/api/v1`、`/v2` 或 `/v1beta` 都会自动规整。

选定逻辑（不静默替用户决定付费后端）：
- 仅有 1 家已配置 Key → 告知默认模型后直接使用；
- 有多家已配置 Key → 列出可用后端与默认档位，由用户指定一家（默认模型如需切换则加 `--model`）；
- 一家都没有 → 列出 4 家的官方申请地址（由 `i2v.py check` 输出 `keyHint`）与环境变量设置命令，等待用户配置；若用户自带现成绿幕/透明视频，直接跳到步骤 6 转码压制即可。

### 2. 准备静态基准图（`canonical-base.png`，即 `idle` 基准帧）

需要一张主体完整、正微侧立姿、轮廓清晰的角色全身静态图（同时作为其他动作基准帧的图像编辑源），来源三选一：
1. **用户直接提供**（或 `make-character` 采集的 `references/` 立绘）；
2. **使用当前 Agent 内置图像生成/编辑工具**，基于角色参考图生成全身 Q 版/桌宠基准静图；
3. **使用内置 `vendor/image_gen.py`**（需 `OPENAI_API_KEY` / `OPENAI_BASE_URL`）：
   ```bash
   # 无参考图直接生成
   <py> <skill>/vendor/image_gen.py generate \
     --no-augment --background transparent --prompt-file <work>/base-prompt.md --out <work>/canonical-base.png

   # 基于参考图重绘统一桌宠造型
   <py> <skill>/vendor/image_gen.py edit \
     --no-augment --background transparent --prompt-file <work>/base-prompt.md \
     --image <ref.png> --out <work>/canonical-base.png
   ```
   国内或本地中转接口下载结果时需携带 `no_proxy='*' NO_PROXY='*'`。提示词只写外貌、服饰、构图与质感描述，避免出现具体作品、品牌、工作室或商标专有名词。

### 3. 设计动作并准备各状态基准帧

先和用户确认本次要做的每个状态的设计，再生成图片：
- **动作提示词**：每个状态一段动作描述（`idle` 也需设计），写入 `<work>/prompts.json`（键为状态名，值为动作描述）。
- **基准帧姿势词**：需要独立基准帧的状态各写一段姿势描述（姿势与道具由 AI 自由设计，不限制道具），写入 `<work>/base-prompts/<state>.md`。
- **`waiting` 设计要点**：角色原地保持全身入镜与固定景距，只做原地小动作（歪头、眨眼、轻微呼吸、重心小晃等）；基准帧与动作词都不写朝镜头前倾、凑近、脸部特写等会诱发镜头推近的表述，确保每帧完整全身与四周纯色幕布都在画面内。
- **`dragging` 设计要点**：基准帧与动作都要表现角色被无形力量拎在空中拖动——表情兴奋（睁大眼、闪亮、开心大笑，耳朵/附属物向前竖起），现有四肢像飞机翅膀一样张开，尾巴像旗帜向后飘，身体轻微摇摆弹动像坐过山车，动作无缝循环。正面提示词只写角色现有肢体，不写抓取的手、手指或额外肢体；负向词用 `extra hands, extra fingers, extra limbs, grabbing hand` 约束额外肢体。

基准帧归属：
- `idle`、`poke`、`waving`、`failed` 及其变体共用 `canonical-base.png`；
- 其余状态（`running`、`waiting`、`dragging`、`review`、`extra-*`）及其每个 `-N` 变体各自使用 `<work>/bases/<state>.png`。

用户确认设计后，以 `canonical-base.png` 为源用图像编辑工具逐张生成透明底基准帧 `bases/<state>.png`（保持同一角色、画风、大小与位置，只改姿势和道具），再运行：

```bash
<py> <skill>/scripts/i2v.py sheet --work <work>
```

输出 `<work>/bases/contact-sheet.png`（各状态基准帧 + 状态名 + 动作设计文字）。把单张基准图和总览图展示给用户，确认一致后再进入视频生成。

### 4. 试跑 1 条 `idle` 动作并验货

确认基准静图/基准帧满意后，先只跑 **`idle`** 一条动作验证画风、幅度与抠像边缘（单条试错成本最低）：

```bash
<py> <skill>/scripts/i2v.py generate \
  --base <work>/canonical-base.png \
  --work <work> \
  --provider <后端ID>
```

关键说明：
- **自动纯色幕布**：脚本会把每个状态自己的基准帧按 `12:13` 安全边距（默认 `--margin 0.08`）铺在纯绿幕（`#00FF00`）画布上再发送给图生视频接口，避免透明通道被转成黑底导致开头闪黑。
- **绿发 / 绿衣角色防误抠**：角色主色含亮绿时加 `--bg blue`，前传底色与 `ffmpeg` 抠像/去溢色会自动统一切到纯蓝幕（`#0000FF`）。
- **首尾帧锁定基准帧**：除 `failed` 仅传首帧外，所有动作首尾帧都等于自己的基准帧；`prompts.json` 缺某状态动作词或缺少 `bases/<state>.png` 时直接报错。
- **先预览再批量**：`i2v.py generate` 不带 `--all` 与 `--states` 时只负责生成并转码 `<work>/states/idle.webm` 与 `<work>/cover.webp`。可用 `--dry-run` 先查看发给模型的提示词、负向词、画幅与首尾帧设置。
- **正负向词隔离**：正向提示词只写肯定句（纯色背景、固定三脚架机位、主体居中完整）；负向词只通过 `--negative-prompt` 单独传入，仅发给支持负向字段的后端（Wan 2.6 / 2.7、可灵旧协议），绝不拼进正向提示词，超长时按逗号词条截断；正向提示词默认上限 1500 字符，超限会报错提示精简 `prompts.json` / `--style-notes`。不限制角色手持道具。

将生成的 `<work>/cover.webp` 与 `<work>/states/idle.webm` 展示或告知用户路径供确认。如需微调抠像边缘，可直接复用已有 `<work>/raw/idle.mp4` 重压，不必重调视频 API：

```bash
<py> <skill>/scripts/webm_pet.py convert \
  --input <work>/raw/idle.mp4 --out <work>/states/idle.webm \
  --bg green --similarity 0.16 --blend 0.05 --crop-12x13
```

### 5. 补齐剩余 6 + 1 核心动作（与可选额外动作）

用户确认 `idle` 合格后，加 `--all` 批量生成并转码剩余核心动作（已成功的动作自动跳过；`running` / `waiting` / `dragging` 需已按步骤 3 生成对应 `bases/<state>.png` 并写入 `prompts.json`）：

```bash
<py> <skill>/scripts/i2v.py generate \
  --base <work>/canonical-base.png \
  --work <work> \
  --provider <后端ID> \
  --all
```

经用户确认后重抽单条动作，或新增可选动作（`review` / `extra-*.webm`）：

```bash
# 经用户确认后重抽某一失败或不够满意的动作
<py> <skill>/scripts/i2v.py generate \
  --base <work>/canonical-base.png \
  --work <work> \
  --provider <后端ID> \
  --states poke --force

# 生成额外互动动作（如喝茶 extra-tea；先按步骤 3 设计并生成 bases/extra-tea.png）
<py> <skill>/scripts/i2v.py generate \
  --base <work>/canonical-base.png \
  --work <work> \
  --provider <后端ID> \
  --states extra-tea
```

若动作视频由其他外部工具生成，直接通过 `webm_pet.py` 生成封面并逐条转码进 `<work>/states/`：

```bash
<py> <skill>/scripts/webm_pet.py cover --input <base.png> --out <work>/cover.webp --width 384 --height 416 --margin 0.08
<py> <skill>/scripts/webm_pet.py convert --input <clip.mp4> --out <work>/states/<state>.webm --width 384 --height 416 --fps 24
```

### 6. 校验并落盘进角色目录

```bash
<py> <skill>/scripts/webm_pet.py package \
  --source-dir <work> \
  --out-dir characters/<角色名> \
  --name "<角色名>"
```

`package` 会自动校验 `6 + 1` 核心动作齐备性、EBML 头字段与 `1%` 宽高比一致性，写入 `characters/<角色名>/pet.json`（`"format": "tomo-webm"`）、`cover.webp` 与 `states/*.webm`（支持 `states/<state>-1.webm` 等最多 8 个变体以及 `extra-*.webm` 最多 16 个）。

## 扩展其他图生视频 API

先判断接入方式，**不要直接编辑已安装 skill 目录里的 `scripts/i2v_providers.py`**（该目录随 tomo 更新整目录覆盖，手改会在下次更新丢失）：

- **仅换模型或换中转域名，协议不变** → 不改代码：用 `--model <模型ID>`、`--base-url <地址>` 或 `I2V_BASE_URL` 即可。
- **新厂商或接口协议不同** → 在用户插件目录新增一个 `.py` 文件（默认 `~/.tomo/i2v-providers/`，可用环境变量 `TOMO_I2V_PROVIDERS_DIR` 指定；该目录在 skill 目录之外，更新不会覆盖，各 Agent 共用）。插件文件可 `from i2v_providers import I2VProvider, I2VRequest, register_provider, http_json, encode_image_base64`（脚本运行时会自动把 `scripts/` 加入 `sys.path`）。

插件骨架：

```python
from i2v_providers import I2VProvider, I2VRequest, register_provider, http_json

@register_provider
class MyVendorI2VProvider(I2VProvider):
    id = "myvendor"                # 与内置同名则覆盖内置后端
    label = "MyVendor"
    env_keys = ("MYVENDOR_API_KEY",)
    base_env = "MYVENDOR_BASE_URL"
    default_base = "https://api.myvendor.example"
    default_model = "current-flagship-model"   # 当前旗舰，可用 --model 覆盖
    default_duration = 5
    default_resolution = "720P"

    def submit(self, req: I2VRequest, base_url: str) -> str:
        ...  # 返回 task_id

    def poll_once(self, task_id: str, base_url: str):
        ...  # 返回 (state, video_ref, err)，state ∈ {"pending", "succeeded", "failed"}
```

- 若不同模型走不同协议，再覆盖 `poll_once_for(task_id, base_url, model)` / `supports_negative_prompt_for(model)`；如下载需二次鉴权再覆盖 `resolve_download(ref, base_url)`。
- 轮询超时、网络瞬时抖动重试、代理读取与原子下载均由基类统一处理。
- `i2v.py check` 会输出 `providersDir`、`pluginErrors`（插件加载失败原因）与每个后端的 `pluginFile`，接入后先运行 check 确认插件已加载。
