import { PetPreview } from "@/components/pet-preview"

/**
 * 空会话的大图显示 144 CSS px。按图集基准 1536 宽（单帧 192px）在高 DPI 下偏软，
 * 取 2304（单帧 288px）兼顾清晰度与解码成本——本机 4608×5616 的图集少解 4 倍像素。
 */
const HERO_SHEET_WIDTH = 2304

const SPARKLES = [
  "top-3 left-6 text-lg",
  "top-10 right-3 text-sm",
  "bottom-6 left-2 text-xs",
  "right-8 bottom-2 text-base",
]

/** 空会话的角色大图：主题色光晕 + 几颗呼吸的星星，把「等你说第一句话」做成插画感 */
export function EmptyHero({
  sheetUrl,
  name,
}: {
  sheetUrl: string | null
  name: string
}) {
  return (
    <div className="relative mb-2 grid size-48 place-items-center">
      <div className="chat-hero-glow absolute inset-0 rounded-full" />
      {SPARKLES.map((position) => (
        <span
          key={position}
          aria-hidden
          className={`chat-sparkle absolute animate-pulse ${position}`}
        >
          ✦
        </span>
      ))}
      <PetPreview
        sheetUrl={sheetUrl}
        name={name}
        animate
        decodeWidth={HERO_SHEET_WIDTH}
        className="relative size-36"
      />
    </div>
  )
}
