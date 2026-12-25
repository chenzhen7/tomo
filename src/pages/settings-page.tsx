import * as React from "react"

import {
  AiVoiceGeneratorIcon,
  ArrowLeft01Icon,
  BubbleChatIcon,
  CatIcon,
  CopyIcon,
  CpuIcon,
  FolderOpenIcon,
  InformationCircleIcon,
  Mic02Icon,
  SlidersHorizontalIcon,
  VolumeHighIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import qqGroupQrUrl from "@/assets/qq-group.png"

import {
  ChangelogEntries,
  ChangelogNotice,
  ChangelogSkeleton,
} from "@/components/changelog-list"
import { ChatAppearanceCard } from "@/components/chat-appearance-card"
import { AsrModelCard } from "@/components/asr-model-card"
import { ModelSettingsCard } from "@/components/model-settings-card"
import { MultiBubbleCard } from "@/components/multi-bubble-card"
import { NudgeCard } from "@/components/nudge-card"
import { PetBubbleSettings } from "@/components/pet-bubble-settings"
import { SummarySettingsCard } from "@/components/summary-settings-card"
import { TtsModelCard } from "@/components/tts-model-card"
import { WorkContextCard } from "@/components/work-context-card"
import { SettingsRow, SettingsSection } from "@/components/settings-layout"
import { useTheme } from "@/components/theme-provider"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { backend, toastError } from "@/lib/backend"
import { navButtonClass } from "@/lib/nav-button"
import { useCurrentAgent, useTomoStore } from "@/lib/tomo-store"
import { useUpdateStore } from "@/lib/update-store"
import { useChangelog } from "@/lib/use-changelog"
import { AGENT_META } from "@/lib/types"
import { sliderValue } from "@/lib/utils"
import { sortChangelogReleases } from "@/shared/changelog"
import {
  DEFAULT_PET_SCALE,
  PET_OUTLINE_STYLES,
  PET_OUTLINE_STYLE_LABEL,
  PET_SCALE_MIN,
  PET_SCALE_MAX,
  PET_SCALE_STEP,
  isPetOutlineStyle,
  isPetToolbarPosition,
} from "@/shared/pet"
import type {
  CharactersView,
  GuardSettings,
  SettingsSectionKey,
  SettingsView,
} from "@/lib/types"

/**
 * 设置页：左侧分区导航 + 右侧分组行。
 * 运行状况与排障见「运行状态」页。
 */

interface SettingsSectionDef {
  key: SettingsSectionKey
  label: string
  icon: typeof VolumeHighIcon
}

/** 侧边栏按用途分组；聊天相关（偏好 / 模型 / TTS）同组，偏好放最前——它最常被找 */
const SECTION_GROUPS: { label: string; items: SettingsSectionDef[] }[] = [
  {
    label: "通用",
    items: [
      { key: "general", label: "常规", icon: SlidersHorizontalIcon },
      { key: "pet", label: "宠物", icon: CatIcon },
      { key: "voice", label: "事件语音", icon: VolumeHighIcon },
    ],
  },
  {
    label: "聊天",
    items: [
      { key: "chat-preferences", label: "聊天设置", icon: BubbleChatIcon },
      { key: "chat", label: "语言模型", icon: CpuIcon },
      { key: "tts", label: "文字转语音", icon: AiVoiceGeneratorIcon },
      { key: "asr", label: "语音识别", icon: Mic02Icon },
    ],
  },
  {
    label: "其他",
    items: [{ key: "about", label: "关于", icon: InformationCircleIcon }],
  },
]

/** 主题下拉的展示项；`items` 让触发框显示 label 而不是 "dark" 这类原始 value */
const THEME_OPTIONS = [
  { value: "dark", label: "暗色" },
  { value: "light", label: "亮色" },
  { value: "system", label: "跟随系统" },
] as const

const PET_TOOLBAR_OPTIONS = [
  { value: "bottom", label: "底部" },
  { value: "left", label: "左侧" },
  { value: "right", label: "右侧" },
] as const

const PET_OUTLINE_OPTIONS = PET_OUTLINE_STYLES.map((style) => ({
  value: style,
  label: PET_OUTLINE_STYLE_LABEL[style],
}))

export function SettingsPage({
  onBack,
  initialSection = "general",
}: {
  onBack: () => void
  /** 聊天页跳过来时直接落到「聊天模型」分区 */
  initialSection?: SettingsSectionKey
}) {
  /**
   * 整份设置视图直接复用全局 store 缓存（App 启动已 hydrate 并单点订阅 onSettingsChanged），
   * 切进设置页不再重复拉取。
   */
  const settings = useTomoStore((s) => s.settings)
  const setSettings = useTomoStore((s) => s.setSettings)
  const [section, setSection] = React.useState<SettingsSectionKey>(initialSection)

  return (
    <div className="flex h-full bg-background text-foreground">
      <aside className="flex w-56 shrink-0 flex-col border-r border-border">
        <div className="px-2 pt-4">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start gap-2 px-2"
            onClick={onBack}
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} className="size-4" />
            返回应用
          </Button>
        </div>

        <nav className="mt-4 flex flex-col gap-4 px-2">
          {SECTION_GROUPS.map((group) => (
            <div key={group.label} className="flex flex-col gap-0.5">
              <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">
                {group.label}
              </p>
              {group.items.map((item) => (
                <Button
                  key={item.key}
                  variant="ghost"
                  aria-current={section === item.key ? "page" : undefined}
                  onClick={() => setSection(item.key)}
                  className={navButtonClass(section === item.key)}
                >
                  <HugeiconsIcon icon={item.icon} className="size-4" />
                  {item.label}
                </Button>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-8 py-8">
          {section === "general" && (
            <GeneralSection settings={settings} onSettings={setSettings} />
          )}
          {section === "tts" && <TtsModelCard />}
          {section === "asr" && <AsrModelCard />}
          {section === "voice" && (
            <VoiceSection settings={settings} onSettings={setSettings} />
          )}
          {section === "pet" && (
            <PetSection settings={settings} onSettings={setSettings} />
          )}
          {section === "chat" && <ModelSettingsCard />}
          {section === "chat-preferences" && (
            <>
              <ChatAppearanceCard settings={settings} onSettings={setSettings} />
              <MultiBubbleCard settings={settings} onSettings={setSettings} />
              <NudgeCard settings={settings} onSettings={setSettings} />
              <SummarySettingsCard settings={settings} onSettings={setSettings} />
              <WorkContextCard settings={settings} onSettings={setSettings} />
            </>
          )}
          {section === "about" && <AboutSection />}
        </div>
      </main>
    </div>
  )
}

function GeneralSection({
  settings,
  onSettings,
}: {
  settings: SettingsView | null
  onSettings: (v: SettingsView) => void
}) {
  const { theme, setTheme } = useTheme()
  const currentAgent = useCurrentAgent()
  const [removeHooksOpen, setRemoveHooksOpen] = React.useState(false)

  const setAutostart = (enabled: boolean) =>
    void backend()
      .setAutostart(enabled)
      .then(onSettings)
      .catch(toastError("保存开机自启"))

  const removeHooks = () =>
    void backend()
      .removeCurrentAgentHooks()
      .then(() => {
        setRemoveHooksOpen(false)
        toast.success(`已移除 ${AGENT_META[currentAgent].label} 的 tomo hook`)
      })
      .catch(toastError("移除 hook"))

  return (
    <>
      <SettingsSection title="外观">
        <SettingsRow title="主题" description="深色、浅色，或跟随系统。">
          <Select
            items={THEME_OPTIONS}
            value={theme}
            onValueChange={(v) => setTheme(v as "dark" | "light" | "system")}
          >
            <SelectTrigger id="theme" className="w-36" aria-label="主题">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {THEME_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="启动">
        <SettingsRow
          title="开机自启"
          description={
            (settings?.autostartAvailable ?? false)
              ? "登录 Windows 后自动启动，只留在托盘与桌面，不弹出管理界面。"
              : "开发模式下不可用。"
          }
        >
          <Checkbox
            checked={settings?.autostart ?? true}
            disabled={settings === null || !settings.autostartAvailable}
            aria-label="开机自启"
            onCheckedChange={(checked) => setAutostart(checked === true)}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title="Agent 配置"
      >
        <SettingsRow title="Hook 配置目录">
          <Button
            variant="outline"
            onClick={() =>
              void backend()
                .openConfigFolder(currentAgent)
                .catch(toastError("打开配置目录"))
            }
          >
            <HugeiconsIcon icon={FolderOpenIcon} className="size-4" />
            打开配置目录
          </Button>
        </SettingsRow>
        <SettingsRow
          title="移除当前 Agent 的 hook"
          description={`临时移除 ${AGENT_META[currentAgent].label} 配置里的 tomo hook。下次启动或切换 Agent 时会自动重新安装。`}
        >
          <Button variant="outline" onClick={() => setRemoveHooksOpen(true)}>
            移除 hook
          </Button>
        </SettingsRow>
      </SettingsSection>

      <Dialog open={removeHooksOpen} onOpenChange={setRemoveHooksOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              移除 {AGENT_META[currentAgent].label} 的 tomo hook？
            </DialogTitle>
            <DialogDescription>
              移除后该 Agent 的事件不再送到 tomo，直到下次启动 tomo 或切换 Agent
              时自动重装。角色与绑定不会被删除。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveHooksOpen(false)}>
              取消
            </Button>
            <Button variant="destructive" onClick={removeHooks}>
              移除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function VoiceSection({
  settings,
  onSettings,
}: {
  settings: SettingsView | null
  onSettings: (v: SettingsView) => void
}) {
  const [draftVolume, setDraftVolume] = React.useState<number | null>(null)
  const [draftDebounce, setDraftDebounce] = React.useState<number | null>(null)
  const [draftCooldown, setDraftCooldown] = React.useState<number | null>(null)

  if (!settings) return null
  const guard = settings.guard
  const volumePercent = draftVolume ?? Math.round(guard.volume * 100)
  const debounceSec = draftDebounce ?? guard.debounceSec
  const cooldownSec = draftCooldown ?? guard.cooldownSec

  // setGuard 只回守卫那一块，视图的其余部分原样保留
  const setGuard = (patch: Partial<GuardSettings>) =>
    backend()
      .setGuard(patch)
      .then((g) => onSettings({ ...settings, guard: g }))
      .catch(toastError("保存设置"))

  return (
    <SettingsSection
      title="事件语音播放守卫"
      description="同一事件在防抖窗口内只出声一次；播放间隔开启时，播放中及播完后的窗口内其他事件一律丢弃。聊天语音不使用这里的设置。"
    >
      <SettingsRow
        title="开启事件语音"
        description="关掉后不再播放角色事件语音；聊天语音不受影响。"
      >
        <Checkbox
          checked={!guard.muted}
          aria-label="开启事件语音"
          onCheckedChange={(checked) => void setGuard({ muted: checked !== true })}
        />
      </SettingsRow>

      {!guard.muted && (
        <>
          <SettingsRow title="语音音量">
            <span className="w-12 text-right text-sm text-muted-foreground tabular-nums">
              {volumePercent}%
            </span>
            <div className="w-36">
              <Slider
                min={0}
                max={100}
                step={1}
                value={[volumePercent]}
                onValueChange={(v) => setDraftVolume(sliderValue(v))}
                onValueCommitted={(v) => {
                  const next = sliderValue(v)
                  void setGuard({ volume: next / 100 }).finally(() =>
                    setDraftVolume(null)
                  )
                }}
              />
            </div>
          </SettingsRow>

          <SettingsRow
            title="同事件防抖"
            description="同一事件在窗口内重复触发时，只播放第一次。"
          >
            <span className="w-12 text-right text-sm text-muted-foreground tabular-nums">
              {debounceSec} 秒
            </span>
            <div className="w-36">
              <Slider
                min={1}
                max={30}
                step={1}
                value={[debounceSec]}
                onValueChange={(v) => setDraftDebounce(sliderValue(v))}
                onValueCommitted={(v) => {
                  const next = sliderValue(v)
                  void setGuard({ debounceSec: next }).finally(() =>
                    setDraftDebounce(null)
                  )
                }}
              />
            </div>
          </SettingsRow>

          <SettingsRow
            title="播放间隔"
            description="两次出声之间的最小间隔：间隔内的其他事件会直接丢弃；0 秒 = 不限制。"
          >
            <span className="w-12 text-right text-sm text-muted-foreground tabular-nums">
              {cooldownSec === 0 ? "不限" : `${cooldownSec} 秒`}
            </span>
            <div className="w-36">
              <Slider
                min={0}
                max={60}
                step={1}
                value={[cooldownSec]}
                onValueChange={(v) => setDraftCooldown(sliderValue(v))}
                onValueCommitted={(v) => {
                  const next = sliderValue(v)
                  void setGuard({ cooldownSec: next }).finally(() =>
                    setDraftCooldown(null)
                  )
                }}
              />
            </div>
          </SettingsRow>
        </>
      )}
    </SettingsSection>
  )
}

/**
 * 桌面宠物：总开关、展示大小、悬停操作栏与位置重置。
 *
 * **单开一个分区而不是塞进「常规」**：2.0 的定位就是桌宠，这是设置页里最常被找的一项；
 * 更要紧的是它由**三道独立的门**决定（用户开关 / 当前 Agent 有激活角色 / 该角色有身体），
 * 挤成一个勾选框就答不出「我明明开着，宠物去哪了」——状态行存在的唯一理由就是回答这句。
 */
function PetSection({
  settings,
  onSettings,
}: {
  settings: SettingsView | null
  onSettings: (v: SettingsView) => void
}) {
  /** 只为算状态行：全局角色集合与激活指针 */
  const [view, setView] = React.useState<CharactersView | null>(null)

  // 挂载时拉一次就够——改角色/换身体都在别的页面，切回设置页时这个分区已不存在，重新挂载会重拉
  React.useEffect(() => {
    let cancelled = false
    void backend()
      .getCharactersView()
      .then((v) => {
        if (!cancelled) setView(v)
      })
      .catch(toastError("加载宠物状态"))
    return () => {
      cancelled = true
    }
  }, [])

  const setPetVisible = (visible: boolean) =>
    void backend()
      .setPetVisible(visible)
      .then(onSettings)
      .catch(toastError("保存设置"))

  const [draftScale, setDraftScale] = React.useState<number | null>(null)
  const scaleTimerRef = React.useRef<number | null>(null)
  React.useEffect(
    () => () => {
      if (scaleTimerRef.current !== null) window.clearTimeout(scaleTimerRef.current)
    },
    []
  )

  const status = petStatusText(settings, view)

  const setPetScale = (scale: number) =>
    backend()
      .setPetScale(scale)
      .then(onSettings)
      .catch(toastError("保存宠物大小"))

  const previewPetScale = (scale: number) => {
    setDraftScale(scale)
    if (scaleTimerRef.current !== null) return
    scaleTimerRef.current = window.setTimeout(() => {
      scaleTimerRef.current = null
      void setPetScale(scale)
    }, 100)
  }

  const commitPetScale = (scale: number) => {
    if (scaleTimerRef.current !== null) {
      window.clearTimeout(scaleTimerRef.current)
      scaleTimerRef.current = null
    }
    void setPetScale(scale).finally(() => setDraftScale(null))
  }

  const displayedScale = draftScale ?? settings?.petScale ?? DEFAULT_PET_SCALE

  return (
    <SettingsSection title="桌面宠物">
      {/* 答的是"为什么没有宠物"。没得答时整格不出现——它是出问题时的解释位，不是"一切正常"的播报位 */}
      {status !== null && (
        <div className="flex gap-2 border-b border-border px-4 py-3 text-xs leading-relaxed text-muted-foreground">
          <HugeiconsIcon
            icon={InformationCircleIcon}
            className="mt-0.5 size-3.5 shrink-0"
          />
          <span className="min-w-0">{status}</span>
        </div>
      )}

      <SettingsRow
        title="显示桌面宠物"
        description="关掉后桌宠窗口消失，语音照常播。"
      >
        <Checkbox
          checked={settings?.petVisible ?? true}
          disabled={settings === null}
          aria-label="显示桌面宠物"
          onCheckedChange={(checked) => setPetVisible(checked === true)}
        />
      </SettingsRow>

      {settings?.petVisible && (
        <>
          <SettingsRow
            title="宠物大小"
            description="调整桌面上宠物的展示大小，立即生效。"
          >
            <span className="w-12 text-right text-sm text-muted-foreground tabular-nums">
              {displayedScale}%
            </span>
            <div className="w-36">
              <Slider
                aria-label="宠物大小"
                min={PET_SCALE_MIN}
                max={PET_SCALE_MAX}
                step={PET_SCALE_STEP}
                value={[displayedScale]}
                onValueChange={(v) => previewPetScale(sliderValue(v))}
                onValueCommitted={(v) => commitPetScale(sliderValue(v))}
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              disabled={displayedScale === DEFAULT_PET_SCALE}
              onClick={() => commitPetScale(DEFAULT_PET_SCALE)}
            >
              恢复默认
            </Button>
          </SettingsRow>
          <SettingsRow
            title="宠物描边"
            description="给宠物轮廓加一圈描边，贴在深色或花哨壁纸上更好认。宽度固定 1px。"
          >
            <Select
              items={PET_OUTLINE_OPTIONS}
              value={settings.petOutline}
              onValueChange={(style) => {
                if (!isPetOutlineStyle(style)) return
                void backend()
                  .setPetOutlineStyle(style)
                  .then(onSettings)
                  .catch(toastError("保存宠物描边"))
              }}
            >
              <SelectTrigger className="w-36" aria-label="宠物描边">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PET_OUTLINE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>

          <SettingsRow
            title="悬停操作栏位置"
            description="鼠标移到宠物上时显示，可快速打开聊天和切换声音。"
          >
            <Select
              items={PET_TOOLBAR_OPTIONS}
              value={settings.petToolbarPosition}
              onValueChange={(position) => {
                if (!isPetToolbarPosition(position)) return
                void backend()
                  .setPetToolbarPosition(position)
                  .then(onSettings)
                  .catch(toastError("保存操作栏位置"))
              }}
            >
              <SelectTrigger className="w-36" aria-label="悬停操作栏位置">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PET_TOOLBAR_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>

          <PetBubbleSettings settings={settings} onSettings={onSettings} />

          <SettingsRow
            title="宠物位置"
            description="拖拽松手时会记住位置，所以换过显示器、拔过外接屏之后它可能停在看不见的地方。没有显示时这里只清掉记录，下次显示即用默认位置。"
          >
            <Button
              variant="outline"
              onClick={() =>
                void backend()
                  .resetPetPosition()
                  .catch(toastError("重置宠物位置"))
              }
            >
              重置位置
            </Button>
          </SettingsRow>
        </>
      )}
    </SettingsSection>
  )
}

/**
 * 状态文案：按三道门的顺序，报出**第一道没过的**——那才是「为什么没有宠物」的答案。
 *
 * 用户主动关闭、三道全过或读取中都不提示；只有想开宠物却看不到时才解释原因。
 */
function petStatusText(
  settings: SettingsView | null,
  view: CharactersView | null
): string | null {
  if (settings === null || view === null || !settings.petVisible) return null
  if (view.activeId === null) return "没有宠物：还没有激活的角色。"
  const active = view.characters.find((c) => c.id === view.activeId)
  // 指针指向一个查不到的角色只可能是"删角色"与"清指针"之间的空档；如实说，不假装有宠物
  if (!active) return "没有宠物：激活角色已不存在，重新激活一个即可。"
  if (!active.hasBody) {
    return `没有宠物：角色「${active.name}」还没有宠物形象——在它的详情页「宠物形象」栏加一只。`
  }
  return null
}

/** QQ 群号（社区交流区展示 + 复制） */
const QQ_GROUP_NUMBER = "573300414"

function AboutSection() {
  const view = useUpdateStore((s) => s.view)
  const [checking, setChecking] = React.useState(false)

  const check = () => {
    setChecking(true)
    void backend()
      .checkUpdate()
      .then((v) => {
        if (!v) {
          toast.warning("此构建未配置更新源，无法检查更新")
          return
        }
        useUpdateStore.getState().setView(v)
        if (v.status.state === "available") {
          // 用户之前点过「以后再说」：手动检查视为明确意图，重置 dismissed 唤出弹窗
          useUpdateStore.getState().resetDismiss()
        } else if (v.status.state === "idle") {
          toast.success(`已是最新版本（v${v.currentVersion}）`)
        }
      })
      .catch(toastError("检查更新"))
      .finally(() => setChecking(false))
  }

  const copyGroupNumber = () =>
    navigator.clipboard
      .writeText(QQ_GROUP_NUMBER)
      .then(() => toast.success("已复制群号"))
      .catch(toastError("复制群号"))

  return (
    <>
      <SettingsSection
        title="软件更新"
        description={`当前版本 v${view?.currentVersion ?? "…"}`}
      >
        {view && !view.supported ? (
          <SettingsRow
            title="检查更新"
            description="此构建未配置更新源（开发模式或自行构建的版本），无法检查更新。"
          >
            <span className="text-xs text-muted-foreground">未启用</span>
          </SettingsRow>
        ) : (
          <SettingsRow
            title="检查更新"
            description={
              view?.installMode === "manual"
                ? "从更新源获取新版本；下载后在浏览器打开安装包，手动安装。"
                : "从更新源获取新版本；下载完成后可直接重启安装。"
            }
          >
            {view?.status.state === "downloading" ? (
              <>
                <div className="h-2 w-32 overflow-hidden rounded-full bg-secondary">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${view.status.percent}%` }}
                  />
                </div>
                <span className="w-9 text-right text-sm text-muted-foreground tabular-nums">
                  {view.status.percent}%
                </span>
              </>
            ) : view?.status.state === "downloaded" ? (
              <Button
                onClick={() =>
                  void backend()
                    .quitAndInstallUpdate()
                    .catch(toastError("重启安装更新"))
                }
              >
                重启完成更新
              </Button>
            ) : (
              <Button variant="outline" disabled={checking} onClick={check}>
                {checking ? "检查中…" : "检查更新"}
              </Button>
            )}
          </SettingsRow>
        )}
      </SettingsSection>

      {view?.supported === true && (
        <ChangelogSection currentVersion={view.currentVersion} />
      )}

      <SettingsSection title="社区">
        <div className="flex flex-col items-center gap-3 px-4 py-5">
          <p className="text-center text-sm text-muted-foreground">
            反馈问题、分享角色包、蹲新版本——扫码或搜索群号加入 QQ 群。
          </p>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">群号：</span>
            <span className="text-sm font-medium tabular-nums">
              {QQ_GROUP_NUMBER}
            </span>
            <Button
              variant="outline"
              size="icon"
              aria-label="复制群号"
              onClick={copyGroupNumber}
            >
              <HugeiconsIcon icon={CopyIcon} className="size-4" />
            </Button>
          </div>
          <img
            src={qqGroupQrUrl}
            alt="Tomo 学习交流群 QQ 二维码"
            className="w-56 rounded-xl"
          />
        </div>
      </SettingsSection>
    </>
  )
}

function ChangelogSection({ currentVersion }: { currentVersion: string }) {
  const { state, reload } = useChangelog()
  if (state.status === "unsupported") return null
  const releases = state.status === "ready" ? sortChangelogReleases(state.releases) : []
  const newest = releases[0]

  return (
    <section className="flex flex-col gap-2.5">
      <div>
        <h2 className="text-sm font-semibold">更新日志</h2>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          每次发版的用户可见改动。
        </p>
      </div>

      {newest ? (
        <Accordion className="bg-card" defaultValue={[newest.version]}>
          {releases.map((release) => (
            <AccordionItem key={release.version} value={release.version}>
              <AccordionTrigger className="border-0 underline-offset-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                <span className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="text-[13px] font-semibold tracking-[-0.01em] tabular-nums">
                    v{release.version}
                  </span>
                  <time
                    dateTime={release.date}
                    className="text-xs font-normal text-muted-foreground tabular-nums"
                  >
                    {release.date}
                  </time>
                  {release.version === currentVersion && (
                    <Badge variant="secondary">当前版本</Badge>
                  )}
                </span>
              </AccordionTrigger>
              <AccordionContent>
                <ChangelogEntries changes={release.changes} />
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      ) : (
        <div className="rounded-2xl border bg-card p-4">
          {state.status === "loading" ? (
            <ChangelogSkeleton />
          ) : state.status === "error" ? (
            <ChangelogNotice
              message={`更新内容加载失败：${state.message}`}
              reload={reload}
            />
          ) : (
            <p className="text-sm text-muted-foreground">暂无更新记录</p>
          )}
        </div>
      )}
    </section>
  )
}
