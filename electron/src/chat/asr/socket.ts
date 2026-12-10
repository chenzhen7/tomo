/** WebSocket 连接建立与握手错误归一：两家的鉴权都发生在握手阶段。 */

import WebSocket from "ws"

import { AsrError } from "./types"

const CONNECT_TIMEOUT_MS = 8_000

export function openAsrSocket(
  endpoint: string,
  headers: Record<string, string>,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(endpoint, {
      headers,
      handshakeTimeout: CONNECT_TIMEOUT_MS,
    })

    const cleanup = () => {
      ws.removeListener("open", onOpen)
      ws.removeListener("error", onError)
      ws.removeListener("unexpected-response", onUnexpected)
    }
    const onOpen = () => {
      cleanup()
      resolve(ws)
    }
    const onError = (err: Error) => {
      cleanup()
      ws.terminate()
      reject(
        new AsrError("network", `无法连接识别服务：${err.message}`, { cause: err }),
      )
    }
    const onUnexpected = (
      _request: unknown,
      response: { statusCode?: number },
    ) => {
      cleanup()
      ws.terminate()
      const status = response.statusCode ?? 0
      reject(
        new AsrError(
          status === 401 || status === 403 ? "auth" : "network",
          status === 401 || status === 403
            ? "识别服务鉴权失败，请检查 API Key"
            : `识别服务拒绝连接（HTTP ${status}）`,
        ),
      )
    }

    ws.once("open", onOpen)
    ws.once("error", onError)
    ws.once("unexpected-response", onUnexpected)
  })
}
