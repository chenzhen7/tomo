# 提示词模板

先按 `references/style-presets.md` 让用户选定风格预设，按下文生成基准图，再设计动作提示词生成视频。以模板为底稿，按角色外观、性格与画风改写 `<...>` 占位符与细节（不照抄）。

## 一、基准图提示词

### 1. 通用基准图 `base.png`（写入 `<work>/base-prompt.md`）

生成或编辑基准图时使用同一份提示词（有参考图时附上参考图）：

```text
Create one clean full-body reference sprite for this tomo desktop pet.

Pet identity: <角色外貌、发型、服饰、配色与标志性配饰>
Body proportions — ABSOLUTE LOCK: one head is measured from the top of the skull (excluding horns) to the chin; total height from the boot soles to the top of the skull is 4 to 4.5 head heights, so one head is about 22 percent of total height, tolerance plus or minus 1.5 percent.
- It is also NOT 5 heads tall, NOT 6 heads tall, and NOT an adult fashion illustration: no long slender legs, no elongated torso, no tall narrow silhouette, no mature model proportions.

Style: Pet-safe sprite: compact full-body mascot, readable at small desktop-pet size, clear silhouette, simple face, stable palette/materials, and crisp edges for clean alpha or chroma-key extraction. Style `<预设名>`: <对应风格契约> <可选用户风格补充>
<可选：Brand inspiration: 经授权的品牌配色或主题线索；不写品牌名、作品名或可读文字>

Place a single centered pose on a fully transparent background (true PNG alpha, never a painted checkerboard). If the renderer cannot output transparency, fall back to a perfectly flat pure <chroma_name> <chroma_key> chroma-key background. Keep the full pet visible, compact, readable at small desktop-pet size, and easy to animate. Preserve approved reference identity cues. No scenery, text, borders, shadows, glows, detached effects, or extra props. When a chroma background is used, keep <chroma_key> and close colors out of the pet, props, highlights, and effects.
```

### 2. 状态基准帧 `bases/<state>.png`（写入 `<work>/base-prompts/<state>.md`）

统一骨架：

```text
Edit the exact character from the input image into a new full-body desktop-pet pose while preserving the same character, face, hairstyle, outfit, colors, proportions, art style, scale, canvas framing, and centered position.

New pose: <按下方对应状态的姿势模板改写>.
Character appearance: <与 base 一致的外貌摘要>.
Composition: single centered full-body character, all limbs, hair tips, accessories, and feet fully visible with generous empty margins, same scale and placement as the input image, crisp clean lineart with clean cel shading and sharp edges.
Background: true transparent RGBA PNG background with zero scenery, zero floor, zero ground shadow, zero gradients, zero borders, zero text, zero particles, and zero additional objects.
```

`New pose` 按状态取用并改写：

- `running`：standing facing forward with a focused, attentive expression, holding and operating a small `<工作道具>` in front of the body, hands posed for `<打字/点击/使用工具>`, shoulders slightly engaged, body and feet grounded in place.
- `waiting`：standing upright in place with an expectant, hopeful expression, bright eyes looking forward, hands in a small expectant pose in front of the body, feet planted, full body at the same scale and framing as the input image.
- `dragging`：lifted and carried through the air by an invisible force, suspended in mid-air with both feet clearly off the ground, excited expression with wide sparkling eyes and a big happy laugh, `<耳朵/附属物>` perked forward, existing limbs spread wide like airplane wings, `<尾巴>` streaming backward like a flag; only the character's existing limbs, no other characters or hands.
- `review`：standing in place with head tilted to one side, thoughtful narrowed eyes, one hand raised to the chin, a small approving smile.
- `extra-*`：<与所选额外互动对应的姿势描述与道具，保持全身入镜、同一比例与位置>.

每个 `-N` 变体各自生成独立基准帧，姿势与动作可与原状态区分。

### 3. 基准帧归属与收尾

- `idle`、`poke`、`success`、`waving`、`failed` 及其变体共用 `base.png`；
- 其余状态（`running`、`waiting`、`dragging`、`review`、`extra-*`）及其每个 `-N` 变体各自使用 `<work>/bases/<state>.png`。

以 `base.png` 为源用图像编辑工具逐张生成透明底基准帧 `bases/<state>.png`（保持同一角色、画风、大小与位置，只改姿势和道具），再运行 `<py> <skill>/scripts/i2v.py sheet --work <work>` 输出 `<work>/bases/contact-sheet.png`（各状态基准帧 + 状态名 + 动作设计文字），主动调用系统默认程序打开总览图和单张基准图交给用户确认。

## 二、动作提示词

基准帧确认后，把每个状态的动作描述与画幅写入 `<work>/prompts.json`。支持两种写法：
- 纯字符串简写（默认 `aspect: "1:1"`）：`"idle": "Calm resting idle loop: ..."`
- 对象写法（指定 `3:4` / `4:3`）：`"success": {"prompt": "Triumphant success celebration: ...", "aspect": "3:4"}`

**画幅选型默认建议**：
- `idle` / `running` / `waiting` / `failed` / `review`：默认 **`1:1`**；
- 含跳跃/悬空的 `success` / `poke` / `dragging`：建议 **`3:4`**；
- 横向大动作（打滚、展翅、大道具）`extra-*`：按需选 **`4:3`** 或 **`3:4`**。

正向提示词只写肯定句；额外抓取的手、手指、额外肢体等由默认负向词约束。

- `idle`：`Calm resting idle loop: stays in place with gentle breathing, slow natural blinks, tiny head bob and subtle <hair/clothing> sway, relaxed neutral expression, returning smoothly to the exact starting pose.`
- `running`：`Working loop: actively handles a task with focused energy, holding and operating a small <work prop> in front of the body, hands moving quickly in <typing/tapping/tool> motions, brows knitted in concentration, eyes scanning, purposeful shoulder and head bobbing, finishing with a quick satisfied nod before returning to the starting pose.`
- `poke`：`Playful poke reaction: reacts to a light poke with a small startled bounce, eyes widening, then breaks into a bright happy smile or laugh, <ears/accessories> perking up, and settles back into the starting pose.`
- `success`：`Triumphant success celebration: bright beaming smile and sparkling eyes, lifts both hands in a joyful cheer and does a quick happy hop, <ears/accessories> bouncing with delight, a cheerful little laugh, then settles softly back into the starting pose.`
- `waving`：`Friendly greeting: bright warm smile, raises one hand beside the head and waves it side to side two or three times with a cheerful little bounce, then returns to the starting pose.`
- `waiting`：`Expectant waiting loop: stays upright in place with bright hopeful eyes, <in-place motions such as head tilt, gentle breathing, blink, small weight shift>, clearly waiting for the user's reply, returning smoothly to the exact starting pose.`
- `failed`：`Deflated failure: in place, shoulders slump, head drops forward, arms hang limp and the torso hunches lower, with sad downcast eyes, a small defeated head shake and a slow heavy sigh, settling into the slumped final pose.`
- `dragging`：`Mid-air dangling loop: hovers and sways gently in place as if held up by an invisible string, excited expression with wide sparkling eyes and a happy laugh, <ears/appendages> perked forward, existing limbs spread wide, <tail> swaying softly, bouncing up and down slightly and returning smoothly to the exact starting pose using only the character's existing limbs.`
- `review`：`Focused review loop: stays in place at the same full-body distance and scale, tilts head to one side and studies the result with narrowed thoughtful eyes, one hand raised to the chin, slow blink and a small approving nod, returning smoothly to the exact starting pose.`
- `extra-*`：`<Custom interaction> loop: brief in-place <action> with clear anticipation and recovery, returning smoothly to the exact starting pose.`
