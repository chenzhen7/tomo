import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import type {
  AgentId,
  MakerToolAgentView,
  MakerToolStatus,
  MakerToolsView,
} from "../../../src/shared/types"
import type { AgentRegistry } from "../agent/AgentAdapter"

/** 成对分发的两个 skill 目录名——make-character 引用「同目录的 tomo-hatch-pet」，拆不开 */
const SKILL_NAMES = ["make-character", "tomo-hatch-pet"] as const

/**
 * 角色制作工具分发：把随安装包内置的两个 skill 装进各 Agent 的用户级 skill 目录。
 *
 * **磁盘文件是唯一事实**，自动覆盖只在 `tomo` 自身版本更新时执行：
 * 常规重启不触碰用户本地已安装（或手改）的副本；当 `bundledVersion` 与持久化记录不一致时，
 * `syncOnAppUpdate` 仅刷新那些已安装且内容与内置不同的目录（未安装的不主动装），
 * 用户也可随时在设置页手动点「更新」立即同步。
 *
 * install 是「删旧目录 + cpSync 整目录」的直接覆盖，不做暂存改名：半拷贝/一新一旧的
 * 残骸必然哈希不匹配 → 状态落 differs → 界面如实展示差异并可手动恢复。
 */
export class MakerToolsService {
  private bundledSkillsRoot: string
  private bundledVersion: string
  /** 内置资源的内容指纹：按需懒计算并缓存（运行期内置资源不变），避免常规启动同步哈希全目录 */
  private bundledHash: string | null = null

  constructor(opts: { bundledSkillsRoot: string; bundledVersion: string }) {
    this.bundledSkillsRoot = opts.bundledSkillsRoot
    this.bundledVersion = opts.bundledVersion
    // 构造只校验目录存在：内置资源缺失（extraResources 漏配）仍在启动时立即报错
    for (const name of SKILL_NAMES) {
      const dir = path.join(this.bundledSkillsRoot, name)
      if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`内置 skill 资源缺失：${dir}（electron-builder.yml 的 extraResources 漏配？）`)
      }
    }
  }

  private getBundledHash(): string {
    if (this.bundledHash === null) {
      this.bundledHash = hashSkillPair(this.bundledSkillsRoot, true)
    }
    return this.bundledHash
  }

  /** 全部已注册 Agent 的安装状态。每次调用重扫磁盘（用户可能在 tomo 之外手改/手删了目录） */
  list(adapters: AgentRegistry): MakerToolsView {
    const agents: MakerToolAgentView[] = []
    for (const [id, adapter] of adapters) {
      agents.push({ agent: id, skillDir: adapter.skillDir, status: this.statusOf(adapter.skillDir) })
    }
    return { bundledVersion: this.bundledVersion, agents }
  }

  /** 仅覆盖安装单个 Agent，不触发全量 list() 重扫 */
  installOne(adapters: AgentRegistry, agent: AgentId): void {
    const adapter = adapters.get(agent)
    if (!adapter) throw new Error(`Agent 未接入: ${agent}`)
    fs.mkdirSync(adapter.skillDir, { recursive: true })
    for (const name of SKILL_NAMES) {
      const target = path.join(adapter.skillDir, name)
      fs.rmSync(target, { recursive: true, force: true })
      fs.cpSync(path.join(this.bundledSkillsRoot, name), target, { recursive: true })
    }
  }

  /** 整目录覆盖安装到指定 Agent；任何 fs 失败原样抛出（调用方 toast/记日志），成功返回最新视图 */
  install(adapters: AgentRegistry, agent: AgentId): MakerToolsView {
    this.installOne(adapters, agent)
    return this.list(adapters)
  }

  /**
   * 应用更新时自动刷新已安装且内容不一致（`differs`）的 Agent skill 目录；
   * 常规启动版本未变时不覆盖用户副本。全部成功返回 true，存在单端失败返回 false 以便下次启动重试。
   */
  syncOnAppUpdate(
    adapters: AgentRegistry,
    lastSyncedVersion: string | null,
    onError: (agent: AgentId, err: unknown) => void = (id, err) =>
      console.error(`[makerTools] 覆盖 ${id} 的制作工具失败，下次启动重试:`, err),
  ): boolean {
    if (lastSyncedVersion === this.bundledVersion) return false
    let allSucceeded = true
    for (const [id, adapter] of adapters) {
      if (this.statusOf(adapter.skillDir) !== "differs") continue
      try {
        this.installOne(adapters, id)
      } catch (err) {
        allSucceeded = false
        onError(id, err)
      }
    }
    return allSucceeded
  }

  /** 单 Agent 状态：两个目录都不存在 = 未安装（正常态不是错误）；任一存在则哈希对比 */
  statusOf(skillDir: string): MakerToolStatus {
    const anyInstalled = SKILL_NAMES.some(
      (name) => fs.statSync(path.join(skillDir, name), { throwIfNoEntry: false })?.isDirectory(),
    )
    if (!anyInstalled) return "not-installed"
    return hashSkillPair(skillDir, false) === this.getBundledHash() ? "current" : "differs"
  }
}

/**
 * skill 对的内容指纹：固定顺序遍历两个目录，文件相对路径排序后逐个喂
 * `路径\0 + 文件sha1 + \0`。排序是因为 readdir 顺序依赖文件系统；
 * 路径入哈希使「纯改名」也算 differs（改名对 skill 是真实变化）。
 * 哈希不过滤任何文件——过滤规则只存在于 electron-builder.yml，两份规则迟早漂移。
 *
 * requireAll=true（内置侧）：缺目录即抛错（打包事故）。
 * requireAll=false（已装侧）：缺目录按空参与——只剩一个目录是 differs 而不是 not-installed。
 */
function hashSkillPair(root: string, requireAll: boolean): string {
  const h = crypto.createHash("sha1")
  for (const name of SKILL_NAMES) {
    h.update(name + "\0")
    const dir = path.join(root, name)
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      if (requireAll) {
        throw new Error(`内置 skill 资源缺失：${dir}（electron-builder.yml 的 extraResources 漏配？）`)
      }
      continue
    }
    for (const rel of walkFiles(dir).sort()) {
      h.update(rel + "\0")
      h.update(crypto.createHash("sha1").update(fs.readFileSync(path.join(dir, rel))).digest())
      h.update("\0")
    }
  }
  return h.digest("hex")
}

/** 递归收集 dir 下全部文件的相对路径（`/` 分隔）。statSync 跟随符号链接；断链抛错——坏目录不该被状态查询打掩护 */
function walkFiles(dir: string, prefix = ""): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (fs.statSync(path.join(dir, entry.name)).isDirectory()) {
      out.push(...walkFiles(path.join(dir, entry.name), rel))
    } else {
      out.push(rel)
    }
  }
  return out
}
