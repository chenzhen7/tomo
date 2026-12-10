import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { AgentId } from "../../../src/shared/types"
import type { AgentAdapter, AgentRegistry, HookInstallResult } from "../agent/AgentAdapter"
import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { EventRepository } from "../database/repository/EventRepository"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import { CharacterService } from "./CharacterService"

/** fake 适配器：install/uninstall 为 vi.fn()，可注入失败与调用时断言 */
function makeAdapter(id: AgentId) {
  return {
    id,
    configDir: `/mock/${id}`,
    configFile: `/mock/${id}/settings.json`,
    skillDir: `/mock/${id}/skills`,
    install: vi.fn<() => void | HookInstallResult>(),
    uninstall: vi.fn<() => void>(),
  } satisfies AgentAdapter
}

let tmpDir: string

function setup({ withAdapter = true } = {}) {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const events = new EventRepository(db)
  const settings = new SettingsRepository(db)
  const claude = makeAdapter("claude-code")
  const codex = makeAdapter("codex")
  const adapters: AgentRegistry = withAdapter
    ? new Map<AgentId, AgentAdapter>([
        ["claude-code", claude],
        ["codex", codex],
      ])
    : new Map()
  const service = new CharacterService(characters, settings, adapters, tmpDir)
  return { characters, events, settings, service, claude, codex }
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-service-"))
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe("CharacterService", () => {
  describe("create", () => {
    it("全局首个角色自动激活，并装当前 Agent 的 hook", () => {
      const { service, settings, claude } = setup()
      const id = service.create("芙宁娜")

      expect(settings.getActiveCharacter()).toBe(id)
      expect(claude.install).toHaveBeenCalledTimes(1)
    })

    it("首角色 create 时 install 失败 → 角色保留、指针不动、原样抛错", () => {
      const { service, characters, settings, claude } = setup()
      claude.install.mockImplementation(() => {
        throw new Error("settings.json 损坏")
      })

      expect(() => service.create("芙宁娜")).toThrow("settings.json 损坏")
      expect(characters.list()).toHaveLength(1)
      expect(settings.getActiveCharacter()).toBeNull()
    })

    it("已有激活角色时新建不抢激活、不重写 hook", () => {
      const { service, settings, claude } = setup()
      const first = service.create("角色A")
      claude.install.mockClear()

      service.create("角色B")

      expect(settings.getActiveCharacter()).toBe(first)
      expect(claude.install).not.toHaveBeenCalled()
    })

    it("create 重名自动去重（全局）", () => {
      const { service, characters } = setup()
      service.create("芙宁娜")
      const second = service.create("芙宁娜")
      expect(characters.get(second)?.name).toBe("芙宁娜 (2)")
    })

    it("create 创建角色私有目录；copy 复制目录；remove 删除目录", () => {
      const { service } = setup()
      const a = service.create("角色A")
      expect(fs.existsSync(service.characterDir(a))).toBe(true)

      const copyId = service.copy(a)
      expect(fs.existsSync(service.characterDir(copyId))).toBe(true)

      service.remove(a)
      expect(fs.existsSync(service.characterDir(a))).toBe(false)
    })
  })

  describe("activate / deactivate", () => {
    it("activate 给当前 Agent 装 hook（不是创建角色时的 Agent）", () => {
      const { service, settings, claude, codex } = setup()
      const a = service.create("角色A")
      const b = service.create("角色B")
      settings.setCurrentAgent("codex")
      claude.install.mockClear()
      codex.install.mockClear()

      service.activate(b)

      expect(settings.getActiveCharacter()).toBe(b)
      expect(codex.install).toHaveBeenCalledTimes(1)
      expect(claude.install).not.toHaveBeenCalled()
      // 创建时的角色 a 不再特殊：全局只有 b 在用
      expect(settings.getActiveCharacter()).not.toBe(a)
    })

    it("activate 先写 hook 后动指针", () => {
      const { service, settings, claude } = setup()
      const a = service.create("角色A")
      const b = service.create("角色B")
      claude.install.mockImplementation(() => {
        // install 被调用时指针仍应指向旧角色
        expect(settings.getActiveCharacter()).toBe(a)
      })
      claude.install.mockClear() // 丢掉 create 首角色那一次

      service.activate(b)

      expect(settings.getActiveCharacter()).toBe(b)
      expect(claude.install).toHaveBeenCalledTimes(1)
    })

    it("activate 时 install 失败 → 指针不动并抛错", () => {
      const { service, settings, claude } = setup()
      const a = service.create("角色A")
      const b = service.create("角色B")
      claude.install.mockImplementation(() => {
        throw new Error("磁盘只读")
      })

      expect(() => service.activate(b)).toThrow("磁盘只读")
      expect(settings.getActiveCharacter()).toBe(a)
    })

    it("activate 刷新使用时间——列表排序的唯一写入点", () => {
      const { service, characters } = setup()
      const a = service.create("角色A")
      const b = service.create("角色B")
      // 抹平 create 写下的时间戳，让两者并列 → 退到创建顺序
      characters.touch(a, "2026-01-01T00:00:00.000Z")
      characters.touch(b, "2026-01-01T00:00:00.000Z")
      expect(characters.list().map((c) => c.id)).toEqual([a, b])

      service.activate(b)

      expect(characters.get(b)?.lastUsedAt).not.toBe("2026-01-01T00:00:00.000Z")
      expect(characters.list().map((c) => c.id)).toEqual([b, a])
    })

    it("deactivate 只清指针，不卸载 hook", () => {
      const { service, settings, claude } = setup()
      service.create("角色A")
      claude.uninstall.mockClear()

      service.deactivate()

      expect(settings.getActiveCharacter()).toBeNull()
      expect(claude.uninstall).not.toHaveBeenCalled()
    })
  })

  describe("remove", () => {
    it("删除使用中的角色 → 指针置空，不卸 hook、不自动顺延", () => {
      const { service, characters, settings, claude } = setup()
      const a = service.create("角色A")
      const b = service.create("角色B")
      claude.install.mockClear()
      claude.uninstall.mockClear()

      service.remove(a)

      expect(claude.install).not.toHaveBeenCalled()
      expect(claude.uninstall).not.toHaveBeenCalled()
      expect(settings.getActiveCharacter()).toBeNull()
      expect(characters.get(b)).not.toBeNull() // b 仍在库里，只是没被自动接手
    })

    it("删除最后一个角色 → 指针置空（不重建 hook、不卸载）", () => {
      const { service, settings, claude } = setup()
      const a = service.create("角色A")
      claude.install.mockClear()
      claude.uninstall.mockClear()

      service.remove(a)

      expect(claude.install).not.toHaveBeenCalled()
      expect(claude.uninstall).not.toHaveBeenCalled()
      expect(settings.getActiveCharacter()).toBeNull()
    })

    it("删除非激活角色：指针不动、不写 hook", () => {
      const { service, settings, claude } = setup()
      const a = service.create("角色A")
      const b = service.create("角色B")
      claude.install.mockClear()
      claude.uninstall.mockClear()

      service.remove(b)

      expect(settings.getActiveCharacter()).toBe(a)
      expect(claude.install).not.toHaveBeenCalled()
      expect(claude.uninstall).not.toHaveBeenCalled()
    })

    it("删除角色清空该角色的音色、发语音频率与发贴纸频率", () => {
      const { service, settings } = setup()
      const id = service.create("角色A")
      settings.setCharacterVoice(id, { entryId: "tts-1", voiceId: "v1" })
      settings.setCharacterVoiceFrequency(id, 80)
      settings.setCharacterStickerFrequency(id, "always")

      service.remove(id)

      expect(settings.getCharacterVoice(id)).toBeNull()
      expect(settings.getCharacterVoiceFrequency(id)).toBe(30)
      expect(settings.getCharacterStickerFrequency(id)).toBe("occasional")
    })
  })

  describe("copy", () => {
    it("复制角色时音色、发语音频率与发贴纸频率跟着走（本机行为；聊天音频在独立根，不复制）", () => {
      const { service, settings } = setup()
      const source = service.create("角色A")
      settings.setCharacterVoice(source, {
        entryId: "tts-1",
        voiceId: "v1",
        voiceLabel: "音色 1",
      })
      settings.setCharacterVoiceFrequency(source, 80)
      settings.setCharacterStickerFrequency(source, "frequent")

      const copied = service.copy(source)

      expect(settings.getCharacterVoice(copied)).toEqual({
        entryId: "tts-1",
        voiceId: "v1",
        voiceLabel: "音色 1",
      })
      expect(settings.getCharacterVoiceFrequency(copied)).toBe(80)
      expect(settings.getCharacterStickerFrequency(copied)).toBe("frequent")
    })
  })

  describe("hook 生命周期", () => {
    it("ensureHooks 只装指定 Agent，未注册适配器时跳过", () => {
      const { service, claude, codex } = setup()
      service.ensureHooks("codex")
      expect(codex.install).toHaveBeenCalledTimes(1)
      expect(claude.install).not.toHaveBeenCalled()

      const noAdapter = setup({ withAdapter: false }).service
      expect(() => noAdapter.ensureHooks("claude-code")).not.toThrow()
    })

    it("ensureHooks 透传适配器的非阻断 warnings", () => {
      const { service, claude } = setup()
      claude.install.mockReturnValue({ warnings: ["宿主未安装"] })

      expect(service.ensureHooks("claude-code")).toEqual(["宿主未安装"])
    })

    it("syncHooks 启动时无条件保证当前 Agent 的 hook（不要求有激活角色）", () => {
      const { service, settings, claude, codex } = setup()
      settings.setCurrentAgent("codex")
      claude.install.mockClear()
      codex.install.mockClear()

      service.syncHooks()

      expect(codex.install).toHaveBeenCalledTimes(1)
      expect(claude.install).not.toHaveBeenCalled()
    })

    it("syncHooks 失败只告警，不炸启动", () => {
      const { service, claude } = setup()
      claude.install.mockImplementation(() => {
        throw new Error("写不进")
      })
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

      expect(() => service.syncHooks()).not.toThrow()
      expect(warn).toHaveBeenCalled()
    })

    it("手动移除当前 Agent 的 hook：只卸不删指针，下次 ensure 会重装", () => {
      const { service, settings, claude } = setup()
      const id = service.create("角色A")
      claude.uninstall.mockClear()
      claude.install.mockClear()

      service.uninstallHooksForCurrentAgent()

      expect(claude.uninstall).toHaveBeenCalledTimes(1)
      expect(settings.getActiveCharacter()).toBe(id)

      // 不持久化：下次启动/切换时重装
      service.syncHooks()
      expect(claude.install).toHaveBeenCalledTimes(1)
    })

    it("手动移除失败原样抛出（IPC 层交给渲染进程 toast）", () => {
      const { service, claude } = setup()
      claude.uninstall.mockImplementation(() => {
        throw new Error("只读")
      })
      expect(() => service.uninstallHooksForCurrentAgent()).toThrow("只读")
    })
  })

  describe("未注册适配器的 Agent（防御：跳过文件写入）", () => {
    it("create/activate/deactivate/remove 全部跳过文件写入，DB/指针语义不变", () => {
      const { service, settings } = setup({ withAdapter: false })

      const a = service.create("角色A")
      expect(settings.getActiveCharacter()).toBe(a)

      const b = service.create("角色B")
      service.activate(b)
      expect(settings.getActiveCharacter()).toBe(b)

      service.deactivate()
      expect(settings.getActiveCharacter()).toBeNull()

      service.activate(a)
      service.remove(a)
      // 与有适配器时同一套指针语义：删掉使用中的角色 → 零激活态，不顺延给 b
      expect(settings.getActiveCharacter()).toBeNull()
    })
  })

  describe("其他", () => {
    it("copy 不抢激活、不写 hook", () => {
      const { service, settings, claude } = setup()
      const a = service.create("角色A")
      claude.install.mockClear()

      service.copy(a)

      expect(settings.getActiveCharacter()).toBe(a)
      expect(claude.install).not.toHaveBeenCalled()
    })

    it("对不存在的角色操作抛错", () => {
      const { service } = setup()
      expect(() => service.remove(9999)).toThrow("角色不存在")
      expect(() => service.rename(9999, "x")).toThrow("角色不存在")
    })
  })
})
