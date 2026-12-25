import * as React from "react"

import {
  AiBrain01Icon,
  Alert02Icon,
  ArrowLeft01Icon,
  CatIcon,
  Chat01Icon,
  CheckmarkCircle01Icon,
  CheckmarkCircle02Icon,
  FolderOpenIcon,
  HeartIcon,
  InformationCircleIcon,
  MusicNote01Icon,
  PencilEdit02Icon,
  StickerIcon,
  StopCircleIcon,
  Upload04Icon,
  UserIcon,
  VolumeHighIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { toast } from "sonner"

import { MemoryPanelBody } from "@/chat/memory-panel"
import { StickerManagerBody } from "@/chat/sticker-manager"
import { VoiceSettingsBody } from "@/chat/voice-dialog"
import { AddPetDialog, type PetPick } from "@/components/add-pet-dialog"
import { AffinityPanelBody } from "@/components/affinity-panel"
import { EventBindingList } from "@/components/event-binding-list"
import {
  AiModeConcept,
  EventVoiceMode,
} from "@/components/event-voice-mode"
import {
  PersonaEditor,
  type PersonaEditorApi,
} from "@/components/persona-editor"
import { PetPanel } from "@/components/pet-panel"
import { PetPreview } from "@/components/pet-preview"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { backend, toastError } from "@/lib/backend"
import {
  characterAffinityApi,
  characterMemoryApi,
  characterStickerApi,
  characterVoiceApi,
} from "@/lib/character-chat-settings"
import { personaExcerpt } from "@/lib/persona-text"
import { useCurrentAgent } from "@/lib/tomo-store"
import { usePetSheet } from "@/lib/use-pet-sheet"
import { cn } from "@/lib/utils"
import {
  AFFINITY_STAGE_META,
  type AffinityPanelView,
} from "@/shared/affinity"
import {
  VOICE_EVENTS,
  missingVoiceEvents,
  type AudioBinding,
  type BindingsView,
  type CharactersView,
  type SettingsSectionKey,
} from "@/lib/types"

/** 详情页各栏。宠物是角色的正面，所以默认停在它（决策 22） */
type DetailTab =
  | "pet"
  | "persona"
  | "memory"
  | "stickers"
  | "voice"
  | "audio"
  | "affinity"

interface TabDef {
  key: DetailTab
  label: string
  icon: IconSvgElement
}

/** 管理窗口的 PersonaEditor 适配器：把 BindingsView 收成人格读写 */
const personaApi: PersonaEditorApi = {
  setPersona: async (characterId, persona) =>
    (await backend().setCharacterPersona(characterId, persona)).persona,
  importCard: async (characterId) =>
    (await backend().importCharacterCard(characterId))?.persona ?? null,
}

/** 左侧组：可随角色包导出的核心资产 */
const ASSET_TABS = [
  { key: "pet", label: "宠物形象", icon: CatIcon },
  { key: "persona", label: "人格", icon: UserIcon },
  { key: "audio", label: "事件与音频", icon: MusicNote01Icon },
] as const satisfies readonly TabDef[]

/** 右侧组：本机聊天互动与关系养成 */
const INTERACTION_TABS = [
  { key: "affinity", label: "关系", icon: HeartIcon },
  { key: "memory", label: "记忆", icon: AiBrain01Icon },
  { key: "stickers", label: "表情包", icon: StickerIcon },
  { key: "voice", label: "语音", icon: VolumeHighIcon },
] as const satisfies readonly TabDef[]

/** 导出前置检查的一项（导出要求身体 + 8 个事件各至少一条音频，缺哪件都要说清并给出出路） */
interface ExportCheck {
  key: string
  label: string
  ok: boolean
  detail: string
  /** 缺件时的直达出口：跳到能补上它的那一栏 */
  tab: DetailTab
}

/** 详情页与大预览共享的限宽解码尺寸（与 EmptyHero 一致），避免重复解码 4608px 整图 */
const DETAIL_SHEET_WIDTH = 2304

/**
 * 角色详情页（角色管理页「角色详情」钻取进入，不在侧边栏）。
 *
 * 顶部由面包屑工具栏、常驻角色档案 Hero（动态形象 / 名称与人设摘要 / 状态概览 /
 * 启用与聊天快捷操作）以及分组导航栏构成：角色资产（宠物形象 / 人格 / 事件与音频）
 * 与本机互动（关系 / 记忆 / 表情包 / 语音）以细分隔线区隔。
 *
 * 导出先弹面板说明包内只有人格 / 形象 / 固定事件音频，并列出前置检查；齐备后用户确认
 * 才走系统保存对话框。前置检查在渲染进程就能算完，不需要新 IPC。
 */
export function CharacterDetailPage({
  characterId,
  onBack,
  onOpenSettings,
}: {
  characterId: number
  onBack: () => void
  /** AI 模式缺 TTS Key / 模型时的跳转出口 */
  onOpenSettings: (section: SettingsSectionKey) => void
}) {
  const [view, setView] = React.useState<BindingsView | null>(null)
  /** 关系概览：供 Hero 展示阶段与分值；失败只记录日志，不阻断页面主体 */
  const [affinity, setAffinity] = React.useState<AffinityPanelView | null>(null)
  /** 加载完成但角色不存在（区分于「还在加载」） */
  const [notFound, setNotFound] = React.useState(false)
  /** 行内重命名：非 null 表示编辑中（值为输入框内容） */
  const [editingName, setEditingName] = React.useState<string | null>(null)
  const [tab, setTab] = React.useState<DetailTab>("pet")
  /** 导出面板：非 null 即弹窗（包内说明 + 前置检查；齐备时才能继续） */
  const [exportChecks, setExportChecks] = React.useState<ExportCheck[] | null>(null)
  /** 「添加宠物」弹窗（两条来源）；写入期间 busy，锁住列表避免连点两只 */
  const [addPetOpen, setAddPetOpen] = React.useState(false)
  const [bodyBusy, setBodyBusy] = React.useState(false)
  /** 启用/停用或打开聊天进行中 */
  const [actionBusy, setActionBusy] = React.useState(false)
  // 角色全局，但事件可达性/提示仍按当前 Agent 展示（切 Agent 后自动重算）
  const currentAgent = useCurrentAgent()

  /**
   * 图集解码结果，供 Hero 异常提示与导出前置检查判「这张图集能不能渲染」。
   *
   * 必须在下面两个提前 return **之前**调用（hook 不能有条件）。`PetPanel` 里也有一份
   * 同样的调用——不重复解码：`loadPetSheet` 按「形状 + URL + decodeWidth」缓存同一个条目。
   */
  const petSheet = usePetSheet(view?.character.petSheetUrl ?? null, "sheet", {
    decodeWidth: DETAIL_SHEET_WIDTH,
  })

  /** 语音面板的「管理模型…」出口指向设置页；工厂依赖父级回调，保持引用稳定 */
  const voiceApi = React.useMemo(
    () => characterVoiceApi(onOpenSettings),
    [onOpenSettings],
  )

  React.useEffect(() => {
    let cancelled = false
    void backend()
      .getBindingsView(characterId)
      .then((v) => {
        if (cancelled) return
        if (v === null) setNotFound(true)
        else setView(v)
      })
      .catch(toastError("加载角色详情"))
    void characterAffinityApi
      .view(characterId)
      .then((next) => {
        if (!cancelled) setAffinity(next)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          console.error("[character-detail] 加载关系概览失败:", err)
        }
      })
    return () => {
      cancelled = true
    }
  }, [characterId])

  // 托盘/桌宠右键可能从外部启停当前角色：同步 Hero 的使用中徽章与按钮状态
  React.useEffect(
    () =>
      backend().onCharactersChanged((chars) => {
        setView((cur) => {
          if (!cur) return cur
          const nextActive = chars.activeId === cur.character.id
          return cur.active === nextActive ? cur : { ...cur, active: nextActive }
        })
      }),
    [],
  )

  // 人格可能在聊天窗口被改过：切入人格栏时重拉一次，不订阅跨窗口改动
  React.useEffect(() => {
    if (tab !== "persona") return
    let cancelled = false
    void backend()
      .getBindingsView(characterId)
      .then((v) => {
        if (!cancelled && v !== null) setView(v)
      })
      .catch(toastError("刷新人格"))
    return () => {
      cancelled = true
    }
  }, [tab, characterId])

  // 切入关系栏时同步刷新 Hero 概览，避免与下方详情脱节；
  // 跳过首次挂载或刚切角色时由主 effect 发起的重复请求。
  const affinityTabInitRef = React.useRef<number | null>(characterId)
  React.useEffect(() => {
    if (tab !== "affinity") {
      affinityTabInitRef.current = null
      return
    }
    if (affinityTabInitRef.current === characterId) {
      affinityTabInitRef.current = null
      return
    }
    let cancelled = false
    void characterAffinityApi
      .view(characterId)
      .then((next) => {
        if (!cancelled) setAffinity(next)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          console.error("[character-detail] 刷新关系概览失败:", err)
        }
      })
    return () => {
      cancelled = true
    }
  }, [tab, characterId])

  // 音色可能在语音栏或聊天窗口被改过：回到事件与音频栏或窗口重新聚焦时重拉，
  // 否则 AI 模式缺配置提示会停在旧状态。
  React.useEffect(() => {
    if (tab !== "audio") return
    let cancelled = false
    const refresh = () => {
      void backend()
        .getBindingsView(characterId)
        .then((v) => {
          if (!cancelled && v !== null) setView(v)
        })
        .catch(toastError("刷新事件配置"))
    }
    refresh()
    window.addEventListener("focus", refresh)
    return () => {
      cancelled = true
      window.removeEventListener("focus", refresh)
    }
  }, [tab, characterId])

  // 角色不存在：页面内空态 + 返回链接
  if (notFound) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <h2 className="text-base font-medium">角色不存在</h2>
          <p className="text-sm text-muted-foreground">
            该角色可能已被删除。返回角色管理页查看当前的角色列表。
          </p>
          <Button variant="outline" onClick={onBack}>
            <HugeiconsIcon icon={ArrowLeft01Icon} className="size-4" />
            返回角色管理
          </Button>
        </div>
      </div>
    )
  }

  if (!view) return null

  const character = view.character
  const agent = currentAgent
  const missingAudio = view.bindings.filter((b) => b.missing).length
  const missingEvents = missingVoiceEvents(view.bindings.map((b) => b.event))
  const boundEventCount = VOICE_EVENTS.length - missingEvents.length
  const petBroken = character.hasBody && petSheet.error !== null
  const eventAiBroken = view.eventAi.enabled && view.eventAi.missing.length > 0
  const excerpt = personaExcerpt(view.persona)

  /** 提交行内重命名；空名字或未变化直接退出编辑，不调后端 */
  const commitRename = () => {
    const name = editingName?.trim()
    setEditingName(null)
    if (!name || name === character.name) return
    void backend()
      .renameCharacter(character.id, name)
      .then((v) => {
        // 后端会按全局重名去重（可能追加 " (2)"），以返回视图里的真实名字为准
        const renamed = v.characters.find((c) => c.id === character.id)
        if (!renamed) {
          console.error("[character-detail] 重命名后视图里找不到该角色:", character.id)
          return
        }
        setView((cur) =>
          cur && { ...cur, character: { ...cur.character, name: renamed.name } },
        )
      })
      .catch(toastError("重命名角色"))
  }

  const toggleActive = () => {
    setActionBusy(true)
    const activating = !view.active
    void backend()
      .activateCharacter(activating ? character.id : null)
      .then((v) => {
        setView((cur) =>
          cur && { ...cur, active: v.activeId === cur.character.id },
        )
        if (activating && currentAgent === "codex") {
          toast(
            "已写入 ~/.codex/hooks.json。Codex 首次使用需信任 hook：在 Codex CLI 运行 /hooks 并信任 tomo 转发器。",
          )
        }
      })
      .catch(toastError(activating ? "启用角色" : "停用角色"))
      .finally(() => setActionBusy(false))
  }

  const openChat = () => {
    setActionBusy(true)
    void backend()
      .openChat(character.id)
      .catch(toastError("打开聊天"))
      .finally(() => setActionBusy(false))
  }

  /**
   * 换身体的落库动作：两条来源（已装宠物 / 包文件）在这里收成一条路径——
   * 主进程侧也是同一个 `body.write`，差别只在身体段是从目录读的还是从 zip 里解出来的。
   * 取消（返回 null，只有文件对话框会取消）不弹提示；音频绑定与激活状态一概不动。
   */
  const replaceBody = (run: () => Promise<CharactersView | null>) => {
    setBodyBusy(true)
    void run()
      .then((v) => {
        if (v === null) return // 用户取消了文件选择
        const updated = v.characters.find((c) => c.id === character.id)
        if (!updated) {
          // 视图里没有该角色 = 数据不一致，不能装作换成功了
          console.error("[character-detail] 换身体后视图里找不到该角色:", character.id)
          toast.error("更换宠物失败：视图里找不到该角色，请返回角色管理重新进入")
          return
        }
        setView(
          (cur) =>
            cur && {
              ...cur,
              character: {
                ...cur.character,
                // URL 带内容指纹，同扩展名换图也会变——渲染进程据此重新解码
                petSheetUrl: updated.petSheetUrl,
                hasBody: updated.hasBody,
              },
            },
        )
        toast.success("宠物已更换")
      })
      .catch(toastError("更换宠物"))
      .finally(() => setBodyBusy(false))
  }

  const pickPet = (pick: PetPick) => {
    replaceBody(() =>
      pick.kind === "file"
        ? backend().setCharacterBody(character.id)
        : backend().setCharacterBodyFromPet(character.id, pick.source, pick.slug),
    )
  }

  const setBindings = (bindings: AudioBinding[]) =>
    setView((cur) => cur && { ...cur, bindings })

  /**
   * 身体这一件有两层：**有没有**（`hasBody`）与**能不能渲染**（图集几何）。
   *
   * 后者只有渲染进程知道——主进程与 skill 都不解码图片，「几何的唯一裁判是渲染器」
   * 是既有决策。所以导出的身体门槛落在这一页，`CharacterArchiveService` 只判身体文件
   * 在不在（与导入侧同一宽松度，不重复判一次几何）。
   */
  const bodyCheck = (): { ok: boolean; detail: string } => {
    if (!character.hasBody) return { ok: false, detail: "还没有宠物，不能导出分享" }
    if (petSheet.error !== null) return { ok: false, detail: `图集用不了：${petSheet.error}` }
    if (petSheet.sheet === null) return { ok: false, detail: "图集还在加载，稍等一下再导出" }
    return { ok: true, detail: "已有自己的图集，尺寸合规" }
  }

  /**
   * 导出前置检查。语音那件与 `CharacterArchiveService` 同源（两边都调
   * `missingVoiceEvents`），身体那件比它严——几何只有渲染进程判得了。
   */
  const buildChecks = (): ExportCheck[] => {
    const body = bodyCheck()
    const checks: ExportCheck[] = [
      {
        key: "body",
        label: "宠物身体",
        ok: body.ok,
        detail: body.detail,
        tab: "pet",
      },
      {
        key: "audio",
        label: "音频绑定",
        ok: missingEvents.length === 0,
        detail:
          missingEvents.length === 0
            ? `${view.bindings.length} 条，8 个事件已配满`
            : `还缺 ${missingEvents.length} 个事件：${missingEvents.join(" / ")}`,
        tab: "audio",
      },
    ]
    // 一条绑定都没有时不显示这一项（空集谈不上"文件齐不齐"）
    if (view.bindings.length > 0) {
      checks.push({
        key: "files",
        label: "音频文件",
        ok: missingAudio === 0,
        detail:
          missingAudio === 0
            ? "全部绑定都能在磁盘上找到"
            : `有 ${missingAudio} 条绑定的源文件找不到了`,
        tab: "audio",
      })
    }
    return checks
  }

  const runExport = () => {
    void backend()
      .exportCharacter(character.id)
      .then((exported) => {
        if (exported) toast.success(`已导出「${character.name}」`)
      })
      .catch(toastError("导出角色"))
  }

  const startExport = () => setExportChecks(buildChecks())
  const allChecksOk = exportChecks?.every((c) => c.ok) ?? false

  const renderTabButton = ({ key, label, icon }: TabDef) => {
    const active = tab === key
    return (
      <button
        key={key}
        type="button"
        role="tab"
        aria-selected={active}
        onClick={() => setTab(key)}
        className={cn(
          "relative flex shrink-0 items-center gap-1.5 px-2.5 py-2.5 text-[13px] transition-colors outline-none focus-visible:text-foreground",
          active
            ? "font-medium text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-[2px] after:rounded-full after:bg-foreground"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <HugeiconsIcon icon={icon} className="size-3.5 shrink-0" />
        <span>{label}</span>
        {key === "pet" && (!character.hasBody || petBroken) && (
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 rounded-full",
              petBroken ? "bg-destructive" : "bg-muted-foreground/50",
            )}
          />
        )}
        {key === "audio" && (
          <span
            className={cn(
              "rounded-full px-1.5 py-0.25 text-[10px] leading-tight tabular-nums",
              eventAiBroken || (!view.eventAi.enabled && missingAudio > 0)
                ? "bg-destructive/12 text-destructive"
                : active
                  ? "bg-foreground/10 text-foreground"
                  : "bg-muted text-muted-foreground",
            )}
          >
            {view.eventAi.enabled
              ? "AI"
              : `${boundEventCount}/${VOICE_EVENTS.length}`}
          </span>
        )}
      </button>
    )
  }

  return (
    <div className="flex h-full flex-col bg-background" key={characterId}>
      {/* 常驻头部：顶栏面包屑 + 角色档案 Hero + 分组导航 */}
      <div className="shrink-0 border-b border-border bg-background">
        <div className="flex h-11 items-center gap-2 border-b border-border/60 px-6">
          <Button
            variant="ghost"
            size="xs"
            onClick={onBack}
            className="-ml-2 text-muted-foreground hover:text-foreground"
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} className="size-3.5" />
            角色管理
          </Button>
          <span className="text-xs text-muted-foreground/50">/</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {character.name}
          </span>
          <div className="ml-auto flex items-center gap-1">
            <Button variant="outline" size="xs" onClick={startExport}>
              <HugeiconsIcon icon={Upload04Icon} className="size-3.5" />
              导出角色包
            </Button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() =>
                      void backend()
                        .openCharacterFolder(character.id)
                        .catch(toastError("打开角色文件夹"))
                    }
                  />
                }
              >
                <HugeiconsIcon icon={FolderOpenIcon} className="size-3.5" />
              </TooltipTrigger>
              <TooltipContent>打开角色文件夹</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* 角色档案 Hero：纯中性层次（无氛围色），保证切栏时角色形象与核心状态始终在场 */}
        <div className="border-b border-border/60 bg-muted/20">
          <div className="mx-auto flex w-full max-w-4xl items-center gap-4 px-6 py-4">
            <button
              type="button"
              title={
                !character.hasBody
                  ? "点击添加宠物"
                  : petBroken
                    ? "图集异常，点击更换宠物"
                    : "查看宠物形象"
              }
              onClick={() => {
                if (!character.hasBody || petBroken) setAddPetOpen(true)
                else setTab("pet")
              }}
              className={cn(
                "group/avatar relative flex size-16 shrink-0 items-end justify-center overflow-hidden rounded-2xl border bg-card transition-colors",
                petBroken
                  ? "border-destructive/50"
                  : !character.hasBody
                    ? "border-dashed border-border hover:border-foreground/30"
                    : "border-border hover:border-foreground/25",
              )}
            >
              <PetPreview
                sheetUrl={character.petSheetUrl}
                name={character.name}
                animate={character.hasBody && !petBroken}
                decodeWidth={DETAIL_SHEET_WIDTH}
                className={
                  character.hasBody && !petBroken
                    ? "mb-1 h-14 w-[52px]"
                    : "my-auto size-10 text-sm"
                }
              />
              {petBroken ? (
                <span
                  aria-label="图集异常"
                  className="absolute right-1.5 bottom-1.5 size-2 rounded-full bg-destructive ring-2 ring-card"
                />
              ) : view.active ? (
                <span
                  aria-label="使用中"
                  className="absolute right-1.5 bottom-1.5 size-2 rounded-full bg-[var(--stat-green)] ring-2 ring-card"
                />
              ) : null}
            </button>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                {editingName === null ? (
                  <button
                    type="button"
                    title="点击重命名"
                    onClick={() => setEditingName(character.name)}
                    className="group/name flex min-w-0 items-center gap-1.5 rounded-md px-1 -ml-1 text-left text-lg leading-tight font-semibold tracking-tight transition-colors hover:bg-muted"
                  >
                    <span className="truncate">{character.name}</span>
                    <HugeiconsIcon
                      icon={PencilEdit02Icon}
                      className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/name:opacity-100"
                    />
                  </button>
                ) : (
                  <input
                    // 仅编辑期挂载，挂载即聚焦并全选
                    ref={(el) => el?.select()}
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename()
                      if (e.key === "Escape") setEditingName(null)
                    }}
                    className="min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-lg leading-tight font-semibold outline-none focus:border-foreground/40"
                  />
                )}
                {view.active ? (
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-card px-2 py-0.5 text-[11px] font-medium text-foreground">
                    <span className="size-1.5 rounded-full bg-[var(--stat-green)]" />
                    使用中
                  </span>
                ) : (
                  <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                    未启用
                  </span>
                )}
              </div>

              {excerpt ? (
                <p
                  className="mt-1 truncate text-xs text-muted-foreground"
                  title={excerpt}
                >
                  {excerpt}
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => setTab("persona")}
                  className="mt-1 block truncate text-xs text-muted-foreground/80 underline-offset-2 transition-colors hover:text-foreground hover:underline"
                >
                  还没有写人设 · 使用内置默认提示词
                </button>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                <MetaLink
                  danger={petBroken}
                  onClick={() => setTab("pet")}
                >
                  {petBroken
                    ? "图集异常"
                    : character.hasBody
                      ? "宠物已就绪"
                      : "未配宠物"}
                </MetaLink>
                <MetaDot />
                <MetaLink
                  danger={
                    eventAiBroken || (!view.eventAi.enabled && missingAudio > 0)
                  }
                  onClick={() => setTab("audio")}
                >
                  {view.eventAi.enabled
                    ? eventAiBroken
                      ? "AI 语音缺配置"
                      : "AI 事件语音"
                    : missingAudio > 0
                      ? `事件音频 ${boundEventCount}/${VOICE_EVENTS.length}（${missingAudio} 缺失）`
                      : `事件音频 ${boundEventCount}/${VOICE_EVENTS.length}`}
                </MetaLink>
                <MetaDot />
                <MetaLink onClick={() => setTab("persona")}>
                  {view.persona
                    ? `人格 ${view.persona.length.toLocaleString()} 字`
                    : "默认人格"}
                </MetaLink>
                {affinity && (
                  <>
                    <MetaDot />
                    <MetaLink onClick={() => setTab("affinity")}>
                      {AFFINITY_STAGE_META[affinity.stage].label} ·{" "}
                      {affinity.score} 分
                    </MetaLink>
                  </>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Button
                variant={view.active ? "outline" : "default"}
                size="sm"
                disabled={actionBusy}
                onClick={toggleActive}
              >
                <HugeiconsIcon
                  icon={view.active ? StopCircleIcon : CheckmarkCircle01Icon}
                  className={cn(
                    "size-4",
                    view.active && "text-[var(--stat-rose)]",
                  )}
                />
                {view.active ? "停用" : "启用"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={actionBusy}
                onClick={openChat}
              >
                <HugeiconsIcon icon={Chat01Icon} className="size-4" />
                聊天
              </Button>
            </div>
          </div>
        </div>

        {/* 分组导航：角色资产 | 本机互动与养成 */}
        <div
          role="tablist"
          aria-label="角色详情分区"
          className="mx-auto flex w-full max-w-4xl items-center gap-0.5 overflow-x-auto px-6"
        >
          {ASSET_TABS.map(renderTabButton)}
          <span
            aria-hidden="true"
            className="mx-1.5 h-4 w-px shrink-0 bg-border"
          />
          {INTERACTION_TABS.map(renderTabButton)}
        </div>
      </div>

      {/* 人格栏：阅读态排版清晰、编辑态填满可用高度（见 PersonaEditor） */}
      {tab === "persona" ? (
        <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col px-6 py-6">
          <PersonaEditor
            characterId={character.id}
            characterName={character.name}
            persona={view.persona}
            api={personaApi}
            framed={false}
            onChange={(persona) =>
              setView((cur) => cur && { ...cur, persona })
            }
          />
        </div>
      ) : tab === "memory" || tab === "stickers" || tab === "voice" ? (
        /* 与聊天窗口共用同一批面板：切 tab 重新挂载即重新拉取，不做跨窗口同步 */
        <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col gap-5 px-6 py-6">
          {tab === "memory" && (
            <MemoryPanelBody
              variant="page"
              characterId={character.id}
              characterName={character.name}
              api={characterMemoryApi}
            />
          )}
          {tab === "stickers" && (
            <StickerManagerBody
              variant="page"
              characterId={character.id}
              characterName={character.name}
              api={characterStickerApi}
            />
          )}
          {tab === "voice" && (
            <VoiceSettingsBody
              variant="page"
              characterId={character.id}
              characterName={character.name}
              api={voiceApi}
            />
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-6 py-6">
            {tab === "pet" ? (
              <PetPanel
                character={character}
                onPickBody={() => setAddPetOpen(true)}
              />
            ) : tab === "affinity" ? (
              <AffinityPanelBody
                key={character.id}
                characterId={character.id}
                characterName={character.name}
                sheetUrl={character.petSheetUrl}
                api={characterAffinityApi}
              />
            ) : (
              <>
                <EventVoiceMode
                  characterId={character.id}
                  characterName={character.name}
                  agent={agent}
                  bindings={view.bindings}
                  eventAi={view.eventAi}
                  onChange={(next) => setView(next)}
                  onOpenSettings={onOpenSettings}
                  onOpenVoiceTab={() => setTab("voice")}
                />
                {view.eventAi.enabled ? (
                  <AiModeConcept
                    characterName={character.name}
                    voiceLabel={view.eventAi.voiceLabel}
                  />
                ) : (
                  <EventBindingList
                    characterId={character.id}
                    agent={agent}
                    bindings={view.bindings}
                    onBindingsChange={setBindings}
                  />
                )}
              </>
            )}
          </div>
        </div>
      )}

      <AddPetDialog
        open={addPetOpen}
        onOpenChange={setAddPetOpen}
        onPick={pickPet}
        busy={bodyBusy}
      />

      <Dialog
        open={exportChecks !== null}
        onOpenChange={(open) => !open && setExportChecks(null)}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>导出「{character.name}」</DialogTitle>
            <DialogDescription>
              导出为 .zip 角色包，可以发布到Tomo市场
            </DialogDescription>
          </DialogHeader>
          {/* 说清包内边界：聊天侧配置只属于本机，别让用户以为导出等于备份整只角色 */}
          <div className="rounded-xl border border-border bg-muted/30 px-4 py-3.5">
            <div className="flex items-center gap-2 text-sm font-medium">
              <HugeiconsIcon
                icon={InformationCircleIcon}
                className="size-4 shrink-0 text-muted-foreground"
              />
              角色包里只有这些
            </div>
            <ul className="mt-2 space-y-1 text-xs leading-5 text-muted-foreground">
              <li>1. 人格</li>
              <li>2. 宠物形象（pet.json + 图集）</li>
              <li>3. 固定事件音频（8 个事件各至少一条）</li>
            </ul>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">
              记忆、表情包、语音与 AI 模式设置只留在本机，不随包导出。
            </p>
          </div>
          <div className="flex flex-col gap-2.5">
            {exportChecks?.map((check) => (
              <div
                key={check.key}
                className={cn(
                  "flex items-center gap-3 rounded-xl border px-3.5 py-3",
                  check.ok ? "border-border" : "border-destructive/40",
                )}
              >
                <span
                  className={cn(
                    "flex size-[1.125rem] shrink-0 items-center justify-center rounded-full",
                    check.ok
                      ? "bg-emerald-500/15 text-emerald-600"
                      : "bg-destructive/15 text-destructive",
                  )}
                >
                  {check.ok ? (
                    <HugeiconsIcon icon={CheckmarkCircle02Icon} className="size-3.5" />
                  ) : (
                    <HugeiconsIcon icon={Alert02Icon} className="size-3.5" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{check.label}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {check.detail}
                  </div>
                </div>
                {!check.ok && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setTab(check.tab)
                      setExportChecks(null)
                    }}
                  >
                    {check.key === "body" ? "去配一只宠物" : "去处理"}
                  </Button>
                )}
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setExportChecks(null)}>
              取消
            </Button>
            <Button
              disabled={!allChecksOk}
              onClick={() => {
                setExportChecks(null)
                runExport()
              }}
            >
              继续导出
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function MetaLink({
  danger = false,
  onClick,
  children,
}: {
  danger?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "tabular-nums transition-colors hover:underline hover:underline-offset-2",
        danger
          ? "font-medium text-destructive"
          : "hover:text-foreground",
      )}
    >
      {children}
    </button>
  )
}

function MetaDot() {
  return (
    <span aria-hidden="true" className="text-muted-foreground/40 select-none">
      ·
    </span>
  )
}
