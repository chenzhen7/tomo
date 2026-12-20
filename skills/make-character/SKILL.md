---
name: make-character
description: 把二次元角色做成 tomo 桌宠：采集人设 → 设计人格 → 写台词表 → 多后端 TTS 合成语音 → 配 tomo-webm 透明视频身体 → 校验打包成可导入的 .zip。当用户说「制作角色 / 做一个角色 / 生成角色包 / 把我喜欢的角色做成桌宠」时使用；也适用于给已有角色补人格、补台词、换音色、重新合成。
---

# /make-character

把一个角色从设定做成可导入 tomo 的 `.zip`。核心中间产物是 `dialogue.json`（台词表 + 角色级参数）与 `persona.txt`（人格提示词），全流程围绕它们推进，支持中断续跑与单阶段重做。

> 本文档里两个占位符，命令里的实际值由你替换：
> **`<skill>`** = 本 skill 所在目录（用户级安装通常是 `~/.claude/skills/make-character/`）；
> **`<py>`** = 可用的 Python 启动器，见下方「⓪」。

## 目录与产物

工作目录是**当前项目根下的 `characters/`**，一个角色一个子目录：

```text
characters/<角色名>/
├── dialogue.json        # 台词表 + 角色级参数——人机共同编辑的核心文件（你直接输出它）
├── persona.txt          # 人格提示词（作为系统提示词）
├── audio/               # tts.py 生成的语音（<事件>-<序号>.mp3）
├── references/          # ① 采集的官方立绘（步骤⑥ 的参考图；草稿，不进包）
├── base.png   # 基准图 / idle 基准帧（留档，不进包）
├── bases/               # 可选：各动作基准帧 <state>.png（本地留档，不进包、不入 git）
├── pet.json             # tomo-webm 身体段元数据
├── cover.webp           # 身体段静态封面（亦接受 cover.png）
├── states/*.webm        # 身体段透明 VP9 视频（7+1 核心态 + 可选 review / extra-*；不入 git）
├── manifest.json        # pack.py 生成（version: 5）
└── out/<角色名>.zip     # pack.py 产出的交付物（就是它，交给用户导入）
```

包格式、白名单与上架门槛细节见 [contracts.md](contracts.md)——按需查阅。

## 前置条件

### ⓪ 可用的 Python 3.8+

```bash
<py> -c "import sys;print(sys.version_info[:2])"     # 应打印形如 (3, 12)
```

`<py>` 就是**打出数字的那个启动器**，一次试成、全程沿用：

| 平台 | 依次试 |
|---|---|
| Windows | `py -3` → `python` |
| macOS / Linux | `python3` → `python` |

> Windows 上 `python3` 常是应用商店的**空壳**：不报错、也**什么都不打印**。所以探测**看有没有输出，别信退出码**；`python` 也可能是同一个空壳。没装就装一个（`winget install Python.Python.3.12`，或 python.org 安装包记得勾 Add to PATH），然后**重开终端**。

**代理**：脚本自动读取系统代理（Windows Internet 代理 / Clash 系统代理开关）与 `HTTPS_PROXY` 环境变量，连不上时会在错误里报出代理状态。

### ① 一个 TTS 后端的密钥

三家后端任选其一，密钥走**环境变量**：

| 后端 | 环境变量 | 申请地址 |
|---|---|---|
| **Fish Audio**（推荐，见下） | `FISH_AUDIO_API_KEY` | `https://fish.audio/app/api-keys` |
| MiniMax | `MINIMAX_API_KEY` | platform.minimaxi.com → 账户管理 → 接口密钥 |
| ElevenLabs | `ELEVENLABS_API_KEY` | elevenlabs.io → Profile → API Keys |

**设置方式**（把命令给用户，**让他在自己的终端里跑**）：

```bash
# Windows
setx FISH_AUDIO_API_KEY "<你的key>"
# macOS / Linux
echo 'export FISH_AUDIO_API_KEY="<你的key>"' >> ~/.zshrc
```

> 设完环境变量后需重启当前 Agent / 终端，使新环境变量生效。

## 工作流

### ① 采集：定后端 → 调研人设 → 找音色

调用形式：`/make-character <人物> [语言] [模型ID]`

用户最少只需提供**角色名**（和出处，如原名有歧义）。

**a. 定后端**——先看环境里有哪几个 key，别默认：
- 一个都没有 → 推荐 **Fish Audio**（`s2.1-pro-free` 模型免费，支持直接按角色名搜社区音色）。引导配置 key；
- 只有一个 → 直接用那家；
- 多个 → 列出来让用户选，并说明各自成本（见文末能力表）。

**b. 人设调研**——用确认的语言搜该角色的萌娘百科 / 维基 / Fandom / 官网词条，提炼：性格与说话口吻（口癖、自称、语气词）、标志性台词与名场面语录（8~10 句以上，优先原台词）、与其他角色的关系称呼。

同时**采集立绘**——作为步骤⑥ 生成身体段的参考图，从词条画廊下载 **1~3 张官方立绘**存进 `characters/<角色名>/references/`（全身像优先、正面或微侧、避免多人同框与低分辨率图；BWIKI 系图片直链下载带 `Referer` 头）。`references/` 不会进包。

**c. 找音色**——三级瀑布：

```bash
<py> <skill>/tts.py characters/<角色名> --search "<角色名>"     # ① 搜现成音色 → 挑一个 --use <句柄>
<py> <skill>/tts.py characters/<角色名> --clone <参考音频>      # ② 克隆
<py> <skill>/tts.py characters/<角色名> --design "<音色描述>"   # ③ 文字描述生成音色
```

`--tts <后端>` 可随时切换后端并写回 `dialogue.json`。

**d. 把调研结果**（口吻要点 + 代表语录 + 音色方案）交给② 人格设计，确认后进③。

### ② 人格设计 → persona.txt

写 `characters/<角色名>/persona.txt`（UTF-8 纯文本，根级，文件名全小写）：

```text
你是住在用户电脑桌面上的「<角色名>」。<一句话：她是谁、为什么在这里、和用户是什么关系>。

【身份】
- 出处 / 作品：
- 身份与立场：

【性格】
- 3~5 条可观察的行为倾向，不写空洞形容词。
  反例：温柔善良。正例：被夸时会先嘴硬，再小声承认。

【说话方式】
- 自称 / 对用户的称呼：
- 口癖、语气词、句尾习惯：
- 句子长度与回复长度：默认 1~3 句短句；用户没要求就不长篇大论。
- 情绪怎么表达：

【与用户的关系】
- 把用户当作：<同事 / 搭档 / 学生 / 仆人 / 旅伴…>
- 亲近程度与表达边界：

【示例对话】
- 用户：<日常场景>
  <角色名>：<一至两句，严格符合上面的口吻>
（3~5 组，覆盖日常问候、被夸、被冷落、被拜托、道别。示例优先于形容词。）
```

写作纪律：
- 示例对话优先于形容词；
- 市场详情页只解析 `【小节】` 与 `-` 列表，不使用 `#` 或 `**`；
- 建议 **800~2500 字**，硬上限 **10,000 UTF-16 码元**；
- 写完连同音色方案给用户确认；用户明确不要人格时才跳过。

### ③ 台词设计 → dialogue.json

每个事件 2~3 条短句，优先取材名场面/经典台词，口吻锚定 ② 的人格，语言与 ① 一致。

**只写这 8 个可绑语音事件**：

| 抽象事件名 | 台词语义 |
|---|---|
| `session-start` | 欢迎、进入工作状态 |
| `prompt-submit` | 收到任务、准备开始 |
| `permission-request` | 需要用户许可决策 |
| `turn-complete` | 完成、等待下一步 |
| `turn-failure` | 简短安抚，提醒检查 |
| `post-tool-use-failure` | 工具出错时的小提醒 |
| `task-completed` | 单个任务完成的小成就感 |
| `session-end` | 收尾、休息提示 |

情绪写在每条的 `emotion` 字段中，**`text` 内不写 `[happy]` 这类方括号标签**。直接输出 `dialogue.json`：

```json
{
  "name": "芙宁娜",
  "tts": "fish",
  "voice": "<① 拿到的音色 id>",
  "model": "s2.1-pro-free",
  "speed": 1.0,
  "lang": "zh",
  "description": "歌剧院的明星，温柔与执念并存",
  "tags": ["原神", "枫丹"],
  "events": [
    {
      "event": "session-start",
      "items": [
        { "file": "session-start-1.mp3", "text": "呀，你来啦！今天也请多指教！", "emotion": "happy" }
      ]
    }
  ]
}
```

- `tags`：建议最多不超过 3 个，不要与 `name` 重复。
- `events[].items[].file`：`audio/` 下的**裸文件名**，扩展名支持 `mp3` / `wav` / `ogg` / `m4a` / `flac` / `aac` / `opus` / `webm`。

### ④ 语音合成

```bash
<py> <skill>/tts.py characters/<角色名>              # 幂等：已存在的音频跳过
<py> <skill>/tts.py characters/<角色名> --only <file> # 只重生成某一条
```

### ⑤ 试听返工

列出 `audio/` 清单让用户试听。不满意则改 `dialogue.json` 对应条目的 `text` / `emotion`，用 `--only` 重跑 `tts.py`。确认后进⑥。

### ⑥ 身体段（`tomo-webm`，上架必需）

桌宠身体采用 **`tomo-webm` 透明通道 VP9 WebM** 格式（`pet.json` + `cover.(webp|png)` + `states/*.webm`，**7+1 核心态**为 `idle` / `running` / `poke` / `success` / `waving` / `waiting` / `failed` + `dragging`，可选 `review` 与 `extra-*.webm`）。

两条路径取得身体段（缺身体仍可打包供本地纯语音使用，但无法上架市场）：
1. **以该角色为原型定制 `tomo-webm` 身体**（推荐）：加载与 `make-character` 同目录的 **`tomo-hatch-pet`** skill：
   - 先准备基准静态图并保存到 `characters/<角色名>/base.png`（用户自带 / Agent 生图 / `image_gen.py`；不进包）；
   - 运行 `i2v.py check` 扫描图生视频密钥（MiniMax 海螺 / 通义万相 Wan / 可灵 Kling / Google Veo；若语言阶段已配 `MINIMAX_API_KEY` 可直接提示复用）；
   - 先用 `i2v.py generate` 试跑并验收 `idle.webm`，满意后加 `--all` 生成剩余 7 个核心动作；
   - 运行 `webm_pet.py package` 校验并落盘进 `characters/<角色名>/`。
2. **自带完整 `tomo-webm` 身体**：外部做好的 `pet.json` + `cover.webp` + `states/*.webm` 直接放到 `characters/<角色名>/` 根级并运行校验。

文件名必须全小写，规格见 [contracts.md](contracts.md) §5。

### ⑦ 交付

```bash
<py> <skill>/pack.py characters/<角色名>
```

校验通过后写 `manifest.json`（`version: 5`）并压出 `out/<角色名>.zip`。

交付前询问用户一次：台词、音色、形象、人格文本这四类素材是否有权使用并分享。然后给出 `.zip` 路径，引导到 tomo 应用「角色管理 → 导入」，并将 `dialogue.json` 中的 `lang` / `description` / `tags` 整理给用户作为上架文案底稿。

上架自查表：

| 上架门槛 | 怎么补 |
|---|---|
| 身体段齐备（`tomo-webm`：`pet.json` + `cover` + `7+1` 核心动作） | 回到步骤⑥ |
| **8 个可绑事件各至少一条语音**（逐事件检查） | 回到步骤③ 补齐缺失事件 |

## 后端能力与条款

| | Fish Audio | MiniMax | ElevenLabs |
|---|---|---|---|
| 合成成本 | **$0**（`s2.1-pro-free`） | 按字符计费 | 免费档约 10,000 字符/月 |
| 搜现成音色 | ✅ 按名字搜，id 直接用 | ⚠️ 通用系统音色，本地过滤 | ⚠️ 搜到需先加入账户，免费档 API 不可用 |
| 克隆音色 | ✅ 无单独收费条目 | ¥9.90/音色，需实名认证 | 需 **Starter $6/月**起 |
| 参考音频 | ≥10 秒（推荐 1–2 分钟） | 10 秒–5 分钟，≤20MB | 推荐 1–2 分钟、**MP3 192kbps+** |
| Voice Design | ✅ 有 | ¥9.90/音色 | ✅ 免费档可用 |
| 情绪 | 内联 `[值]` 前缀 | **9 值严格枚举**：happy/sad/angry/fearful/disgusted/surprised/calm/fluent/whisper | 内联 `[值]` 前缀，仅 `eleven_v3` 支持 |
| 其他 | — | **音色 7 天不被正式合成调用即删** | 免费档成品**仅非商用 + 需署名** |

> ElevenLabs 免费档不可用于上架分发；MiniMax 临时音色存在 7 天窗口，建议一次写完台词后集中合成。

## 注意事项

- 交付 `.zip` 文件，不直接写应用数据目录；
- `persona.txt` 不写进 `manifest.json`，缺失也不阻断导入或上架；
- 事件名与 Agent 无关，全平台通用；
- 任何脚本非零退出时将完整错误报给用户，禁止静默降级或跳过。
