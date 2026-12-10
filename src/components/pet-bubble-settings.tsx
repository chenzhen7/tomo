import * as React from "react"

import { SettingsRow } from "@/components/settings-layout"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { backend, toastError } from "@/lib/backend"
import { cn } from "@/lib/utils"
import type { SettingsView } from "@/lib/types"
import {
  PET_BUBBLE_FONTS,
  PET_BUBBLE_FONT_CSS,
  PET_BUBBLE_FONT_LABEL,
  PET_BUBBLE_FONT_SIZE_MAX,
  PET_BUBBLE_FONT_SIZE_MIN,
  PET_BUBBLE_FONT_WEIGHT,
  PET_BUBBLE_STYLES,
  PET_BUBBLE_STYLE_HINT,
  PET_BUBBLE_STYLE_LABEL,
  isPetBubbleFont,
  isPetBubbleFontSize,
  type PetBubbleStyle,
} from "@/shared/pet"

const FONT_OPTIONS = PET_BUBBLE_FONTS.map((font) => ({
  value: font,
  label: PET_BUBBLE_FONT_LABEL[font],
}))

const FONT_SIZE_OPTIONS = Array.from(
  { length: PET_BUBBLE_FONT_SIZE_MAX - PET_BUBBLE_FONT_SIZE_MIN + 1 },
  (_, index) => {
    const size = PET_BUBBLE_FONT_SIZE_MIN + index
    return { value: String(size), label: `${size}px` }
  }
)

/** 气泡外观三行：样式卡片 / 字体 / 字号。全局共用，改完立即推给宠物窗口。 */
export function PetBubbleSettings({
  settings,
  onSettings,
}: {
  settings: SettingsView
  onSettings: (view: SettingsView) => void
}) {
  const bubble = settings.petBubble
  const save = (action: string, promise: Promise<SettingsView>) =>
    void promise.then(onSettings).catch(toastError(action))

  return (
    <>
      <div className="border-b border-border px-4 py-3">
        <div className="text-sm">消息气泡样式</div>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          桌宠头顶的台词气泡。失败 / 请求权限 / 生成中在每种样式里都有对应变化。
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {PET_BUBBLE_STYLES.map((style) => (
            <button
              key={style}
              type="button"
              aria-pressed={bubble.style === style}
              onClick={() =>
                save("保存气泡样式", backend().setPetBubbleStyle(style))
              }
              className={cn(
                "flex flex-col items-center rounded-lg border border-border bg-muted/30 px-2 py-3 text-center transition-colors hover:bg-muted/60",
                bubble.style === style &&
                  "border-primary bg-primary/5 ring-1 ring-primary"
              )}
            >
              <BubbleThumb style={style} />
              <span className="mt-2 text-xs font-medium">
                {PET_BUBBLE_STYLE_LABEL[style]}
              </span>
              <span className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                {PET_BUBBLE_STYLE_HINT[style]}
              </span>
            </button>
          ))}
        </div>
      </div>

      <SettingsRow
        title="气泡字体"
        description="字体栈里都带了后备，换机器或换系统不会显示成方框。"
      >
        <span
          className="max-w-40 truncate rounded-md bg-muted px-2 py-1 text-xs"
          style={{
            fontFamily: PET_BUBBLE_FONT_CSS[bubble.font],
            fontWeight: PET_BUBBLE_FONT_WEIGHT[bubble.font],
          }}
        >
          回复完成啦
        </span>
        <Select
          items={FONT_OPTIONS}
          value={bubble.font}
          onValueChange={(font) => {
            if (!isPetBubbleFont(font)) return
            save("保存气泡字体", backend().setPetBubbleFont(font))
          }}
        >
          <SelectTrigger className="w-40" aria-label="气泡字体">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FONT_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>

      <SettingsRow
        title="气泡字号"
        description={`${PET_BUBBLE_FONT_SIZE_MIN}–${PET_BUBBLE_FONT_SIZE_MAX}px。设的是上限：长句放不下时会自动缩小，不会截断。`}
      >
        <Select
          items={FONT_SIZE_OPTIONS}
          value={String(bubble.fontSize)}
          onValueChange={(value) => {
            const next = Number(value)
            if (!isPetBubbleFontSize(next) || next === bubble.fontSize) return
            save("保存气泡字号", backend().setPetBubbleFontSize(next))
          }}
        >
          <SelectTrigger className="w-28" aria-label="气泡字号">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FONT_SIZE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>
    </>
  )
}

/** 卡片缩略图：只求一眼能认出形状，不复刻文字排版 */
function BubbleThumb({ style }: { style: PetBubbleStyle }) {
  const frame: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 72,
    height: 34,
  }

  if (style === "comic") {
    return (
      <span style={frame} aria-hidden>
        <span
          style={{
            position: "relative",
            width: 52,
            height: 22,
            background: "#fff",
            border: "1.5px solid #17171c",
            borderRadius: 7,
            boxShadow: "2px 2px 0 #ffa6cd",
          }}
        >
          <span
            style={{
              position: "absolute",
              left: 19,
              bottom: -5,
              width: 8,
              height: 8,
              background: "#fff",
              borderLeft: "1.5px solid #17171c",
              borderBottom: "1.5px solid #17171c",
              transform: "skewX(30deg) rotate(20deg)",
            }}
          />
        </span>
      </span>
    )
  }

  if (style === "novel") {
    return (
      <span style={frame} aria-hidden>
        <span
          style={{
            position: "relative",
            width: 64,
            height: 26,
            background: "linear-gradient(#2a2149, #171126)",
            border: "1.5px solid #d9bf85",
            borderRadius: "2px 7px",
          }}
        >
          <span
            style={{
              position: "absolute",
              left: 4,
              top: -6,
              width: 24,
              height: 8,
              background: "linear-gradient(90deg, #d0739f, #9a74d8)",
            }}
          />
        </span>
      </span>
    )
  }

  if (style === "note") {
    return (
      <span style={frame} aria-hidden>
        <span
          style={{
            position: "relative",
            width: 44,
            height: 26,
            background: "#fff5c9",
            borderRadius: "1px 1px 7px 1px",
            transform: "rotate(-4deg)",
            boxShadow: "0 2px 4px rgba(0,0,0,.3)",
          }}
        >
          <span
            style={{
              position: "absolute",
              left: 13,
              top: -4,
              width: 18,
              height: 6,
              background: "rgba(255,142,178,.8)",
            }}
          />
        </span>
      </span>
    )
  }

  if (style === "variety") {
    return (
      <span style={frame} aria-hidden>
        <span
          style={
            {
              color: "#ee2f7c",
              fontSize: 17,
              fontWeight: 900,
              WebkitTextStroke: "2.5px #fff",
              paintOrder: "stroke fill",
            } as React.CSSProperties
          }
        >
          嗨!
        </span>
      </span>
    )
  }

  return (
    <span style={frame} aria-hidden>
      <span
        style={{
          position: "relative",
          width: 52,
          height: 22,
          background: "#fff",
          borderRadius: 11,
          boxShadow: "0 2px 6px rgba(0,0,0,.3)",
        }}
      >
        <span
          style={{
            position: "absolute",
            left: 21,
            bottom: -3,
            width: 8,
            height: 8,
            background: "#fff",
            borderRadius: 1,
            transform: "rotate(45deg)",
          }}
        />
      </span>
    </span>
  )
}
