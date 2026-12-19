# 风格预设

风格选择是制作前需要先向用户确认的事项：列出下表选项让用户明确选择一个（不静默套用 `auto`），并把对应契约文本填入基准图模板的 `Style:` 行。`canonical-base.png` 与所有 `bases/<state>.png` 共用同一预设，可追加用户的风格补充（`--style-notes`）。

**公共前缀**：

> Pet-safe sprite: compact full-body mascot, readable at small desktop-pet size, clear silhouette, simple face, stable palette/materials, and crisp edges for clean alpha or chroma-key extraction.

| 预设 | 用途 | 契约文本 |
|---|---|---|
| `anime-ink` | 传统动漫赛璐璐：平涂色块、干净线稿、柔和漫射光、轻透氛围 | anime style, anime coloring, clean lineart, traditional cel shading with flat color fills, simple two-tone shading, softly diffused glow, gentle ambient light, delicate highlights, pastel tones, clean color separation, Japanese game character art, light and airy atmosphere. |
| `delicate-realistic` | 细腻手绘：细锥形线条、厚涂层次、柔和轮廓光、低饱和粉彩 | delicate refined linework with thin tapered strokes; painterly thick-paint rendering with layered opaque brushwork, soft shading, gentle rim light, and detailed hair strands; muted pastel palette; no thick black outlines, no flat cel shading, no glossy 3D toy look. Clean readable silhouette. |
| `auto` | 由模型根据需求与参考图推断合适的宠物风格 | Infer the most appropriate pet-safe style from the user request and reference images, then keep that exact style consistent across every base and state. |
| `pixel` | 像素风吉祥物：厚实轮廓、有限色板、阶梯边缘 | Pixel-art-adjacent digital mascot with a chunky silhouette, simple dark outline, limited palette, flat cel shading, and visible stepped edges. |
| `plush` | 毛绒玩偶：圆润缝线形体、绒布质感 | Soft plush toy mascot with rounded stitched forms, fuzzy fabric feel, simple sewn details, and readable toy-like proportions. |
| `clay` | 手工黏土 / 软陶吉祥物 | Handmade clay or polymer-clay mascot with rounded sculpted forms, soft material texture, simple features, and clean readable edges. |
| `sticker` | 贴纸吉祥物：粗净色块、清晰描边、平涂 | Polished sticker mascot with bold clean shapes, crisp outline, flat colors, and minimal highlight detail. |
| `flat-vector` | 扁平矢量：几何造型、色彩分区清晰、极简阴影 | Flat vector-style mascot with simple geometric forms, crisp color areas, clean outline, and minimal shading. |
| `3d-toy` | 风格化 3D 玩具：光滑圆润、材质简单 | Stylized 3D toy mascot with smooth rounded forms, simple materials, clear silhouette, and no photoreal complexity. |
| `painterly` | 手绘笔触：简化质感、轮廓清晰可抠 | Painterly mascot with simplified brush texture, readable forms, stable palette, and enough edge clarity for clean extraction. |
| `brand-inspired` | 基于已授权或用户提供的品牌配色/主题线索，不抄文字和标志 | Brand-inspired mascot using approved public or user-provided brand cues such as colors, mascot themes, and vibe while avoiding readable text or logo copying unless explicitly approved. |

## 头身比例锁

桌面宠物需要紧凑轮廓，基准图提示词始终包含以下比例锁（角色描述不能覆盖它）：

> Body proportions — ABSOLUTE LOCK: one head is measured from the top of the skull (excluding horns) to the chin; total height from the boot soles to the top of the skull is 4 to 4.5 head heights, so one head is about 22 percent of total height, tolerance plus or minus 1.5 percent.
>
> It is also NOT 5 heads tall, NOT 6 heads tall, and NOT an adult fashion illustration: no long slender legs, no elongated torso, no tall narrow silhouette, no mature model proportions.
