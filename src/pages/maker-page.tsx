import * as React from "react"

import { CopyIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { backend, toastError } from "@/lib/backend"
import { useCurrentAgent } from "@/lib/tomo-store"
import { AGENT_META } from "@/lib/types"
import type { AgentId, MakerToolStatus, MakerToolsView } from "@/lib/types"

/**
 * 制作宠物：把「怎么做一个角色」讲成三步，并把随包分发的制作工具装进当前 Agent。
 *
 * 这一页只做两件事——给一句能直接对 Agent 说的话、装好那两个 skill。
 * 具体怎么问（音色选哪家、要不要克隆、形象怎么生成）**不在这里讲**：那是 skill 自己的事，
 * 抄一份到这里就多一处会漂移的说明。
 */

/** 可直接复制给 Agent 的一条命令；参数是留给用户替换的占位符 */
const COMMAND = "/make-character"
const ARG = "「角色名」"
const PROMPT = `${COMMAND} ${ARG}`

export function MakerPage() {
  const agent = useCurrentAgent()
  const { row, busy, install } = useMakerTools(agent)

  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      <div className="rounded-4xl bg-card p-7 shadow-md ring-1 ring-foreground/5">
        <h1 className="font-heading text-lg font-medium">制作宠物</h1>
        <p className="mt-1 text-sm text-muted-foreground">三步做出一个能导入的桌宠</p>

        <div className="mt-7 flex flex-col">
          <Step index={1} title="装上宠物制作工具 SKILL" last={false}>
            <div className="mt-3 flex items-center gap-2">
              <StatusBadge status={row?.status} />
              {/* 路径吃掉剩余宽度（放不下就截断），安装按钮因此贴右对齐 */}
              <span
                className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                title={row?.skillDir}
              >
                {row?.skillDir}
              </span>
              <InstallButton
                status={row?.status}
                busy={busy}
                onClick={install}
                className="shrink-0"
              />
            </div>
          </Step>

          <Step index={2} title={`对你的 Agent 说一句`} last={false}>
            <PromptBox className="mt-3" />
          </Step>

          <Step index={3} title="导入" last>
            <p className="mt-1.5 text-sm text-muted-foreground">
              制作完成后拿到的包在「角色管理」里导入，它就会出现在桌面上。
            </p>
          </Step>
        </div>
      </div>
    </div>
  )
}

/** 一步：左侧序号圆点 + 竖线，右侧是内容（竖线连到下一步） */
function Step({
  index,
  title,
  last,
  children,
}: {
  index: number
  title: string
  last: boolean
  children: React.ReactNode
}) {
  return (
    <div className="flex gap-4">
      <div className="flex flex-col items-center">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-medium text-accent-foreground">
          {index}
        </span>
        {!last && <span className="w-px flex-1 bg-border" />}
      </div>
      <div className={last ? "min-w-0 flex-1" : "min-w-0 flex-1 pb-7"}>
        <h2 className="text-sm font-medium">{title}</h2>
        {children}
      </div>
    </div>
  )
}

/** 可复制的一条命令 */
function PromptBox({ className }: { className?: string }) {
  const copy = () =>
    navigator.clipboard
      .writeText(PROMPT)
      .then(() => toast.success("已复制"))
      .catch(toastError("复制命令"))

  return (
    <div
      className={`flex items-center gap-2 rounded-2xl bg-muted px-4 py-2.5 ${className ?? ""}`}
    >
      {/* 命令本体与占位参数分色：一眼看出哪段要改 */}
      <span className="min-w-0 flex-1 truncate font-mono text-sm">
        <span className="font-medium text-primary">{COMMAND}</span>{" "}
        <span className="text-muted-foreground">{ARG}</span>
      </span>
      <Button variant="outline" size="icon" aria-label="复制命令" onClick={copy}>
        <HugeiconsIcon icon={CopyIcon} className="size-4" />
      </Button>
    </div>
  )
}

/**
 * 安装状态与按钮的同一份真相。
 *
 * **只跟当前 Agent 有关**：安装是整目录覆盖，已装但内容与内置不同（旧版/用户改过）的副本
 * 每次启动都会被自动覆盖（磁盘文件是唯一事实），「更新」按钮只是不用等重启的立即出口。
 * 不做卸载：skill 装进 Agent 目录后就是该 Agent 的用户资产，路径展示在行内，想删手动删。
 */
function useMakerTools(agent: AgentId) {
  const [view, setView] = React.useState<MakerToolsView | null>(null)
  const [busy, setBusy] = React.useState(false)
  const row = view?.agents.find((a) => a.agent === agent)

  // 挂载时拉一次就够：安装只发生在本页，装完用返回值 setView
  React.useEffect(() => {
    let cancelled = false
    void backend()
      .listMakerTools()
      .then((v) => {
        if (!cancelled) setView(v)
      })
      .catch(toastError("加载制作工具状态"))
    return () => {
      cancelled = true
    }
  }, [])

  const install = () => {
    setBusy(true)
    void backend()
      .installMakerTools(agent)
      .then((v) => {
        setView(v)
        toast.success(`已安装到 ${AGENT_META[agent].label}`)
      })
      .catch(toastError("安装制作工具"))
      .finally(() => setBusy(false))
  }

  return { row, busy, install }
}

/**
 * 状态徽章。**「有更新或已修改」而不是「有更新」**：那也可能是用户自己改过的副本，
 * 说成「有更新」会诱导他覆盖掉自己的改动。
 */
function StatusBadge({ status }: { status: MakerToolStatus | undefined }) {
  if (status === "not-installed") return <Badge variant="secondary">未安装</Badge>
  if (status === "current") return <Badge>已安装</Badge>
  if (status === "differs") return <Badge variant="outline">有更新或已修改</Badge>
  return null
}

function InstallButton({
  status,
  busy,
  onClick,
  className,
}: {
  status: MakerToolStatus | undefined
  busy: boolean
  onClick: () => void
  className?: string
}) {
  return (
    <Button
      variant={status === "not-installed" ? "default" : "outline"}
      className={className}
      disabled={busy || status === undefined || status === "current"}
      onClick={onClick}
    >
      {busy
        ? "安装中…"
        : status === "not-installed"
          ? "安装"
          : status === "differs"
            ? "更新"
            : "已是最新"}
    </Button>
  )
}
