# 动作提示词模板与基准帧

## 动作提示词

以模板为底稿，按角色外观、性格与画风改写 `<...>` 占位符与细节（不照抄），写入 `<work>/prompts.json`（键为状态名，值为动作描述）。正向提示词只写肯定句；额外抓取的手、手指、额外肢体等由默认负向词约束。

- `idle`：`Calm resting idle loop: stays in place with gentle breathing, slow natural blinks, tiny head bob and subtle <hair/clothing> sway, relaxed neutral expression, returning smoothly to the exact starting pose.`
- `running`：`Working loop: actively handles a task with focused energy, holding and operating a small <work prop> in front of the body, hands moving quickly in <typing/tapping/tool> motions, brows knitted in concentration, eyes scanning, purposeful shoulder and head bobbing, finishing with a quick satisfied nod before returning to the starting pose.`
- `poke`：`Playful poke reaction: reacts to a light poke with a small startled bounce, eyes widening, then breaks into a bright happy smile or laugh, <ears/accessories> perking up, and settles back into the starting pose.`
- `waving`：`Friendly greeting: bright warm smile, raises one hand beside the head and waves it side to side two or three times with a cheerful little bounce, then returns to the starting pose.`
- `waiting`：`Expectant waiting loop: stays upright in place at the same full-body distance and scale, keeping the entire body and surrounding solid background fully visible in every frame, <in-place motions such as head tilt, gentle breathing, blink, small weight shift>, bright hopeful eyes, clearly waiting for the user's reply, returning smoothly to the exact starting pose.`
- `failed`：`Deflated failure: shoulders slump, head drops forward, arms hang limp and the body sinks lower, with sad downcast eyes, a small defeated head shake and a slow heavy sigh, settling into the slumped final pose.`
- `dragging`：`Airborne drag loop: lifted and carried through the air by an invisible force, excited expression with wide sparkling eyes and a big happy laugh, <ears/appendages> perked forward, existing limbs spread wide like airplane wings, <tail> streaming backward like a flag, body gently swaying and bouncing like a rollercoaster ride, seamlessly looping back to the exact starting pose using only the character's existing limbs.`
- `review`：`Focused review loop: stays in place at the same full-body distance and scale, tilts head to one side and studies the result with narrowed thoughtful eyes, one hand raised to the chin, slow blink and a small approving nod, returning smoothly to the exact starting pose.`
- `extra-*`：`<Custom interaction> loop: brief in-place <action> with clear anticipation and recovery, returning smoothly to the exact starting pose.`

## 基准帧姿势词与归属

需要独立基准帧的状态各写一段姿势描述，取对应模板的核心姿态（如 `waiting` 原地全身站立、`dragging` 悬空张臂），姿势细节与道具由 AI 按角色自由设计，写入 `<work>/base-prompts/<state>.md`。

- `idle`、`poke`、`waving`、`failed` 及其变体共用 `canonical-base.png`；
- 其余状态（`running`、`waiting`、`dragging`、`review`、`extra-*`）及其每个 `-N` 变体各自使用 `<work>/bases/<state>.png`。

以 `canonical-base.png` 为源用图像编辑工具逐张生成透明底基准帧 `bases/<state>.png`（保持同一角色、画风、大小与位置，只改姿势和道具），再运行 `<py> <skill>/scripts/i2v.py sheet --work <work>` 输出 `<work>/bases/contact-sheet.png`（各状态基准帧 + 状态名 + 动作设计文字），把单张基准图和总览图展示给用户确认。
