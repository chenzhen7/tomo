import * as React from "react"

import { toast } from "sonner"

import { AppToaster } from "@/components/app-toaster"
import { AppShell, type PageKey } from "@/components/layout/app-shell"
import { UpdateDialog } from "@/components/update-dialog"
import { TooltipProvider } from "@/components/ui/tooltip"
import { CharactersPage } from "@/pages/characters-page"
import { backend, toastError } from "@/lib/backend"
import { useTomoStore } from "@/lib/tomo-store"
import type { SettingsSectionKey } from "@/lib/types"
import { useUpdateStore } from "@/lib/update-store"

// 非默认页按需分包：首屏不加载 recharts（统计页独占）与其余重页面
const StatsPage = React.lazy(() =>
  import("@/pages/stats-page").then((m) => ({ default: m.StatsPage }))
)
const StatusPage = React.lazy(() =>
  import("@/pages/status-page").then((m) => ({ default: m.StatusPage }))
)
const CharacterDetailPage = React.lazy(() =>
  import("@/pages/character-detail-page").then((m) => ({
    default: m.CharacterDetailPage,
  }))
)
const MarketPage = React.lazy(() =>
  import("@/pages/market-page").then((m) => ({ default: m.MarketPage }))
)
const MakerPage = React.lazy(() =>
  import("@/pages/maker-page").then((m) => ({ default: m.MakerPage }))
)
const SettingsPage = React.lazy(() =>
  import("@/pages/settings-page").then((m) => ({ default: m.SettingsPage }))
)

/** 路由：page + 可选参数（角色详情钻取带 characterId；设置页可指定分区） */
interface Route {
  page: PageKey
  characterId: number | null
  settingsSection?: SettingsSectionKey
}

export function App() {
  // 启动落「角色管理」：角色详情页是它的钻取页，不在侧边栏
  const [route, setRoute] = React.useState<Route>({
    page: "characters",
    characterId: null,
  })
  const currentAgent = useTomoStore((s) => s.currentAgent)
  const hydrated = useTomoStore((s) => s.hydrated)

  const navigate = (page: PageKey, characterId?: number) =>
    setRoute({ page, characterId: characterId ?? null })

  // 当前 Agent 的真相在主进程：拉取完成（hydrated）前不渲染任何页面，
  // 否则页面会先用占位 Agent 拉一遍数据再重拉
  React.useEffect(() => {
    void useTomoStore.getState().hydrate().catch(toastError("加载当前 Agent"))
  }, [])

  // 全局设置推送单点订阅：托盘/聊天窗修改静音或外观时同步 store，各页面直接复用
  React.useEffect(
    () => backend().onSettingsChanged((v) => useTomoStore.getState().setSettings(v)),
    []
  )

  // 侧边栏切换 Agent 时，详情页仍显示旧 Agent 的角色会造成错乱——退回角色管理
  //（render 期间调整 state：react 规则禁止在 effect 里同步 setState）
  const [prevAgent, setPrevAgent] = React.useState(currentAgent)
  if (prevAgent !== currentAgent) {
    setPrevAgent(currentAgent)
    if (route.page === "character-detail")
      setRoute({ page: "characters", characterId: null })
  }

  // 更新状态：启动拉一次（覆盖窗口创建前的状态变化）+ 订阅主进程推送
  React.useEffect(() => {
    void backend()
      .getUpdateView()
      .then((v) => {
        if (v) useUpdateStore.getState().setView(v)
      })
      // 后台操作，不打扰用户；但失败必须可见（拉不到 = 更新弹窗不会出现）
      .catch((err) => console.error("[App] 加载更新状态失败:", err))
    return backend().onUpdateStatus((v) => useUpdateStore.getState().setView(v))
  }, [])

  // 桌宠加载或交互失败也要送到管理窗口，不能只留在透明窗口的控制台里。
  // 在 App 层订阅而不是运行状态页：用户可能在任意页面，错误不能因为"没打开那个页"而消失。
  React.useEffect(
    () =>
      backend().onPetError((message) => {
        toast.error(`桌宠出错：${message}`)
      }),
    []
  )

  // 聊天页跳转：主进程要求去设置页或某个角色详情（管理窗口可能正隐藏着）
  React.useEffect(
    () =>
      backend().onNavigate((target) => {
        if (target.page === "settings")
          setRoute({
            page: "settings",
            characterId: null,
            settingsSection: target.section,
          })
        else
          setRoute({
            page: "character-detail",
            characterId: target.characterId,
          })
      }),
    []
  )

  // 设置是整窗视图（不带应用侧边栏与标题栏），「返回应用」回到进入设置前的页面
  const previousRouteRef = React.useRef<Route>(route)
  React.useEffect(() => {
    if (route.page !== "settings") previousRouteRef.current = route
  }, [route])

  // 拉取失败时保持空白并在 toast 里给出原因（不静默回退到某个默认 Agent）
  if (!hydrated) return <AppToaster />

  return (
    <TooltipProvider>
      <React.Suspense fallback={null}>
        {route.page === "settings" ? (
          <SettingsPage
            // 从聊天页再次跳转分区时重挂载，让 initialSection 生效
            key={route.settingsSection ?? "general"}
            initialSection={route.settingsSection ?? "general"}
            onBack={() => setRoute(previousRouteRef.current)}
          />
        ) : (
          <AppShell page={route.page} onNavigate={(p) => navigate(p)}>
            {route.page === "status" && <StatusPage />}
            {route.page === "character-detail" && route.characterId !== null && (
              <CharacterDetailPage
                characterId={route.characterId}
                onBack={() => navigate("characters")}
                onOpenSettings={(section) =>
                  setRoute({
                    page: "settings",
                    characterId: null,
                    settingsSection: section,
                  })
                }
              />
            )}
            {route.page === "characters" && (
              <CharactersPage
                onEditCharacter={(id) => navigate("character-detail", id)}
              />
            )}
            {route.page === "stats" && <StatsPage />}
            {route.page === "market" && <MarketPage />}
            {route.page === "maker" && <MakerPage />}
          </AppShell>
        )}
      </React.Suspense>
      <UpdateDialog />
      <AppToaster />
    </TooltipProvider>
  )
}

export default App
