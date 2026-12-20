# 契约快照

本文件是 tomo 角色包格式（`v5` / `tomo-webm`）的**快照**，让本 skill 在没有 tomo 仓库的机器上也能自洽。真正的权威实现位于 tomo 应用与市场服务端。

> **白名单的唯一事实源是 `SKILL.md` 步骤③ 的事件表**（连同音频扩展名）。本文件只讲包结构与校验规则。

---

## 1. 白名单

| 是什么 | 权威值在哪 | 说明 |
|---|---|---|
| 可绑语音的抽象事件（8 个） | `SKILL.md` 步骤③ 的事件表 | 写错事件名会在 tomo 导入与上传时被拒绝 |
| 音频扩展名（8 个） | `SKILL.md` 步骤③ 的字段说明 | 音频原样入包，不转码不裁剪 |
| 身体段格式 | 见下方 §5 | `tomo-webm`：`pet.json` + `cover.(webp\|png)` + `states/*.webm` |

另外 8 个只驱动桌宠状态、不可绑语音的抽象事件为：`post-tool-use`、`file-edited`、`task-created`、`subagent-start`、`subagent-stop`、`pre-compact`、`post-compact`、`session-error`。带有这些事件语音的包会被导入与上传拒绝。

## 2. 包结构（`v5`）

```text
<角色名>.zip                     # 标准 ZIP，未压缩（level: 0）
├── pet.json                     # 身体段：声明 "format": "tomo-webm"
├── cover.webp                   # 身体段：静态锚点图（亦接受 cover.png）
├── states/                      # 身体段：透明通道 VP9 WebM（yuva420p）
│   ├── idle.webm
│   ├── running.webm
│   ├── poke.webm
│   ├── success.webm
│   ├── waving.webm
│   ├── waiting.webm
│   ├── failed.webm
│   ├── dragging.webm
│   ├── review.webm              # 可选
│   └── extra-*.webm             # 可选额外互动动作
├── persona.txt                  # 人格提示词（可选；有就入包）
├── manifest.json                # 必需：由 pack.py 生成（version: 5）
└── audio/<音频条目>              # 必需：至少 1 条
```

- 整个包由 `pack.py` 一步产出（`dialogue.json` 与 `out/` 不会进包）
- `pet.json`、`manifest.json`、`cover.*`、`persona.txt` 必须位于 ZIP **根级**，不能套一层目录
- `audio/` 下的条目引用必须是**裸文件名**（拒绝路径与穿越）
- 单个包 ≤ 200MB（服务端上传上限；本地导入不限，`pack.py` 超限时打印提醒）

## 3. `manifest.json`

`pack.py` 自动生成该文件，形状如下：

```json
{
  "format": "tomochar",
  "version": 5,
  "name": "<角色名>",
  "exportedAt": "<ISO 时间>",
  "events": [{ "event": "<抽象事件名>", "audios": [{ "file": "<audio/ 下的文件名>", "label": "<原台词>" }] }]
}
```

- `format` 恒为 `"tomochar"`，`version` 恒为 `5`
- 不携带 `mainAgent` 字段：事件名天然跨 Agent 通用
- `persona.txt` 不写进 manifest，在包根级按可选文本读取

### `persona.txt`（可选）

- 编码必须为合法 UTF-8；trim 后为空视作未提供
- 上限 **10,000 字符**（UTF-16 编码单元，与 Java `String.length()` 同口径）；超限拒绝
- 市场详情页按 `【小节】` 与 `-` 列表解析展示

## 4. 完整性与容忍度

| 方向 | 要求 |
|---|---|
| **本地导入** | 允许只有语音、或仅有身体；两者都缺则拒绝。语音缺部分事件也可本地导入使用 |
| **分享 / 上架市场** | 必须两件齐备：**完整 `tomo-webm` 身体**（`pet.json` + `cover.(webp\|png)` + `7+1` 核心动作 `.webm`）+ **8 个可绑事件各至少一条音频**；`persona.txt` 可选 |

## 5. `tomo-webm` 身体段规格

- `pet.json` 必须声明 `"format": "tomo-webm"`、`"version": 1`、`"cover": "cover.(webp|png)"`、`"states": {...}`，可选 `"name"` 与 `"extras": [...]`
- **7 + 1 必选核心动作**：`idle`、`running`、`poke`、`success`、`waving`、`waiting`、`failed`、`dragging`（`review` 可选；每态支持单路径或 ≤ 8 个变体数组；`extras` 最多 16 个）
- **WebM 容器校验**：
  - `DocType === "webm"`
  - `CodecID === "V_VP9"`
  - `AlphaMode === 1`（`yuva420p` 透明通道）
  - 分辨率 `128–1920`、时长 `300ms–15,000ms`
  - 单 `.webm` ≤ `10MB`，`cover` ≤ `5MB`
  - `cover.(webp|png)` 宽高比必须为 **`1:1`**（误差 `<= 1%`）
  - 每条 `.webm` 宽高比必须属于 **`1:1` / `9:16` / `16:9`** 三档之一（误差 `<= 1%`），不要求同包视频间同比例
  - 推荐导出 `432` 档：`1:1 = 432×432`、`9:16 = 432×768`、`16:9 = 768×432`（可选 `360` / `540` 档）
- **推荐制作时长（仅作参考，不作强校验）**：基础循环态 `3–6s`（`idle` 4.5–6s / `running` 3–4s / `waiting` 4–5s / `dragging` 2.5–4s / `review` 4–5s），瞬时反应态 `1.5–3s`（`poke`、`success` 1.5–2.5s / `waving` 与 `failed` 2–3s），`extra-*` 动作 `3–6s`。
