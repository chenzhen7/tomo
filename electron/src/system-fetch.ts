import { net } from "electron"

import type { FetchLike } from "./chat/provider/types"

/**
 * 主进程出网统一入口。
 *
 * Node 的 fetch 走 Node HTTP 栈，**不读系统代理**；net.fetch 走 Chromium 网络栈，
 * 与浏览器一致地跟随操作系统的代理设置（Clash / V2RayN 的「系统代理」开关）。
 * 因此模型与 TTS 请求都经由这里注入，而不是直接用全局 fetch。
 *
 * 仅可在 app ready 之后调用。localhost / 127.0.0.1 由 Chromium 隐式绕过，
 * 本机 Ollama 不会被打到代理上。
 */
export const systemFetch: FetchLike = (input, init) =>
  net.fetch(input instanceof URL ? input.href : input, init)
