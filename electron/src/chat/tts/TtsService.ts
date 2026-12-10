/**
 * 聊天语音合成：每轮骰子、全局串行队列、原子落盘、生命周期取消。
 *
 * 队列任务不绑定聊天生成的 AbortController：用户停止生成后，已定稿段的语音仍可完成；
 * 只有删消息/会话/角色与应用退出会中止。
 */

import { VOICE_MAX_SECONDS } from "../../../../src/shared/tts"
import type { ChatAudioStore } from "./ChatAudioStore"
import { TtsError, toTtsError } from "./errors"
import { isMp3, mp3DurationMs } from "./mp3"
import type { TtsRegistry } from "./TtsRegistry"
import type { TtsSettingsService } from "./TtsSettingsService"
import type { VoiceJob, VoiceRound } from "./types"

interface TtsServiceDeps {
  settings: TtsSettingsService
  registry: TtsRegistry
  audio: ChatAudioStore
  /** 一段语音成功挂回消息后回调（首次语音里程碑）；proactive 轮次由调用方跳过计分 */
  onVoice?: (characterId: number, proactive: boolean) => void
}

export class TtsService {
  private readonly settings: TtsSettingsService
  private readonly registry: TtsRegistry
  private readonly audio: ChatAudioStore
  private readonly onVoice:
    | ((characterId: number, proactive: boolean) => void)
    | undefined
  private queue: VoiceJob[] = []
  private active: VoiceJob | null = null
  private activeController: AbortController | null = null
  private shuttingDown = false

  constructor(deps: TtsServiceDeps) {
    this.settings = deps.settings
    this.registry = deps.registry
    this.audio = deps.audio
    this.onVoice = deps.onVoice
  }

  /**
   * 建 run 时冻结本轮是否发语音：本角色概率大于 0 + 条目/角色音色/Key 齐全，再掷一次骰子。
   * 配置损坏只告警并让本轮不出语音，不能阻断文字聊天。
   */
  prepareRound(
    characterId: number,
    random: () => number,
  ): VoiceRound | null {
    try {
      const frequency = this.settings.frequency(characterId)
      if (frequency <= 0) return null
      const resolved = this.settings.resolveVoice(characterId)
      if (!resolved) return null
      if (!resolved.apiKey) {
        console.warn(
          "[chat-tts] 角色音色引用的语音模型缺少 API Key，本轮不发语音",
        )
        return null
      }
      if (random() * 100 >= frequency) return null
      return {
        entryId: resolved.entry.id,
        voiceId: resolved.voice.voiceId,
        model: resolved.entry.model,
      }
    } catch (err) {
      console.warn("[chat-tts] 读取语音配置失败，本轮不发语音：", err)
      return null
    }
  }

  enqueue(job: VoiceJob): void {
    if (this.shuttingDown) return
    this.queue.push(job)
    this.drain()
  }

  removeMessage(characterId: number, sessionId: number, messageId: number): void {
    this.cancelWhere(
      (job) =>
        job.characterId === characterId &&
        job.sessionId === sessionId &&
        job.messageId === messageId,
    )
    this.audio.removeMessage(characterId, sessionId, messageId)
  }

  removeSession(characterId: number, sessionId: number): void {
    this.cancelWhere(
      (job) =>
        job.characterId === characterId && job.sessionId === sessionId,
    )
    this.audio.removeSession(characterId, sessionId)
  }

  removeCharacter(characterId: number): void {
    this.cancelWhere((job) => job.characterId === characterId)
    this.audio.removeCharacter(characterId)
  }

  shutdown(): void {
    this.shuttingDown = true
    this.queue = []
    this.activeController?.abort()
  }

  private cancelWhere(predicate: (job: VoiceJob) => boolean): void {
    this.queue = this.queue.filter((job) => !predicate(job))
    if (this.active && predicate(this.active)) {
      this.activeController?.abort()
    }
  }

  private drain(): void {
    if (this.shuttingDown || this.active) return
    const job = this.queue.shift()
    if (!job) return
    this.active = job
    const controller = new AbortController()
    this.activeController = controller
    void this.run(job, controller.signal).finally(() => {
      if (this.active === job) this.active = null
      if (this.activeController === controller) this.activeController = null
      this.drain()
    })
  }

  private async run(job: VoiceJob, signal: AbortSignal): Promise<void> {
    let apiKey: string | null = null
    try {
      const resolved = this.settings.resolveEntry(job.round.entryId)
      apiKey = resolved?.apiKey ?? null
      if (!resolved || !apiKey) {
        throw new TtsError("auth", "语音模型缺少 API Key")
      }
      const result = await this.registry.synthesize(
        resolved.entry,
        apiKey,
        job.round.voiceId,
        job.text,
        signal,
      )
      if (result.bytes.length === 0 || !isMp3(result.bytes)) {
        throw new TtsError("invalid_audio", "服务商返回的不是有效 MP3")
      }
      // 统计需要真实时长；两家服务商都不返回，统一本地解析。解析不出保持 undefined
      const durationMs = mp3DurationMs(result.bytes) ?? undefined
      if (
        durationMs !== undefined &&
        durationMs > VOICE_MAX_SECONDS * 1000
      ) {
        job.onSkip?.(`音频超过 ${VOICE_MAX_SECONDS} 秒`)
        return
      }

      const written = await this.audio.write(
        {
          characterId: job.characterId,
          sessionId: job.sessionId,
          messageId: job.messageId,
        },
        result.bytes,
      )
      try {
        job.onDone({ file: written.file, durationMs })
      } catch (err) {
        // 消息在落盘后被删：不要把孤儿文件留下
        this.audio.removeFile(written.file)
        console.error("[chat-tts] 挂载语音到消息失败：", err)
        return
      }
      console.info(
        `[chat-tts] 合成成功（entry=${job.round.entryId}，model=${resolved.entry.model}，` +
          `voice=${job.round.voiceId}，message=${job.messageId}，segment=${job.segmentId}，` +
          `bytes=${result.bytes.length}，durationMs=${durationMs ?? "unknown"}）`,
      )
      try {
        this.onVoice?.(job.characterId, job.proactive === true)
      } catch (err) {
        // 亲密度失败不影响已落盘的语音
        console.error("[chat-tts] 亲密度计分失败：", err)
      }
    } catch (err) {
      const error = toTtsError(err, signal, apiKey)
      if (error.code === "cancelled") return
      console.warn(
        `[chat-tts] 合成失败（entry=${job.round.entryId}，voice=${job.round.voiceId}，` +
          `message=${job.messageId}，segment=${job.segmentId}，textLength=${job.text.length}）：` +
          `${error.code} ${error.message}`,
      )
      try {
        job.onError(error, job.segmentId)
      } catch (callbackError) {
        console.error("[chat-tts] 失败回调异常：", callbackError)
      }
    }
  }
}
