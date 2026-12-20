# WebM 宠物包格式（`tomo-webm`）

> 地位：tomo 新一代桌宠视觉资产标准格式。用于取代或补充 PetDex 精灵图集（低帧率、固定 9 行动作限制），支持 24 FPS 透明通道视频、多变体动作及额外互动动作池（`extras`）。
> 关联契约：[角色库包格式](角色库包格式.md)、[PetDex宠物包格式](PetDex宠物包格式.md)、[事件状态映射契约](事件状态映射契约.md)。

---

## 1. 目录结构与格式判别

### 1.1 身体段文件布局

```text
my-webm-pet/
├── pet.json                     # 元数据（声明 "format": "tomo-webm"）
├── cover.webp                   # 静态锚点图（亦接受 cover.png）
└── states/                      # 透明通道 VP9 WebM（yuva420p）
    ├── idle.webm                # 也可为 idle-1.webm / idle-2.webm 等任意安全相对路径
    ├── running.webm
    ├── poke.webm
    ├── success.webm
    ├── waving.webm
    ├── waiting.webm
    ├── failed.webm
    ├── dragging.webm
    ├── review.webm              # 可选
    └── extra-*.webm             # 可选额外互动动作
```

### 1.2 与 PetDex 的物理判别

- `pet.json` 顶层存在 `"format": "tomo-webm"` → 按 WebM 身体解析；
- 无该字段 → 按既有 PetDex（`spritesheet.(webp|png)`）解析；
- 禁止同一角色目录下同时残留两种身体的资产文件（更换身体写入前必须清理旧格式残留文件）。

---

## 2. `pet.json` Schema 与字段约束

```json
{
  "format": "tomo-webm",
  "version": 1,
  "name": "提弗洛斯",
  "cover": "cover.webp",
  "states": {
    "idle": ["states/idle-1.webm", "states/idle-2.webm"],
    "running": "states/running.webm",
    "poke": "states/poke.webm",
    "success": "states/success.webm",
    "waving": "states/waving.webm",
    "waiting": "states/waiting.webm",
    "failed": "states/failed.webm",
    "dragging": "states/dragging.webm",
    "review": "states/review.webm"
  },
  "extras": [
    "states/extra-stretch.webm",
    "states/extra-tea.webm"
  ]
}
```

### 字段约束

- `format`：固定 `"tomo-webm"`；
- `version`：固定 `1`；
- `name`：可选非空字符串（纯 WebM 包导入缺 `manifest.json` 时取它作角色名，延续 `pickPetName` 兜底规则）；
- `cover`：相对安全路径（仅允许 `.webp` / `.png`，不可含 `..` 或绝对路径，文件必须存在）；
- `states`：对象，键必须属于 `{ "idle", "running", "poke", "success", "waving", "waiting", "failed", "dragging", "review" }`；
  - 每个值为非空相对 `.webm` 路径或非空字符串数组（变体列表，去重、每态上限 **8** 个变体）；
  - **完整性门槛**：
    - 完整 `v5` 角色包导出 / 市场上传：**`7 + 1` 必选**（`idle` / `running` / `poke` / `success` / `waving` / `waiting` / `failed` + `dragging`），`review` 可选；
    - 纯 `tomo-webm` 身体包本地导入：至少要求 `cover` + `states.idle` 存在。
- `extras`：可选相对 `.webm` 路径数组（去重、上限 **16** 个），自动并入点击宠物与每 45–90s 空闲小动作轮换池，详情页可逐个试看。不改桌宠悬浮工具栏，不绑定独立语音或气泡台词。

---

## 3. WebM 容器校验与画幅规范

客户端主进程（纯 JS）与市场服务端（纯 Java）均使用轻量 EBML 头解析器校验 `.webm` 文件（不依赖 `ffmpeg`）：

| 校验项 | 规则 | 目的 |
|---|---|---|
| 容器魔数与文档类型 | EBML `0x1A45DFA3`，`DocType === "webm"` | 拒绝 MP4 改后缀等假文件 |
| 视频编码 | TrackEntry `CodecID === "V_VP9"` | 确保 Electron / 浏览器普遍可解 |
| 透明通道标志 | Video `AlphaMode === 1` | 拒绝未抠绿幕的不透明视频 |
| 视频时长 | `Info.Duration * TimecodeScale` 解析有效且 `300ms <= durationMs <= 15_000ms` | 为主进程闹钟提供真实时长，防死循环或超长视频 |
| 分辨率与比例 | `128 <= width, height <= 1920`；`cover` 宽高比须为 `1:1`（误差 `<= 1%`）；每条 `.webm` 宽高比须属于 `{1:1, 3:4, 4:3}` 三档之一（误差 `<= 1%`），不再要求同包视频间同比例 | 防止画幅跳变、OOM 与解码卡顿，同时支持适度竖幅（跳跃）与横幅（大动作） |
| 体积上限 | 单个 `.webm` ≤ `10MB`，`cover` ≤ `5MB`，整包 ≤ `200MB` | 控制内存与 CDN 成本 |

> 若 `Info` 位于文件末尾，EBML 解析器通过 `SeekHead` 跳读或扫描定位 `Info`。

### 渲染画幅与制作建议

- 客户端渲染器以 `WEBM_BODY_BASE_SIZE`（`208×208` CSS px，与 PetDex 高度 `208px` 齐平）为 `1:1` 站姿基准框，按**短边对齐基准框 + 脚底居中**等比绘制视频帧：`3:4` 向上溢出，`4:3` 向左右对称溢出，切换动作时人物大小恒定；保留 `outlineInset()` 内缩，复用 `outline.ts` 描边逻辑与 `alphaAt` 命中检测；
- 推荐制作尺寸：默认 `432` 档（`1:1` = `432×432`、`3:4` = `432×576`、`4:3` = `576×432`，全为 16 的倍数且比例零误差），可选 `360` 档或 `540` 档；`cover` 固定 `1:1`；
- **推荐动作时长（仅作制作参考，非强校验；容器硬门槛仍为 `300ms–15_000ms`）**：
  - 常驻循环态：`idle` **4.5–6s**（适合配 2–3 个变体）、`running` **3–4s**（保持节拍稳定）、`waiting` **4–5s**、`dragging` **2.5–4s**（前 1s 内尽快进入悬空态）、`review` **4–5s**；
  - 瞬时反应态：`poke`、`success` **1.5–2.5s**、`waving` **2–3s**、`failed` **2–3s**（简短干脆，其中 `failed` 优先级最高，过长会延后用户点击响应）；
  - 额外互动 `extra-*`：**3–6s**（仅在闲置或点击池中触发且可被立即打断，适合做小演出）。

---

## 4. 状态分类与缺失回退规则

### 4.1 状态分类
> `success` 与 `poke` 共同承接事件映射契约与 PetDex 的 `jumping` 瞬时态：事件源（回合完成、任务完成）播 `success`；点击与空闲小动作轮换池为 `[waving, poke, success]`（外加 `extras`），二者在事件回退上不互相替代。


- **基础态（循环）**：`idle` / `running` / `waiting` / `review`（可选）
- **瞬时态（单次播完停末帧等主进程闹钟归位）**：`waving` / `success` / `poke` / `failed` + 身体自带的 `extras[i]`（点击优先级 `1.5` / 空闲优先级 `0.5`）
- **拖拽态（循环）**：`dragging`（WebM 专用，取代 PetDex 的 `running-left` / `running-right`）

### 4.2 缺失状态回退链

针对本地导入的残缺 WebM 包与可选的 `review`，回退仅作用于**播放解析层**（`PetStateMachine` 语义层仍正常维护 `base` 与 `compactReturnBase` 存档）：

| 目标状态 | 回退链 |
|---|---|
| `review` | `review` → `running` → `idle` |
| `running` | `running` → `idle` |
| `waiting` | `waiting` → `idle` |
| `dragging` | `dragging` → `running` → `idle` |
| `success` | `success` → `null`（缺失时不借用其他动作代替成功） |
| `poke` | `poke` → `waving` → `null`（无瞬时动作，不阻塞基础态切换） |
| `waving` | `waving` → `poke` → `null` |
| `failed` | `failed` → `null`（不借用正向动作代替失败，依然播红框气泡 + 语音） |
