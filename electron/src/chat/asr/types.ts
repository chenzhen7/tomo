/**
 * 实时识别（ASR）适配器接口：一次「用户说完的话」= 一轮 Utterance。
 * 通话的打断与说完由本地 VAD 判定，所以识别只需处理「音频流进 → partial/最终文本出」，
 * 不依赖任何一家的服务端 VAD 语义。
 */

import type { AsrVendorId, ResolvedAsrConfig } from "../../../../src/shared/call"

export type AsrErrorCode =
  | "auth"
  | "network"
  | "timeout"
  | "bad_response"
  | "server"
  | "cancelled"
  | "unknown"

export class AsrError extends Error {
  readonly code: AsrErrorCode

  constructor(code: AsrErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "AsrError"
    this.code = code
  }
}

export interface AsrSessionCallbacks {
  /** 本轮实时文本（可能被后续结果替换） */
  onPartial: (text: string) => void
  /** 本轮最终文本；每轮只会回调一次 */
  onFinal: (text: string) => void
  /** 连接/识别失败；回调后本轮作废，不会再收到 final */
  onError: (error: AsrError) => void
}

/** 一轮识别的句柄；`push` 在连接就绪前会缓冲，不会丢音频 */
export interface AsrUtterance {
  push: (pcm: Buffer) => void
  /** 标记本轮说完：发送最后一包并等待最终结果 */
  finish: () => void
  /** 用户挂断/出错：立即断开，不产生 final */
  cancel: () => void
}

export interface AsrAdapter {
  readonly vendor: AsrVendorId
  /** 开始一轮识别；返回句柄后立刻可 push（内部按顺序缓冲） */
  start: (config: ResolvedAsrConfig, callbacks: AsrSessionCallbacks) => AsrUtterance
}
