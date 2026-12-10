import * as React from "react"

import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { backend, toastError } from "@/lib/backend"
import {
  type AgentId,
  type EventOutcome,
  type RuntimeInfo,
} from "@/lib/types"
import { useCurrentAgent } from "@/lib/tomo-store"

/** 每个 Agent 的运行状态页排障步骤（数据驱动，渲染为统一的有序列表） */
type TroubleshootingStep = { text: React.ReactNode }

/** hook 集与角色无关、激活角色只是触发一次写入：步骤一各 Agent 只有配置文件不同 */
const activationStep = (configFile: React.ReactNode): TroubleshootingStep => ({
  text: (
    <>
      先在「角色管理」页激活一个角色——tomo 的 hook 配置在激活时写入 {configFile}；
      「不使用角色」状态下 hook 会被剥离，收不到任何事件。
    </>
  ),
})

/** 「看到了事件但没声音」的最后一问：绑定页给该事件加音频即可（事件集已取消，无勾选步骤） */
const NO_AUDIO_STEP: TroubleshootingStep = {
  text: "事件显示「跳过·无音频绑定」？去「事件绑定」页给该事件添加音频（角色开启「AI 模式」时不播固定音频，无需绑定）。",
}

const AGENT_TROUBLESHOOTING: Record<AgentId, { steps: TroubleshootingStep[] }> = {
  "claude-code": {
    steps: [
      activationStep("Claude Code 的 settings.json"),
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Claude Code 没触发 hook，检查
            settings.json 是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  codex: {
    steps: [
      activationStep("~/.codex/hooks.json"),
      {
        text: (
          <>
            Codex 对 hook 有信任机制：首次使用请在 Codex CLI 运行{" "}
            <code className="rounded bg-muted px-1 font-mono text-xs">/hooks</code>{" "}
            并信任 tomo 转发器，否则 hook 不会运行。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Codex 没触发 hook，检查
            hooks.json 是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  opencode: {
    steps: [
      activationStep("~/.config/opencode/plugins/"),
      {
        text: (
          <>
            opencode 在启动时加载插件：激活角色后需<b>重启 opencode</b>，插件才会生效。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 opencode 没触发事件，检查
            tomo-opencode-plugin.cjs 是否存在于插件目录。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  cursor: {
    steps: [
      activationStep("~/.cursor/hooks.json"),
      {
        text: (
          <>
            Cursor 监听 hooks.json 自动重载，激活后通常即时生效；若没声音，重启 Cursor
            一次。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Cursor 没触发 hook，打开{" "}
            <b>Hooks 输出面板</b>（Customize → Hooks）查错误。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  "kimi-code": {
    steps: [
      activationStep("~/.kimi-code/config.toml"),
      {
        text: (
          <>
            Kimi Code 在会话启动时加载 hook 配置：激活角色后需<b>重开会话</b>生效。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Kimi Code 没触发 hook，检查
            config.toml 是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  copilot: {
    steps: [
      activationStep(
        <>~/.copilot/hooks/tomo.json（Copilot CLI 用户级 hooks 目录）</>,
      ),
      {
        text: (
          <>
            Copilot CLI 在会话启动时读取 hook 配置：激活角色后需<b>重开会话</b>生效。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Copilot CLI 没触发 hook，检查
            tomo.json 是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  grok: {
    steps: [
      activationStep(<>~/.grok/hooks/tomo.json（用户级 hooks 目录）</>),
      {
        text: (
          <>
            Grok 在会话启动时加载用户级 hooks：激活角色后需<b>重开会话</b>生效。
            用户级 hook 不需要 trust（项目级 hooks 才需要）。
          </>
        ),
      },
      {
        text: (
          <>
            Grok 还会读取 ~/.claude/settings.json 与 ~/.cursor/hooks.json；当当前 Agent 是
            Grok 时，转发器会拦住这些文件里其它 Agent 的 tomo hook，不会把事件算到 Grok 头上。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Grok 没触发 hook，检查
            ~/.grok/hooks/tomo.json 是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  "gemini-cli": {
    steps: [
      activationStep(<>~/.gemini/settings.json</>),
      {
        text: (
          <>
            Gemini CLI 在启动时加载 settings.json：激活角色后需<b>重开会话</b>生效；
            会话内可用 <code className="rounded bg-muted px-1 font-mono text-xs">/hooks panel</code>{" "}
            查看 tomo 是否被加载。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Gemini CLI 没触发 hook，检查
            settings.json 的 hooks 键是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  antigravity: {
    steps: [
      activationStep(<>~/.gemini/config/hooks.json（App / CLI / IDE 共用）</>),
      {
        text: (
          <>
            Antigravity 在会话启动时读取 hooks：激活角色后需<b>重开会话</b>生效；
            Settings → Customizations → Hooks 或 <code className="rounded bg-muted px-1 font-mono text-xs">/hooks</code>{" "}
            可查看 tomo 定义。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Antigravity 没触发 hook，检查
            hooks.json 里的 tomo 定义是否还在。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  windsurf: {
    steps: [
      activationStep(<>~/.codeium/windsurf/hooks.json（经典 Cascade）</>),
      {
        text: (
          <>
            Windsurf 在启动时读取 hooks.json：激活角色后需<b>重启 Windsurf</b>生效。
            本接入只覆盖 Cascade 形态；已迁移到 Devin Local 的用户不适用。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Cascade 没触发 hook，检查
            ~/.codeium/windsurf/hooks.json 是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  codebuddy: {
    steps: [
      activationStep("~/.codebuddy/settings.json"),
      {
        text: (
          <>
            CodeBuddy Code 在会话启动时给 hooks 拍快照：激活角色后需<b>重开会话</b>，
            或在 <code className="rounded bg-muted px-1 font-mono text-xs">/hooks</code>{" "}
            面板审核一次才生效。Windows 上 hook 命令由 Git Bash 执行，需已安装 Git Bash。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 CodeBuddy 没触发 hook，检查
            settings.json 的 hooks 键是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  trae: {
    steps: [
      activationStep("~/.trae-cn/hooks.json"),
      {
        text: (
          <>
            TRAE 在会话启动时读取 hooks：激活角色后需<b>重开会话</b>生效；
            Windows 上 hook 命令由 PowerShell 执行。
          </>
        ),
      },
      {
        text: (
          <>
            TRAE 还会合并 ~/.claude/settings.json 的 hooks；转发器用 TRAE_PROJECT_DIR
            守卫拦住那些文件里其它 Agent 的 tomo hook，不会把事件算到它们头上。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 TRAE 没触发 hook，检查
            hooks.json 是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  "qwen-code": {
    steps: [
      activationStep("~/.qwen/settings.json"),
      {
        text: (
          <>
            Qwen Code 在会话启动时读取 hooks：激活角色后需<b>重开会话</b>生效。
            若 settings.json 里开着 <code className="rounded bg-muted px-1 font-mono text-xs">disableAllHooks</code>
            ，所有 hook 都不会执行——tomo 切换 Agent 时会提示，但不会替你改这个开关。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Qwen Code 没触发 hook，检查
            settings.json 的 hooks 键是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  qoder: {
    steps: [
      activationStep(<>~/.qoder/settings.json（国内版为 ~/.qoder-cn/settings.json）</>),
      {
        text: (
          <>
            Qoder 在会话启动时读取 hooks：激活角色后需<b>重开会话</b>生效。
            两个配置目录都不存在时视为未安装，tomo 会跳过安装并在切换 Agent 时提示。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Qoder 没触发 hook，检查
            settings.json 的 hooks 键是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  kiro: {
    steps: [
      activationStep(<>~/.kiro/hooks/tomo.json（IDE 与 CLI v3 共用）</>),
      {
        text: (
          <>
            Kiro 在会话启动时读取全局 hooks：激活角色后需<b>重开会话</b>生效。
            CLI 2.x 不加载独立 hooks 文件，需升级到 v3 或使用 IDE。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Kiro 没触发 hook，检查
            hooks/tomo.json 是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  zcode: {
    steps: [
      activationStep(<>~/.zcode/cli/config.json 的 hooks.events.*</>),
      {
        text: (
          <>
            ZCode 的 config 文件 hooks 默认关闭：需要 hooks.enabled 为 true（tomo 安装时会补上
            缺失的开关，但保留你显式设置的 false）。激活角色后需<b>重开 ZCode</b>生效。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 ZCode 没触发 hook，检查
            config.json 的 hooks.events 里 tomo 条目是否还在。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  pi: {
    steps: [
      activationStep(<>~/.pi/agent/extensions/tomo/index.js</>),
      {
        text: (
          <>
            Pi 在启动时加载扩展：激活角色后需<b>重启 Pi 或执行 /reload</b> 生效。
            扩展与 Pi 同进程，更新后同样要重载。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明 Pi 没加载扩展，检查
            extensions/tomo 目录是否还在、index.js 是否被其他工具改写。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  minimax: {
    steps: [
      activationStep(
        <>~/.minimax/plugins/tomo-state/.claude-plugin/plugin.json（数据目录可用 MINIMAX_DATA_DIR 覆盖）</>,
      ),
      {
        text: (
          <>
            本地插件需要在 MiniMax Code 里启用：tomo 检测到 mcode CLI 时会自动执行
            <code> mcode plugin enable tomo-state@local</code>；没找到 CLI 时请到插件面板手动启用。
            启用后需<b>重启应用或重开会话</b>生效。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明插件没启用，检查 plugins/tomo-state
            目录是否还在、插件面板里 tomo-state 是否处于启用状态。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
  "deepseek-harness": {
    steps: [
      activationStep(
        <>$DSH_HOME/profiles/web/package.json（插件 bundle 登记处；desktop 侧在 profiles/desktop）</>,
      ),
      {
        text: (
          <>
            插件通过 <code>dsh plugin add</code> 链接进 web 与 desktop 两个 profile；首次安装会调
            pnpm，tomo 在后台执行，可能需要几十秒。完成后需<b>重启 DSH</b>（desktop 更新插件后也要重启）。
            找不到 dsh CLI 时会提示手动 npx 命令。
          </>
        ),
      },
      {
        text: (
          <>
            DSH 仍是 developer preview：只支持 <code>0.1.x / 0.2.x</code>
            （engines 闸门），不在范围内的宿主会拒绝安装。
          </>
        ),
      },
      {
        text: (
          <>
            「最近事件」里能看到收到的事件？看不到说明插件没加载：检查
            profiles/web|desktop 的 package.json 里是否还有 tomo-dsh，以及 DSH 是否重启过。
          </>
        ),
      },
      NO_AUDIO_STEP,
    ],
  },
}

/** 运行状态页：当前 Agent 的运行仪表盘（hook 写入由激活角色驱动，无独立接入状态） */
export function StatusPage() {
  const currentAgent = useCurrentAgent()
  const [runtime, setRuntime] = React.useState<RuntimeInfo | null>(null)

  // 挂载拉取初值，之后订阅 runtime 推送
  React.useEffect(() => {
    let cancelled = false
    void backend()
      .getRuntimeView()
      .then((r) => {
        if (!cancelled) setRuntime(r)
      })
      .catch(toastError("加载运行时数据"))
    const unsubscribe = backend().onRuntimeChanged((r) => {
      if (!cancelled) setRuntime(r)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  if (!runtime) return null

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-6 py-6">
      <StatsStrip runtime={runtime} />
      <RecentEventsCard runtime={runtime} />
      <TroubleshootCard steps={AGENT_TROUBLESHOOTING[currentAgent].steps} />
    </div>
  )
}

function StatsStrip({ runtime }: { runtime: RuntimeInfo }) {
  const lastEvent = runtime.lastEvent

  return (
    <div className="grid grid-cols-2 gap-4">
      <Card>
        <CardContent className="pt-6">
          <div className="text-2xl font-semibold tabular-nums">{runtime.playedToday}</div>
          <div className="text-xs text-muted-foreground">今日播放次数</div>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="pt-6">
          {lastEvent ? (
            <>
              <div className="text-2xl font-semibold tabular-nums">
                {relativeTime(lastEvent.at)}
              </div>
              <div className="text-xs text-muted-foreground">
                最近事件 · {lastEvent.event}
              </div>
            </>
          ) : (
            <>
              <div className="text-2xl font-semibold text-muted-foreground">—</div>
              <div className="text-xs text-muted-foreground">最近事件 · 暂无</div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function RecentEventsCard({ runtime }: { runtime: RuntimeInfo }) {
  const recentEvents = runtime.recentEvents

  return (
    <Card>
      <CardHeader>
        <CardTitle>最近事件</CardTitle>
        <CardDescription>内存流水，最多保留 20 条，重启清空。</CardDescription>
      </CardHeader>
      <CardContent>
        {recentEvents.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">
            还没有收到事件。在 Agent 里做一轮对话试试。
          </p>
        ) : (
          <ul className="flex flex-col">
            {recentEvents.map((e, i) => (
              <li key={`${e.at}-${i}`}>
                {i > 0 && <Separator />}
                <div className="flex items-center gap-3 py-2">
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {timeOfDay(e.at)}
                  </span>
                  <Badge variant="outline" className="shrink-0 font-mono">
                    {e.event}
                  </Badge>
                  <span className={outcomeClass(e.outcome)}>
                    {outcomeText(e.outcome)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

function TroubleshootCard({ steps }: { steps: TroubleshootingStep[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>没声音？</CardTitle>
      </CardHeader>
      <CardContent>
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-muted-foreground">
          {steps.map((s, i) => (
            <li key={i}>{s.text}</li>
          ))}
        </ol>
      </CardContent>
    </Card>
  )
}

// ---------------------------------------------------------- 工具

const SKIP_REASON_TEXT: Record<
  Extract<EventOutcome, { kind: "skipped" }>["reason"],
  string
> = {
  debounce: "同事件防抖",
  cooldown: "播放间隔",
  "no-audio": "无音频绑定",
  "no-character": "未激活角色",
  muted: "已静音",
  "queue-full": "队列已满",
}

const AI_STAGE_TEXT: Record<
  Extract<EventOutcome, { kind: "ai-error" }>["stage"],
  string
> = {
  config: "配置缺失",
  model: "模型调用失败",
  timeout: "模型超时",
  eligibility: "文本不合格",
  tts: "语音合成失败",
  storage: "音频保存失败",
  discarded: "生成已失效",
}

function outcomeText(o: EventOutcome): string {
  if (o.kind === "played") return `已播放《${o.clipName}》`
  if (o.kind === "ai-played") return `已播放 AI 语音：「${o.text}」`
  if (o.kind === "ai-error") return `AI 语音未发声 · ${AI_STAGE_TEXT[o.stage]}`
  if (o.kind === "non-voice") return "非语音事件（不参与音频）"
  if (o.kind === "queued") return "已入队"
  return `跳过 · ${SKIP_REASON_TEXT[o.reason]}`
}

/** 流水条目的语气：失败标红，正常播放保持正文色，跳过等弱化 */
function outcomeClass(o: EventOutcome): string {
  if (o.kind === "ai-error") return "text-sm text-destructive"
  if (o.kind === "played" || o.kind === "ai-played") return "text-sm"
  return "text-sm text-muted-foreground"
}

/** ISO 时间戳 → HH:mm:ss */
function timeOfDay(iso: string): string {
  return new Date(iso).toLocaleTimeString("zh-CN", { hour12: false })
}

/** ISO 时间戳 → 相对时间 */
function relativeTime(iso: string): string {
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
  if (sec < 60) return "刚刚"
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} 小时前`
  return `${Math.floor(h / 24)} 天前`
}