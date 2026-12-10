import { describe, expect, it } from "vitest"

import type { ChatStreamPush } from "../../../src/shared/chat"
import type { ChatModelConfig } from "../../../src/shared/providers"
import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import {
  MessageRepository,
  type MessageRow,
} from "../database/repository/MessageRepository"
import { SessionRepository } from "../database/repository/SessionRepository"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import type { ChatStreamEvent } from "./provider/types"
import type { ProviderStreamRequest } from "./provider/ProviderRegistry"
import { SummaryService } from "./SummaryService"
import { TokenEstimator } from "./TokenEstimator"

const MODEL: ChatModelConfig = {
  providerId: "p1",
  vendor: "custom",
  model: "m1",
  maxTokens: 800,
  contextWindow: 8192,
}

type StreamFn = (
  request: ProviderStreamRequest,
  call: number,
) => AsyncIterable<ChatStreamEvent>

function textStream(text: string): StreamFn {
  return async function* () {
    yield { type: "text", text }
    yield { type: "done" }
  }
}

function setup(stream?: StreamFn) {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const sessions = new SessionRepository(db)
  const messages = new MessageRepository(db)
  const settings = new SettingsRepository(db)
  const characterId = characters.create("角色A")
  const sessionId = sessions.create(characterId, "会话")

  const requests: ProviderStreamRequest[] = []
  const events: ChatStreamPush[] = []
  let call = 0
  const service = new SummaryService({
    sessions,
    messages,
    settings,
    models: { resolveSummaryModelConfig: () => MODEL },
    providers: {
      stream: (_providerId, request) => {
        requests.push(request)
        call++
        return (stream ?? textStream("摘要"))(request, call)
      },
    },
    estimator: new TokenEstimator(settings),
    emit: (event) => events.push(event),
    now: () => new Date("2026-10-27T00:00:00.000Z"),
  })

  return {
    db,
    sessions,
    messages,
    settings,
    sessionId,
    requests,
    events,
    service,
  }
}

function addMessages(
  messages: MessageRepository,
  sessionId: number,
  count: number,
  prefix = "消息",
  options: { empty?: (index: number) => boolean } = {},
): MessageRow[] {
  const rows: MessageRow[] = []
  for (let i = 0; i < count; i++) {
    const id = messages.create(
      sessionId,
      i % 2 === 0 ? "user" : "assistant",
      "complete",
      { content: options.empty?.(i) ? "" : `${prefix}${i}` },
      { createdAt: "2026-10-27T00:00:00.000Z" },
    )
    rows.push(messages.get(id)!)
  }
  return rows
}

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error("等待后台摘要超时")
}

/** 需求远超容量：必然越过默认 80% 阈值 */
const ABOVE_THRESHOLD = [100, 100] as const

describe("SummaryService", () => {
  it("需求低于阈值不触发", async () => {
    const { service, messages, sessionId } = setup()
    addMessages(messages, sessionId, 20)
    service.afterTurn(sessionId, 79, 100)
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(service.isRunning(sessionId)).toBe(false)
    expect(service.view(sessionId).summary).toBeNull()
  })

  it("达到阈值且候选存在：摘要写到第一条保留消息上", async () => {
    const { service, messages, sessionId, requests } = setup(
      textStream("第一段摘要"),
    )
    const rows = addMessages(messages, sessionId, 20)
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.view(sessionId).summary !== null)

    const view = service.view(sessionId)
    expect(view.summary).toMatchObject({
      text: "第一段摘要",
      model: "p1/m1",
      updatedAt: "2026-10-27T00:00:00.000Z",
    })
    // 最近 10 条保留：书签是第 11 条
    expect(view.anchorMessageId).toBe(rows[10].id)
    expect(view.anchorSeq).toBe(rows[10].seq)
    expect(view.coveredCount).toBe(10)
    expect(requests[0].messages[0].content).toContain("【历史记忆摘要】：\n（无）")
    expect(requests[0].messages[0].content).toContain("用户：消息0")
    expect(requests[0].messages[0].content).not.toContain("消息10")
  })

  it("未摘要消息不够 N 条时不触发", async () => {
    const { service, messages, sessionId } = setup()
    addMessages(messages, sessionId, 10)
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(service.view(sessionId).summary).toBeNull()
  })

  it("空占位计入 N，但不进摘要输入", async () => {
    const { service, messages, sessionId, requests } = setup()
    const rows = addMessages(messages, sessionId, 20, "消息", {
      empty: (index) => index === 3,
    })
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.view(sessionId).summary !== null)

    expect(service.view(sessionId).anchorMessageId).toBe(rows[10].id)
    expect(requests[0].messages[0].content).not.toContain("消息3")
    expect(requests[0].messages[0].content).toContain("消息4")
  })

  it("增量输入 = 旧摘要 + 书签之后的新候选", async () => {
    const { service, messages, sessionId, requests } = setup()
    addMessages(messages, sessionId, 20, "旧")
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.view(sessionId).summary !== null)

    addMessages(messages, sessionId, 10, "新")
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.view(sessionId).summary?.text === "摘要")

    expect(requests.length).toBeGreaterThanOrEqual(2)
    const second = requests[requests.length - 1].messages[0].content
    expect(second).toContain("【历史记忆摘要】：\n摘要")
    // 第二批候选从旧书签（第 11 条）开始，不含最早那批
    expect(second).toContain("用户：旧10")
    expect(second).not.toContain("旧0")
  })

  it("立即摘要忽略阈值；没有候选时报错", async () => {
    const { service, messages, sessionId } = setup()
    addMessages(messages, sessionId, 20)

    await expect(service.absorb(sessionId)).resolves.toMatchObject({
      summary: { text: "摘要" },
    })

    await expect(service.absorb(sessionId)).rejects.toThrow(
      "没有需要摘要的新消息",
    )
  })

  it("重建重算书签之前全部消息，书签不动", async () => {
    const { service, messages, sessionId, requests } = setup()
    addMessages(messages, sessionId, 20, "旧")
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.view(sessionId).summary !== null)
    const anchorId = service.view(sessionId).anchorMessageId

    const view = await service.rebuild(sessionId)

    expect(view.anchorMessageId).toBe(anchorId)
    expect(requests.length).toBe(2)
    expect(requests[1].messages[0].content).toContain("【历史记忆摘要】：\n（无）")
    expect(requests[1].messages[0].content).toContain("旧0")
  })

  it("没有摘要时不能重建", async () => {
    const { service, messages, sessionId } = setup()
    addMessages(messages, sessionId, 20)
    await expect(service.rebuild(sessionId)).rejects.toThrow("还没有可重建的摘要")
  })

  it("运行中手动动作报错", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const stream: StreamFn = async function* () {
      await gate
      yield { type: "text", text: "摘要" }
      yield { type: "done" }
    }
    const { service, messages, sessionId } = setup(stream)
    addMessages(messages, sessionId, 20)
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.isRunning(sessionId))

    await expect(service.absorb(sessionId)).rejects.toThrow("摘要正在生成")
    await expect(service.rebuild(sessionId)).rejects.toThrow("摘要正在生成")

    release()
    await waitFor(() => !service.isRunning(sessionId))
  })

  it("运行中再次达到阈值会排队，当前任务成功后重算", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const stream: StreamFn = async function* (_request, call) {
      if (call === 1) await gate
      yield { type: "text", text: `摘要${call}` }
      yield { type: "done" }
    }
    const { service, messages, sessionId } = setup(stream)
    addMessages(messages, sessionId, 20, "旧")
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.isRunning(sessionId))

    addMessages(messages, sessionId, 10, "新")
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    expect(service.view(sessionId).pending).toBe(true)

    release()
    await waitFor(() => !service.isRunning(sessionId) && !service.view(sessionId).pending)
    expect(service.view(sessionId).summary?.text).toMatch(/摘要/)
    expect(service.view(sessionId).anchorSeq).toBe(21)
  })

  it("任务期间候选被删：结果作废，书签不动", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const stream: StreamFn = async function* () {
      await gate
      yield { type: "text", text: "摘要" }
      yield { type: "done" }
    }
    const { service, messages, sessionId } = setup(stream)
    const rows = addMessages(messages, sessionId, 20)
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.isRunning(sessionId))

    messages.remove(rows[0].id)
    service.noteMessagesDeleted(sessionId, [rows[0].id])
    release()
    await waitFor(() => !service.isRunning(sessionId))

    expect(service.view(sessionId).summary).toBeNull()
  })

  it("失败写 summaryError、保留旧摘要；成功后清空", async () => {
    let fail = false
    const stream: StreamFn = async function* () {
      if (fail) {
        yield { type: "error", code: "server", message: "摘要服务挂了" }
        return
      }
      yield { type: "text", text: "旧摘要" }
      yield { type: "done" }
    }
    const { service, messages, sessionId } = setup(stream)
    addMessages(messages, sessionId, 20, "旧")
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.view(sessionId).summary !== null)

    fail = true
    addMessages(messages, sessionId, 10, "新")
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.view(sessionId).error !== null)

    expect(service.view(sessionId).summary?.text).toBe("旧摘要")
    expect(service.view(sessionId).error).toBe("摘要服务挂了")

    fail = false
    service.afterTurn(sessionId, ...ABOVE_THRESHOLD)
    await waitFor(() => service.view(sessionId).error === null)
  })

  it("编辑摘要正文；空文本清除摘要", async () => {
    const { service, messages, sessionId } = setup()
    addMessages(messages, sessionId, 20)
    await service.absorb(sessionId)

    expect(service.edit(sessionId, " 改过的摘要 ").summary?.text).toBe(
      "改过的摘要",
    )
    const cleared = service.edit(sessionId, "   ")
    expect(cleared.summary).toBeNull()
    expect(cleared.anchorMessageId).toBeNull()
  })

  it("书签消息被删：摘要消失，之前的消息重新变未摘要", async () => {
    const { service, messages, sessionId } = setup()
    const rows = addMessages(messages, sessionId, 20)
    await service.absorb(sessionId)
    const anchorId = service.view(sessionId).anchorMessageId!

    messages.remove(anchorId)
    service.noteMessagesDeleted(sessionId, [anchorId])

    expect(service.view(sessionId).summary).toBeNull()
    expect(service.view(sessionId).anchorMessageId).toBeNull()
    expect(service.view(sessionId).coveredCount).toBe(0)
    expect(rows.length).toBe(20)
  })
})
