# 资产规格、时长与脚本细节

## 动作资产规格

- 封面 `cover.(webp|png)` 必须为 **`1:1`**（误差 `<= 1%`），默认 `432×432`（脚底贴底 `0%`，左右与顶部 `--margin 0.08`）。
- 视频输出默认 **`432` 档**（24 FPS，全 16 的倍数、零误差）：
  - `1:1`：`432×432`（默认）
  - `9:16`：`432×768`（竖长高跳、悬空）
  - `16:9`：`768×432`（横宽大动作）
  - 可通过 `--size 360` / `--size 540` 切换档位（`9:16`/`16:9` 要求短边为 9 的倍数且为偶数）。
- 容器要求：`DocType=webm`、`CodecID=V_VP9`、`AlphaMode=1`（`yuva420p` 透明通道）、时长 `300ms–15000ms`、单文件 `<= 10MB`、`cover <= 5MB`；每条 `.webm` 必须命中 `{1:1, 9:16, 16:9}` 之一（误差 `<= 1%`），不要求同包视频间同比例。
- 角色目录下 `pet.json`、封面与 `states/*.webm` 文件名一律全小写。
- **推荐动作时长（仅作节奏参考，不作硬性约束）**：
  - **基础循环态**：`idle` **4.5–6s**（最耐看，适合配 2–3 个变体）、`running` **3–4s**（节拍稳不易飘移）、`waiting` **4–5s**、`dragging` **2.5–4s**（基准帧即悬空姿势，全程悬空摇摆弹动且无缝循环）、`review` **4–5s**；
  - **瞬时反应态**：`poke`、`success` **1.5–2.5s**、`waving` **2–3s**、`failed` **2–3s**（简短干脆，其中 `failed` 播放期间会屏蔽点击交互，不宜过长）；
  - **额外互动 `extra-*`**：**3–6s**（低频触发且可被打断，可按表现需要适当放宽）；若所选模型最短档位为 `4s`（如 MiniMax / Veo），瞬时态直接按 `4s` 自然生成即可。

## 生成与转码细节

- **自动纯色幕布**：脚本先把每个状态自己的基准帧按左右/顶安全边距（默认 `--margin 0.08`，脚底贴底 `0%`）铺在 `720×720` 纯绿幕（`#00FF00`）内画布上；目标/后端画幅为 `9:16` 时贴在 `720×1280` 底部 `(0, 560)`，`16:9` 时贴在 `1280×720` 水平居中 `(280, 0)`，避免透明通道被转成黑底导致开头闪黑或诱导角色往头顶空幕飘。绿发 / 绿衣角色加 `--bg blue` 统一切到纯蓝幕（`#0000FF`）。
- **多画幅与越界拦截**：`prompts.json` 支持字符串简写（默认 `1:1`）或 `{"prompt": "...", "aspect": "9:16"}` 对象写法；命令行 `--aspect` 可临时覆盖。仅支持 `9:16`/`16:9` 的后端（如 Veo）生成 `1:1` 目标动作时，输入画布按 `9:16` 贴底准备，转码时先检测裁切框外是否存在有效前景（`alpha > 128`，且像素数 `>= 帧面积 0.05%` 或 `>= 20 px`）：
  - **一旦越界**：直接报错中止转码（不生成损坏 WebM、不静默改画幅），并打印复用已有 `raw/*.mp4` 改用 `--aspect 9:16`（或 `16:9`）重转的完整命令（零重抽成本）；
  - **未越界**：`9:16 → 1:1` 使用底对齐裁切 `crop=iw:iw:0:ih-iw`，`16:9 → 1:1` 使用水平居中裁切 `crop=ih:ih:(iw-ih)/2:0`；
  - 若最终输出画幅上/左/右 `2px` 内存在贴边有效前景，输出 JSON 增加 `"edgeClipped"` 并在 stderr 打印告警。
- **首尾帧锁定基准帧**：除 `failed` 仅传首帧外，所有动作首尾帧都等于自己的基准帧；`prompts.json` 缺某状态动作词或缺少 `bases/<state>.png` 时直接报错。
- **先预览再批量**：`i2v.py generate` 不带 `--all` 与 `--states` 时只生成并转码 `<work>/states/idle.webm` 与 `<work>/cover.webp`。可用 `--dry-run` 先查看发给模型的提示词、负向词、画幅与首尾帧设置。
- **正负向词隔离**：正向提示词只写肯定句（纯色背景、固定三脚架机位、主体居中完整）；负向词只通过 `--negative-prompt` 单独传入，仅发给支持负向字段的后端（Wan 2.6 / 2.7、可灵旧协议），绝不拼进正向提示词，超长时按逗号词条截断；正向提示词默认上限 1500 字符，超限会报错提示精简 `prompts.json` / `--style-notes`。默认负向词含 `close-up, zoom in, extra hands, extra fingers, extra limbs, grabbing hand` 等，不限制角色手持道具。
- **微调抠像边缘**：直接复用已有 `<work>/raw/idle.mp4` 重压，不必重调视频 API：

```bash
<py> <skill>/scripts/webm_pet.py convert \
  --input <work>/raw/idle.mp4 --out <work>/states/idle.webm \
  --bg green --similarity 0.16 --blend 0.05 --aspect 1:1 --size 432
```

- **外部工具生成的视频**：用 `webm_pet.py` 生成封面并逐条转码进 `<work>/states/`：

```bash
<py> <skill>/scripts/webm_pet.py cover --input <base.png> --out <work>/cover.webp --size 432 --margin 0.08
<py> <skill>/scripts/webm_pet.py convert --input <clip.mp4> --out <work>/states/<state>.webm --aspect 1:1 --size 432 --fps 24
```

- **打包校验**：`webm_pet.py package` 校验 `7 + 1` 核心动作齐备性、EBML 头字段、`cover` 为 `1:1` 且每条 `.webm` 为 `{1:1, 9:16, 16:9}` 之一（误差 `<= 1%`），写入 `pet.json`（`"format": "tomo-webm"`）、`cover.webp` 与 `states/*.webm`（支持 `states/<state>-1.webm` 等最多 8 个变体以及 `extra-*.webm` 最多 16 个）。
