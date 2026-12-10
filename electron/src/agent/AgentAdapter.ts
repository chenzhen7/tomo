import type { AgentId } from "../../../src/shared/types"

/**
 * 安装结果：`warnings` 是「装上了但可能不生效」的提示（宿主没装、用户关了 hooks 总开关、
 * 需要手动 enable）——不是失败。失败一律抛错，由调用方决定阻断还是告警。
 */
export interface HookInstallResult {
  warnings?: string[]
}

/**
 * Agent 适配器：把 tomo 的事件转发 hook 安装进某 Agent 的配置。
 * 每个真实可用的 Agent 一个实现，注册进 AgentRegistry 即生效。
 *
 * 装什么由 `HOOK_EVENTS[id]` 决定，**与角色无关**——角色只决定这些事件里哪些有音频。
 * 因此 install 不接受参数、改绑定永不重写 Agent 配置；「有激活角色才装 hook」由调用方
 * （CharacterService 的角色生命周期）保证，适配器不对外暴露状态查询。
 */
export interface AgentAdapter {
  readonly id: AgentId
  /** 该 Agent 的配置文件所在目录 */
  readonly configDir: string
  /** tomo 写入的 hook 配置文件路径（UI「打开配置目录」在文件管理器中选中此文件） */
  readonly configFile: string
  /**
   * 该 Agent 的用户级 skill 目录（<configDir>/skills）。
   * skill 是目录约定而非配置写入——适配器只提供位置，不负责安装（安装见 MakerToolsService）。
   */
  readonly skillDir: string
  /** 安装/重装配：剥离旧的 tomo hook 后，注入该 Agent 的固定 hook 集（幂等） */
  install(): void | HookInstallResult
  uninstall(): void
}

/** 适配器注册表：key 为 AgentId；未注册的 Agent 视为未接入 */
export type AgentRegistry = Map<AgentId, AgentAdapter>
