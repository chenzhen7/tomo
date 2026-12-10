import * as React from "react"

import {
  ArrowDown01Icon,
  Call02Icon,
  CallEnd01Icon,
  Mic02Icon,
  MicOff02Icon,
  VolumeHighIcon,
  VolumeMute02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"

import { PetPreview } from "@/components/pet-preview"
import { Slider } from "@/components/ui/slider"
import { cn, formatCallDuration, sliderValue } from "@/lib/utils"
import type { ChatCharacter } from "@/shared/chat"

import type { CallViewState } from "./use-call-controller"

import "./pet-call.css"

/** 通话界面只挂在聊天主区域上：侧边栏保持可见可点（切会话时通话继续） */
export const CHAT_MAIN_ELEMENT_ID = "chat-main"

export function CallButton({
  characterName,
  disabled,
  onStart,
}: {
  characterName: string
  disabled: boolean
  onStart: () => void
}) {
  const label = `给${characterName}打电话`
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onStart}
      className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
    >
      <HugeiconsIcon icon={Call02Icon} className="size-4" />
    </button>
  )
}

function useElapsed(startedAt: string | null): number {
  const [elapsed, setElapsed] = React.useState(0)
  React.useEffect(() => {
    if (!startedAt) return
    const start = new Date(startedAt).getTime()
    const tick = () => setElapsed(Math.floor((Date.now() - start) / 1000))
    // 新一通电话从 0 开始：异步补一次，避免把上一通的秒数带过来
    const kick = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 1000)
    return () => {
      window.clearTimeout(kick)
      window.clearInterval(timer)
    }
  }, [startedAt])
  return elapsed
}

/** 全屏通话界面：只负责显示；麦克风、识别与播放都在 useCallController 里 */
export function CallOverlay({
  state,
  character,
  onHangup,
  onToggleMute,
  onToggleSound,
  onSetVolume,
  onToggleMini,
}: {
  state: CallViewState
  character: ChatCharacter
  onHangup: () => void
  onToggleMute: () => void
  onToggleSound: () => void
  onSetVolume: (volume: number) => void
  onToggleMini: () => void
}) {
  const elapsed = useElapsed(state.startedAt)
  const connected = state.status === "active"

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onToggleMini()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onToggleMini])

  return (
    <div
      role="dialog"
      aria-label={`与${character.name}通话`}
      className="pet-call-fullscreen pet-call-pop absolute inset-0 z-50 flex flex-col overflow-hidden text-foreground"
    >
      {character.petSheetUrl && (
        // 背景：同一张图集放大模糊铺底，把角色的颜色带进整个画面；图集缺失时退回主题色渐变。
        // 不加 animate：模糊后逐帧重绘看不出来，静态帧还省掉整屏模糊的重复合成
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
        >
          <PetPreview
            sheetUrl={character.petSheetUrl}
            name={character.name}
            decodeWidth={2304}
            className="absolute top-1/2 left-1/2 aspect-square w-[100vmin] -translate-x-1/2 -translate-y-1/2 blur-[32px]"
          />
          {/* 向背景色收拢，保证浅色/深色主题下文字都压得住 */}
          <div className="absolute inset-0 bg-gradient-to-b from-background/30 via-background/45 to-background/85" />
        </div>
      )}

      <button
        type="button"
        aria-label="收起通话界面"
        title="收起（通话继续）"
        onClick={onToggleMini}
        className="absolute top-4 right-4 z-10 grid size-9 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <HugeiconsIcon icon={ArrowDown01Icon} className="size-4" />
      </button>

      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-32">
        <div
          data-phase={connected ? "connected" : "calling"}
          className="pet-call-fullscreen-portrait-grid"
        >
          <div className="pet-call-fullscreen-halo" aria-hidden />
          <div className="pet-call-portrait grid aspect-square w-full place-items-center rounded-full">
            <PetPreview
              sheetUrl={character.petSheetUrl}
              name={character.name}
              animate={connected}
              decodeWidth={2304}
              className="size-[86%] text-3xl"
            />
          </div>
        </div>

        <h2
          className="mt-8 max-w-[80%] truncate text-xl font-semibold"
          title={character.name}
        >
          {character.name}
        </h2>
        <div className="mt-2 flex h-5 items-center gap-2 text-xs text-muted-foreground">
          {connected ? (
            <span className="flex items-center gap-1.5 tabular-nums">
              <span>{formatCallDuration(elapsed * 1000)}</span>
              <span className="pet-call-wave" aria-hidden>
                <span />
                <span />
                <span />
                <span />
              </span>
              <span>{state.thinking ? "正在想…" : "通话中"}</span>
              {state.muted && <span className="text-destructive">已静音</span>}
            </span>
          ) : (
            <span className="flex items-center gap-1.5">
              <span>正在接通</span>
              <span className="pet-call-dots" aria-hidden>
                <span />
                <span />
                <span />
              </span>
            </span>
          )}
        </div>
      </div>

      <CallSubtitles state={state} />

      <div className="relative flex items-start justify-center gap-10 pb-14">
        <CallControl
          icon={state.muted ? MicOff02Icon : Mic02Icon}
          label="静音"
          active={state.muted}
          disabled={!connected}
          onClick={onToggleMute}
        />
        <VolumeControl
          volume={state.volume}
          soundOn={state.soundOn}
          disabled={!connected}
          onToggleSound={onToggleSound}
          onSetVolume={onSetVolume}
        />
        <CallControl icon={CallEnd01Icon} label="挂断" danger onClick={onHangup} />
      </div>
    </div>
  )
}

/** 台词卡：12% 白 + 12px 模糊的磨砂玻璃，贴底居中；主句 17px/1.625，次要行 14px/80% */
function CallSubtitles({ state }: { state: CallViewState }) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [state.characterText, state.userText, state.thinking, state.silenceHint])

  if (
    !state.userText &&
    !state.characterText &&
    !state.thinking &&
    !state.silenceHint
  ) {
    return null
  }
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-40 z-10 px-6">
      <div className="mx-auto w-full max-w-[34em] rounded-3xl bg-white/12 px-5 py-4 text-center backdrop-blur-md">
        <div
          ref={scrollRef}
          className="pet-call-subtitles max-h-[9.375rem] overflow-y-auto"
        >
          <div className="flex flex-col gap-2">
            {state.characterText && (
              <p className="text-[17px] leading-relaxed whitespace-pre-wrap text-balance text-foreground">
                {state.characterText}
              </p>
            )}
            {state.userText && (
              <p className="text-sm whitespace-pre-wrap text-foreground/80">
                你：{state.userText}
              </p>
            )}
            {state.thinking && (
              <p
                className="pet-call-dots justify-center text-foreground/80"
                aria-hidden
              >
                <span />
                <span />
                <span />
              </p>
            )}
            {state.silenceHint && (
              <p className="text-sm text-foreground/80">对方在等你说话…</p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/** 收起后的通话小条：点它回到通话界面 */
export function CallMiniBar({
  character,
  state,
  onExpand,
}: {
  character: ChatCharacter
  state: CallViewState
  onExpand: () => void
}) {
  const elapsed = useElapsed(state.startedAt)
  return (
    <button
      type="button"
      onClick={onExpand}
      className="absolute top-3 right-3 z-40 flex cursor-pointer items-center gap-2 rounded-full border border-border bg-background/90 px-3 py-1.5 text-xs shadow-sm backdrop-blur transition-colors hover:bg-muted"
    >
      <span className="size-2 animate-pulse rounded-full bg-emerald-500" />
      <span className="max-w-40 truncate">{character.name}</span>
      <span className="tabular-nums text-muted-foreground">
        {state.status === "active" ? formatCallDuration(elapsed * 1000) : "接通中"}
      </span>
      <span className="text-muted-foreground">回到通话</span>
    </button>
  )
}

/** 角色音量：悬停「角色声音」浮出垂直音量条；点按钮仍是开/关声音 */
function VolumeControl({
  volume,
  soundOn,
  disabled,
  onToggleSound,
  onSetVolume,
}: {
  volume: number
  soundOn: boolean
  disabled: boolean
  onToggleSound: () => void
  onSetVolume: (volume: number) => void
}) {
  return (
    <div className="group/volume relative flex w-20 flex-col items-center">
      {!disabled && (
        // 外层 pb-3 是悬停桥：从按钮移到浮层时不经过不可悬停的空隙
        <div className="pointer-events-none absolute bottom-full left-1/2 z-10 -translate-x-1/2 translate-y-1 pb-3 opacity-0 transition-[opacity,transform] group-hover/volume:pointer-events-auto group-hover/volume:translate-y-0 group-hover/volume:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:translate-y-0 has-[:focus-visible]:opacity-100">
          <div className="flex flex-col items-center gap-2.5 rounded-full border border-border bg-background/85 px-2 py-3 shadow-lg backdrop-blur-xl">
            <span className="w-8 text-center text-[10px] leading-none font-semibold tracking-wide tabular-nums">
              {volume}%
            </span>
            <Slider
              size="sm"
              orientation="vertical"
              min={0}
              max={100}
              step={5}
              value={[volume]}
              onValueChange={(value) => onSetVolume(sliderValue(value))}
              aria-label="角色音量"
            />
          </div>
        </div>
      )}
      <CallControl
        icon={soundOn ? VolumeHighIcon : VolumeMute02Icon}
        label="角色声音"
        active={!soundOn}
        disabled={disabled}
        onClick={onToggleSound}
      />
    </div>
  )
}

function CallControl({
  icon,
  label,
  active = false,
  danger = false,
  disabled = false,
  onClick,
}: {
  icon: IconSvgElement
  label: string
  active?: boolean
  danger?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={danger ? undefined : active}
      disabled={disabled}
      onClick={onClick}
      className="group flex w-20 cursor-pointer flex-col items-center gap-2 text-[11px] text-muted-foreground transition-colors outline-none disabled:cursor-default disabled:opacity-40"
    >
      <span
        className={cn(
          "grid size-16 place-items-center rounded-full shadow-sm transition-colors group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background",
          danger
            ? "bg-red-600 text-white group-hover:bg-red-700"
            : active
              ? "bg-primary text-primary-foreground"
              : "bg-secondary text-secondary-foreground group-hover:bg-accent",
        )}
      >
        <HugeiconsIcon icon={icon} className="size-6" />
      </span>
      <span className={cn(active && "text-foreground")}>{label}</span>
    </button>
  )
}
