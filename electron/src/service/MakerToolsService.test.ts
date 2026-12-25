import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { AgentAdapter, AgentRegistry } from "../agent/AgentAdapter"
import { MakerToolsService } from "./MakerToolsService"

let tmpRoot: string
let bundledRoot: string

/** 造一份内置资源：两个 skill 目录，各几个小文件 + 一层子目录（覆盖递归与排序路径） */
function makeBundled() {
  bundledRoot = path.join(tmpRoot, "bundled")
  writeFile(bundledRoot, "make-character/SKILL.md", "# make-character\n")
  writeFile(bundledRoot, "make-character/pack.py", "print('pack')\n")
  writeFile(bundledRoot, "make-character/sub/notes.md", "notes\n")
  writeFile(bundledRoot, "tomo-hatch-pet/SKILL.md", "# tomo-hatch-pet\n")
  writeFile(bundledRoot, "tomo-hatch-pet/scripts/prep.py", "print('prep')\n")
}

function writeFile(root: string, rel: string, content: string) {
  const full = path.join(root, ...rel.split("/"))
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
}

/** fake 适配器：skillDir 指向临时目录，install/uninstall 不用（MakerToolsService 只读 skillDir） */
function makeAdapter(name: string): AgentAdapter {
  const configDir = path.join(tmpRoot, name)
  return {
    id: "claude-code",
    configDir,
    configFile: path.join(configDir, "settings.json"),
    skillDir: path.join(configDir, "skills"),
    install: vi.fn(),
    uninstall: vi.fn(),
  }
}

function makeService() {
  return new MakerToolsService({ bundledSkillsRoot: bundledRoot, bundledVersion: "9.9.9-test" })
}

/** 单个假适配器的注册表 */
function registryOf(adapter: AgentAdapter): AgentRegistry {
  return new Map([["claude-code", adapter]])
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-maker-"))
  makeBundled()
})

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe("MakerToolsService", () => {
  it("未安装：skillDir 整个不存在 → not-installed，不抛错", () => {
    const adapter = makeAdapter("agent-a")
    const view = makeService().list(registryOf(adapter))
    expect(view.agents[0].status).toBe("not-installed")
    expect(view.agents[0].skillDir).toBe(adapter.skillDir)
    expect(view.bundledVersion).toBe("9.9.9-test")
  })

  it("install 后两目录逐字节一致 → current", () => {
    const adapter = makeAdapter("agent-a")
    const service = makeService()
    const view = service.install(registryOf(adapter), "claude-code")

    expect(view.agents[0].status).toBe("current")
    for (const name of ["make-character", "tomo-hatch-pet"]) {
      const src = path.join(bundledRoot, name, "SKILL.md")
      const dst = path.join(adapter.skillDir, name, "SKILL.md")
      expect(fs.readFileSync(dst, "utf8")).toBe(fs.readFileSync(src, "utf8"))
    }
    // 子目录也拷过去了
    expect(
      fs.readFileSync(path.join(adapter.skillDir, "make-character", "sub", "notes.md"), "utf8"),
    ).toBe("notes\n")
  })

  it("内容漂移：install 后改一个字节 → differs", () => {
    const adapter = makeAdapter("agent-a")
    const service = makeService()
    service.install(registryOf(adapter), "claude-code")

    fs.appendFileSync(path.join(adapter.skillDir, "make-character", "SKILL.md"), "x")
    expect(service.statusOf(adapter.skillDir)).toBe("differs")
  })

  it("半对安装：只剩一个 skill 目录 → differs（损坏态，不是未安装）", () => {
    const adapter = makeAdapter("agent-a")
    const service = makeService()
    service.install(registryOf(adapter), "claude-code")

    fs.rmSync(path.join(adapter.skillDir, "tomo-hatch-pet"), { recursive: true })
    expect(service.statusOf(adapter.skillDir)).toBe("differs")
  })

  it("install 幂等：连续两次后仍 current，旧内容无残留", () => {
    const adapter = makeAdapter("agent-a")
    const service = makeService()
    service.install(registryOf(adapter), "claude-code")
    // 第一次装完后制造垃圾文件，第二次 install 应整目录清掉
    writeFile(adapter.skillDir, "make-character/stale.txt", "stale")
    const view = service.install(registryOf(adapter), "claude-code")

    expect(view.agents[0].status).toBe("current")
    expect(fs.existsSync(path.join(adapter.skillDir, "make-character", "stale.txt"))).toBe(false)
  })

  it("新增文件敏感：已装目录多一个文件 → differs", () => {
    const adapter = makeAdapter("agent-a")
    const service = makeService()
    service.install(registryOf(adapter), "claude-code")

    writeFile(adapter.skillDir, "make-character/extra.md", "extra")
    expect(service.statusOf(adapter.skillDir)).toBe("differs")
  })

  it("改名敏感：内容不变只改文件名 → differs（路径参与哈希）", () => {
    const adapter = makeAdapter("agent-a")
    const service = makeService()
    service.install(registryOf(adapter), "claude-code")

    fs.renameSync(
      path.join(adapter.skillDir, "make-character", "pack.py"),
      path.join(adapter.skillDir, "make-character", "pack2.py"),
    )
    expect(service.statusOf(adapter.skillDir)).toBe("differs")
  })

  it("空文件边界：bundled 含 0 字节文件 → install 后仍 current", () => {
    writeFile(bundledRoot, "make-character/empty.txt", "")
    const adapter = makeAdapter("agent-a")
    const service = makeService()
    const view = service.install(registryOf(adapter), "claude-code")
    expect(view.agents[0].status).toBe("current")
  })

  it("bundled 缺目录 → 构造即抛（打包事故要在启动期暴露）", () => {
    fs.rmSync(path.join(bundledRoot, "tomo-hatch-pet"), { recursive: true })
    expect(() => makeService()).toThrow(/内置 skill 资源缺失/)
  })

  it("未注册 Agent：install 抛错，消息含 agent id", () => {
    const service = makeService()
    expect(() => service.install(new Map(), "cursor")).toThrow(/cursor/)
  })

  it("list 视图完整性：agents 覆盖全部注册项，版本透传，skillDir 与适配器一致", () => {
    const a = makeAdapter("agent-a")
    const b = makeAdapter("agent-b")
    const service = makeService()
    service.install(new Map([["claude-code", a]]), "claude-code")

    const view = service.list(new Map([["claude-code", a], ["codex", b]]))
    expect(view.bundledVersion).toBe("9.9.9-test")
    expect(view.agents).toHaveLength(2)
    expect(view.agents[0]).toEqual({ agent: "claude-code", skillDir: a.skillDir, status: "current" })
    expect(view.agents[1]).toEqual({ agent: "codex", skillDir: b.skillDir, status: "not-installed" })
  })

  it("syncOnAppUpdate：同版本常规重启不覆盖用户本地修改，仅应用更新时覆盖已安装 differs 目录", () => {
    const installed = makeAdapter("agent-installed")
    const untouched = makeAdapter("agent-uninstalled")
    const service = makeService()
    const registry: AgentRegistry = new Map([
      ["claude-code", installed],
      ["codex", untouched],
    ])
    service.install(registry, "claude-code")

    const customFile = path.join(installed.skillDir, "make-character", "SKILL.md")
    fs.writeFileSync(customFile, "# user customized\n")
    expect(service.statusOf(installed.skillDir)).toBe("differs")

    // 版本一致（常规启动）：跳过同步，用户自定义内容保留
    expect(service.syncOnAppUpdate(registry, "9.9.9-test")).toBe(false)
    expect(fs.readFileSync(customFile, "utf8")).toBe("# user customized\n")
    expect(service.statusOf(untouched.skillDir)).toBe("not-installed")

    // 版本变化或首次迁入版本戳（应用更新）：覆盖已安装 differs 目录，仍跳过未安装 Agent
    expect(service.syncOnAppUpdate(registry, "9.9.8-old")).toBe(true)
    expect(service.statusOf(installed.skillDir)).toBe("current")
    expect(service.statusOf(untouched.skillDir)).toBe("not-installed")
  })

  it("syncOnAppUpdate：单个 Agent 覆盖失败时返回 false 以便下次启动重试，且不阻塞其余 Agent", () => {
    const a = makeAdapter("agent-a")
    const b = makeAdapter("agent-b")
    const service = makeService()
    service.install(new Map([["claude-code", a], ["codex", b]]), "claude-code")
    service.install(new Map([["claude-code", a], ["codex", b]]), "codex")
    fs.appendFileSync(path.join(a.skillDir, "make-character", "SKILL.md"), "x")
    fs.appendFileSync(path.join(b.skillDir, "make-character", "SKILL.md"), "y")

    const origInstallOne = service.installOne.bind(service)
    const listSpy = vi.spyOn(service, "list")
    const errors: Array<[string, unknown]> = []
    vi.spyOn(service, "installOne").mockImplementation((adapters, id) => {
      if (id === "claude-code") throw new Error("locked")
      origInstallOne(adapters, id)
    })

    const ok = service.syncOnAppUpdate(
      new Map([["claude-code", a], ["codex", b]]),
      null,
      (id, err) => errors.push([id, err]),
    )
    expect(ok).toBe(false)
    expect(errors).toHaveLength(1)
    expect(errors[0][0]).toBe("claude-code")
    expect(service.statusOf(b.skillDir)).toBe("current")
    expect(listSpy).not.toHaveBeenCalled()
  })
})
