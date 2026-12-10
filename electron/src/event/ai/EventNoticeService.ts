/**
 * 事件通知生成链路：事件语义 → 人格提示 → 模型一句话 → TTS → 落盘 → 交付。
 *
 * 只负责「生成出可播放的音频」，播放由 EventProcessor 借用 AudioPlayer 完成——
 * 播放占用/冷却/队列的状态都在门控层，服务不复制一份。
 *
 * 失败一律不发声、不回退固定音频；不写 `event_notices`、不留音频文件
 * （`docs/tomo3.1-事件通知AI化实施计划.md` §4）。
 */

import type { AffinityStage } from "../../../../src/shared/affinity"
import { isBindable } from "../../../../src/shared/events"
import { thinkingCapabilityFor, thinkingRequestFor } from "../../../../src/shared/models"
import type { EventAiFailureStage } from "../../../../src/shared/event-ai"
import type { ChatModelConfig } from "../../../../src/shared/providers"
import type { HookEnvelope } from "../../../../src/shared/types"
import { voiceTextEligibility } from "../../../../src/shared/tts"
import type { ModelSettingsService } from "../../chat/ModelSettingsService"
import type { ProviderRegistry, ProviderStreamRequest } from "../../chat/provider/ProviderRegistry"
import type { TtsRegistry } from "../../chat/tts/TtsRegistry"
import type { TtsSettingsService } from "../../chat/tts/TtsSettingsService"
import { toTtsError } from "../../chat/tts/errors"
import { isMp3 } from "../../chat/tts/mp3"
import type { CharacterRepository } from "../../database/repository/CharacterRepository"
import type { EventNoticeRepository } from "../../database/repository/EventNoticeRepository"
import type { SettingsRepository } from "../../database/repository/SettingsRepository"
import type { EventAudioStore, WrittenEventAudio } from "./EventAudioStore"
import { buildEventPrompt, type EventPrompt } from "./prompt"
import { renderEventMessage } from "./sanitize"
import type { EventNoticeResult } from "./types"

/** 事件模型调用只兜「挂死」：15 秒传输超时；无产品层总死线 */
export const EVENT_MODEL_TIMEOUT_MS = 15_000
/** 事件会话窗口：最近 ≤20 轮 **且** ≤3 小时 */
export const EVENT_NOTICE_WINDOW_MS = 3 * 60 * 60 * 1000
export const EVENT_NOTICE_WINDOW_ROUNDS = 20

interface EventNoticeServiceDeps {
  notices: Pick<EventNoticeRepository, "add" | "listWindow" | "prune" | "clear">
  audio: Pick<EventAudioStore, "write" | "url" | "removeFile" | "removeCharacter">
  characters: Pick<CharacterRepository, "getPersona">
  settings: Pick<SettingsRepository, "getActiveCharacter" | "getCharacterEventAi">
  models: Pick<ModelSettingsService, "resolveEventModel">
  providers: Pick<ProviderRegistry, "stream">
  voices: Pick<TtsSettingsService, "resolveVoice">
  tts: Pick<TtsRegistry, "synthesize">
  /** 当前关系阶段；事件台词与聊天保持同一份口径 */
  affinityStage: (characterId: number) => AffinityStage
  /** 事件语音成功落库后回调（首次听见声音的里程碑两处入口都算） */
  onVoice?: (characterId: number) => void
  now?: () => Date
  timeoutMs?: number
  /** 本地开发用：拿到最终完整提示词（system + 事件线窗口 + 本轮事件），由装配层决定是否开 */
  logPrompt?: (prompt: EventPrompt) => void
}

class EventModelCallError extends Error {
  readonly stage: Extract<EventAiFailureStage, "model" | "timeout">

  constructor(
    stage: Extract<EventAiFailureStage, "model" | "timeout">,
    message: string,
  ) {
    super(message)
    this.name = "EventModelCallError"
    this.stage = stage
  }
}

export class EventNoticeService {
  private readonly notices: EventNoticeServiceDeps["notices"]
  private readonly audio: EventNoticeServiceDeps["audio"]
  private readonly characters: EventNoticeServiceDeps["characters"]
  private readonly settings: EventNoticeServiceDeps["settings"]
  private readonly models: EventNoticeServiceDeps["models"]
  private readonly providers: EventNoticeServiceDeps["providers"]
  private readonly voices: EventNoticeServiceDeps["voices"]
  private readonly tts: EventNoticeServiceDeps["tts"]
  private readonly affinityStage: EventNoticeServiceDeps["affinityStage"]
  private readonly onVoice: ((characterId: number) => void) | undefined
  private readonly now: () => Date
  private readonly timeoutMs: number
  private readonly logPrompt: ((prompt: EventPrompt) => void) | undefined

  /** 单条在途；生成期间门控层视为 busy */
  private busy = false
  /** 事件线代数：切角色/清空时递增，迟到任务据此丢弃 */
  private readonly epochs = new Map<number, number>()

  constructor(deps: EventNoticeServiceDeps) {
    this.notices = deps.notices
    this.audio = deps.audio
    this.characters = deps.characters
    this.settings = deps.settings
    this.models = deps.models
    this.providers = deps.providers
    this.voices = deps.voices
    this.tts = deps.tts
    this.affinityStage = deps.affinityStage
    this.onVoice = deps.onVoice
    this.now = deps.now ?? (() => new Date())
    this.timeoutMs = deps.timeoutMs ?? EVENT_MODEL_TIMEOUT_MS
    this.logPrompt = deps.logPrompt
  }

  isBusy(): boolean {
    return this.busy
  }

  /**
   * 生成一条通知。调用方已在门控层确认「当前角色 + 开关开启 + 事件可绑语音」；
   * 这里仍重新读一遍，因为等待队列/模型期间配置可能已经变了。
   */
  async generate(env: HookEnvelope): Promise<EventNoticeResult> {
    if (this.busy) return fail("discarded", "已有事件通知在生成")
    this.busy = true
    try {
      return await this.run(env)
    } catch (err) {
      // generate 不应向外抛：门控层只认结果。未归类的异常按存储失败处理并保留原文
      return fail("storage", messageOf(err))
    } finally {
      this.busy = false
    }
  }

  /** 切角色 / 删除角色：递增代数、清空事件线并删掉该角色的全部派生音频 */
  clear(characterId: number): void {
    this.epochs.set(characterId, this.epochOf(characterId) + 1)
    try {
      this.notices.clear(characterId)
    } catch (err) {
      console.warn(`[event-ai] 清空角色 ${characterId} 的事件线失败：`, err)
    }
    this.audio.removeCharacter(characterId)
  }

  private async run(env: HookEnvelope): Promise<EventNoticeResult> {
    // 门控层只会为 8 个可绑语音事件调用；这里再守一次，落库的 event 字段才有类型依据
    if (!isBindable(env.event)) {
      return fail("discarded", `事件不可绑语音：${env.event}`)
    }
    const characterId = this.settings.getActiveCharacter()
    if (characterId === null) return fail("discarded", "没有激活角色")
    if (!this.settings.getCharacterEventAi(characterId)) {
      return fail("discarded", "AI 模式已关闭")
    }
    const epoch = this.epochOf(characterId)

    const voice = this.voices.resolveVoice(characterId)
    if (!voice) return fail("config", "角色音色或语音模型不可用")
    if (!voice.apiKey) return fail("config", "语音模型缺少 API Key")
    const model = this.models.resolveEventModel()
    if (!model) return fail("config", "尚未配置事件语音模型")

    const now = this.now()
    const since = new Date(now.getTime() - EVENT_NOTICE_WINDOW_MS).toISOString()
    const requestText = renderEventMessage(env, now)
    const history = this.notices.listWindow(
      characterId,
      since,
      EVENT_NOTICE_WINDOW_ROUNDS,
    )
    const prompt = buildEventPrompt({
      persona: this.characters.getPersona(characterId),
      relationshipStage: this.affinityStage(characterId),
      history,
      eventMessage: requestText,
    })
    this.logPrompt?.(prompt)

    let text: string
    try {
      text = await this.callModel(model.config, prompt)
    } catch (err) {
      const stage =
        err instanceof EventModelCallError ? err.stage : ("model" as const)
      return fail(stage, messageOf(err))
    }

    if (!this.stillValid(characterId, epoch)) {
      return fail("discarded", "生成期间事件线已失效")
    }

    const reply = text.trim()
    const eligibility = voiceTextEligibility(reply)
    if (!eligibility.ok) {
      return fail(
        "eligibility",
        `生成文本不合格（${eligibility.reason}）：${reply.slice(0, 40)}`,
      )
    }

    let bytes: Uint8Array
    try {
      const result = await this.tts.synthesize(
        voice.entry,
        voice.apiKey,
        voice.voice.voiceId,
        reply,
      )
      bytes = result.bytes
    } catch (err) {
      return fail("tts", messageOf(toTtsError(err, undefined, voice.apiKey)))
    }
    if (bytes.length === 0 || !isMp3(bytes)) {
      return fail("tts", "语音服务返回的不是有效 MP3")
    }

    // 播放前最后一次校验：切角色/关开关/清空事件线都可能在合成期间发生
    if (!this.stillValid(characterId, epoch)) {
      return fail("discarded", "合成期间事件线已失效")
    }

    let written: WrittenEventAudio | null = null
    try {
      written = await this.audio.write(characterId, bytes)
      this.notices.add({
        characterId,
        event: env.event,
        requestText,
        responseText: reply,
        audioFile: written.file,
      })
    } catch (err) {
      if (written) this.audio.removeFile(written.file)
      return fail("storage", messageOf(err))
    }

    // 亲密度：事件语音也算「听见她说话」；失败不影响已落库的通知
    try {
      this.onVoice?.(characterId)
    } catch (err) {
      console.warn(`[event-ai] 角色 ${characterId} 亲密度计分失败：`, err)
    }

    // 修剪是派生数据清理：失败不能让已经成功的这条通知变成失败
    try {
      const removed = this.notices.prune(
        characterId,
        since,
        EVENT_NOTICE_WINDOW_ROUNDS,
      )
      for (const row of removed) this.audio.removeFile(row.audioFile)
    } catch (err) {
      console.warn(
        `[event-ai] 修剪角色 ${characterId} 的事件线失败（本次通知已落库）：`,
        err,
      )
    }

    return { ok: true, url: this.audio.url(written.file), text: reply }
  }

  private async callModel(
    config: ChatModelConfig,
    prompt: EventPrompt,
  ): Promise<string> {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.timeoutMs)

    try {
      const thinking = thinkingRequestFor(
        null,
        thinkingCapabilityFor(config.model, config.vendor),
        "aux",
      )
      const request: ProviderStreamRequest = {
        model: config.model,
        system: prompt.system,
        messages: prompt.messages,
        contextWindow: config.contextWindow,
        // 辅助调用不指定输出上限，能关思考的模型显式关
        ...(thinking ? { thinking } : {}),
        signal: controller.signal,
      }

      let text = ""
      for await (const event of this.providers.stream(config.providerId, request)) {
        if (event.type === "text") {
          text += event.text
          continue
        }
        if (event.type === "error") {
          throw timedOut
            ? this.timeoutError()
            : new EventModelCallError("model", event.message)
        }
        if (event.type === "done") break
      }
      if (timedOut) throw this.timeoutError()
      return text
    } catch (err) {
      if (timedOut) throw this.timeoutError()
      if (err instanceof EventModelCallError) throw err
      throw new EventModelCallError("model", messageOf(err))
    } finally {
      clearTimeout(timer)
    }
  }

  private timeoutError(): EventModelCallError {
    return new EventModelCallError(
      "timeout",
      `事件模型调用超时（${this.timeoutMs / 1000}s）`,
    )
  }

  /** 交付校验：仍是当前角色 + 开关仍开 + 事件线没被清空 */
  private stillValid(characterId: number, epoch: number): boolean {
    return (
      this.settings.getActiveCharacter() === characterId &&
      this.settings.getCharacterEventAi(characterId) &&
      this.epochOf(characterId) === epoch
    )
  }

  private epochOf(characterId: number): number {
    return this.epochs.get(characterId) ?? 0
  }
}

function fail(
  stage: EventAiFailureStage,
  message: string,
): EventNoticeResult {
  return { ok: false, stage, message }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
