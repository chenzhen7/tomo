import * as React from "react"

import {
  Add01Icon,
  Download04Icon,
  Search01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { CharacterCard } from "@/components/character-card"
import { CharacterNameDialog } from "@/components/character-dialogs"
import { PetNotice } from "@/components/pet-state-player"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { backend, toastError } from "@/lib/backend"
import type { CharacterCardInfo, CharactersView, SettingsView } from "@/lib/types"
import { useCurrentAgent } from "@/lib/tomo-store"

type SettingsNotice = {
  text: string
  actionLabel: string
  unmute: boolean
  showPet: boolean
}

function settingsNotice(
  characterName: string,
  settings: SettingsView
): SettingsNotice | null {
  if (settings.guard.muted && !settings.petVisible) {
    return {
      text: `当前角色「${characterName}」的事件音量和桌面宠物显示均已关闭。`,
      actionLabel: "全部打开",
      unmute: true,
      showPet: true,
    }
  }
  if (settings.guard.muted) {
    return {
      text: `当前角色「${characterName}」的事件音量已关闭，事件不会播放语音。`,
      actionLabel: "直接打开",
      unmute: true,
      showPet: false,
    }
  }
  if (!settings.petVisible) {
    return {
      text: `当前角色「${characterName}」的桌面宠物显示已关闭，桌宠不会出现在桌面上。`,
      actionLabel: "直接打开",
      unmute: false,
      showPet: true,
    }
  }
  return null
}

/**
 * 角色管理页：当前 Agent 的角色列表——新建/激活/停用/删除/导入。
 * 卡片底部：大按钮切换启用/停用，聊天与角色详情为图标按钮；右键与「⋯」菜单放其余操作。
 * 写操作直接返回最新 CharactersView；激活指针只存主进程。
 *
 * 与宠物的两件事都收进了详情页（决策 25/26）：导出只有一个入口（详情页顶栏），
 * 换宠物也一样。这里只保留卡片上那行提示（「还没有宠物 / 图集损坏」）——
 * 它是**列表层唯一能一眼看出该角色宠物有异**的信号，点进去就是详情页的宠物栏。
 */
export function CharactersPage({
  onEditCharacter,
}: {
  onEditCharacter: (characterId: number) => void
}) {
  const currentAgent = useCurrentAgent()
  const [view, setView] = React.useState<CharactersView | null>(null)
  const [settings, setSettings] = React.useState<SettingsView | null>(null)
  const [createOpen, setCreateOpen] = React.useState(false)
  const [query, setQuery] = React.useState("")
  const [deleteTarget, setDeleteTarget] = React.useState<CharacterCardInfo | null>(
    null
  )
  const [renameTarget, setRenameTarget] = React.useState<CharacterCardInfo | null>(
    null
  )

  React.useEffect(() => {
    let cancelled = false
    void backend()
      .getCharactersView()
      .then((v) => {
        if (!cancelled) setView(v)
      })
      .catch(toastError("加载角色列表"))
    return () => {
      cancelled = true
    }
  }, [])

  React.useEffect(() => {
    let cancelled = false
    void backend()
      .getSettingsView()
      .then((v) => {
        if (!cancelled) setSettings(v)
      })
      .catch(toastError("加载全局设置"))
    return () => {
      cancelled = true
    }
  }, [])

  React.useEffect(() => backend().onSettingsChanged(setSettings), [])
  // 托盘/桌宠右键的「停用桌宠」在管理界面之外改激活指针，靠这条推送让徽章跟上
  React.useEffect(() => backend().onCharactersChanged(setView), [])

  if (!view) return null

  const activeCharacter = view.characters.find((c) => c.id === view.activeId)
  const notice =
    activeCharacter && settings
      ? settingsNotice(activeCharacter.name, settings)
      : null

  const activate = (c: CharacterCardInfo) =>
    void backend()
      .activateCharacter(c.id)
      .then((v) => {
        setView(v)
        if (currentAgent === "codex") {
          toast(
            "已写入 ~/.codex/hooks.json。Codex 首次使用需信任 hook：在 Codex CLI 运行 /hooks 并信任 tomo 转发器。"
          )
        }
      })
      .catch(toastError("激活角色"))

  const deactivate = () =>
    void backend()
      .activateCharacter(null)
      .then(setView)
      .catch(toastError("停用角色"))

  // 打开聊天 = 把独立窗口定位到该角色，不改激活指针；返回的视图照常回写列表
  const openChat = (c: CharacterCardInfo) =>
    void backend()
      .openChat(c.id)
      .then(setView)
      .catch(toastError("打开聊天"))

  const copy = (c: CharacterCardInfo) =>
    void backend()
      .copyCharacter(c.id)
      .then((v) => {
        setView(v)
        toast.success(`已复制「${c.name}」`)
      })
      .catch(toastError("复制角色"))

  const openFolder = (c: CharacterCardInfo) =>
    void backend().openCharacterFolder(c.id).catch(toastError("打开角色文件夹"))

  const enableFromNotice = (target: SettingsNotice) => {
    if (target.unmute) {
      void backend()
        .setGuard({ muted: false })
        .then((guard) =>
          setSettings((prev) => (prev ? { ...prev, guard } : prev))
        )
        .catch(toastError("开启事件语音"))
    }
    if (target.showPet) {
      void backend()
        .setPetVisible(true)
        .then(setSettings)
        .catch(toastError("开启桌面宠物显示"))
    }
  }

  const trimmedQuery = query.trim().toLowerCase()
  const shown =
    trimmedQuery === ""
      ? view.characters
      : view.characters.filter((c) =>
          c.name.toLowerCase().includes(trimmedQuery)
        )

  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-background/95 px-6 py-3 backdrop-blur">
        <div>
          <h1 className="text-base font-semibold">角色</h1>
          <p className="text-xs text-muted-foreground">
            {view.characters.length} 位角色
            {activeCharacter
              ? ` · 当前使用「${activeCharacter.name}」`
              : " · 还没有启用角色"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <HugeiconsIcon
              icon={Search01Icon}
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索角色"
              aria-label="搜索角色"
              className="h-8 w-44 pl-8"
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              void backend()
                .importCharacters()
                .then((v) => {
                  if (v === null) return // 用户取消了文件选择
                  setView(v)
                  toast.success("导入完成")
                })
                .catch(toastError("导入角色"))
            }
          >
            <HugeiconsIcon icon={Download04Icon} className="size-4" />
            导入角色包
          </Button>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <HugeiconsIcon icon={Add01Icon} className="size-4" />
            新建角色
          </Button>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-6 py-5">
        {notice !== null && (
          <div className="mb-4">
            <PetNotice align="center">
              <span className="flex flex-wrap items-center gap-3">
                <span className="min-w-0 break-words">{notice.text}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => enableFromNotice(notice)}
                >
                  {notice.actionLabel}
                </Button>
              </span>
            </PetNotice>
          </div>
        )}

        {view.characters.length === 0 ? (
          <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-3 rounded-2xl border border-dashed border-border px-6 py-12 text-center">
            <p className="text-sm text-muted-foreground">
              还没有角色。新建一个，或从 .zip 角色包导入。
            </p>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <HugeiconsIcon icon={Add01Icon} className="size-4" />
              新建角色
            </Button>
          </div>
        ) : shown.length === 0 ? (
          <div className="mx-auto mt-16 text-center text-sm text-muted-foreground">
            没有名字包含「{query.trim()}」的角色。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {/* 顺序由主进程定（最近使用倒序、使用中置顶），这里原样渲染，不再做展示层排序 */}
            {shown.map((c) => {
              const active = c.id === view.activeId
              return (
                <CharacterCard
                  key={c.id}
                  character={c}
                  active={active}
                  onActivate={() => activate(c)}
                  onDeactivate={deactivate}
                  onChat={() => openChat(c)}
                  onEdit={() => onEditCharacter(c.id)}
                  onRename={() => setRenameTarget(c)}
                  onCopy={() => copy(c)}
                  onDelete={() => setDeleteTarget(c)}
                  onOpenFolder={() => openFolder(c)}
                />
              )
            })}
          </div>
        )}
      </div>

      <CharacterNameDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="新建角色"
        onSubmit={async (name) => {
          const v = await backend()
            .createCharacter(name)
            .catch((err) => {
              toastError("新建角色")(err)
              throw err
            })
          setView(v)
        }}
      />
      <CharacterNameDialog
        open={renameTarget !== null}
        onOpenChange={(open) => !open && setRenameTarget(null)}
        title="重命名角色"
        initialName={renameTarget?.name ?? ""}
        onSubmit={async (name) => {
          if (!renameTarget) return
          const v = await backend()
            .renameCharacter(renameTarget.id, name)
            .catch((err) => {
              toastError("重命名角色")(err)
              throw err
            })
          setView(v)
        }}
      />
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除「{deleteTarget?.name}」？</DialogTitle>
            <DialogDescription>
              删除后其事件绑定与音频文件夹将一并移除，不可恢复。
              {deleteTarget?.id === view.activeId &&
                "它正在使用中，删除后不会有角色被激活，需要重新选一个。"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (!deleteTarget) return
                void backend()
                  .deleteCharacter(deleteTarget.id)
                  .then((v) => {
                    setView(v)
                    setDeleteTarget(null)
                  })
                  .catch(toastError("删除角色"))
              }}
            >
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
