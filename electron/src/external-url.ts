import { shell } from "electron"

/**
 * 窗口里的外链统一交给系统浏览器。
 * `shell.openExternal` 不能接收任意协议，所以只放行 http(s)。
 */
export function openExternalHttpUrl(url: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    // 只是校验候选串：不合法就不打开，不是吞运行时异常
    return
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return
  void shell.openExternal(url).catch((e) => {
    console.error("[tomo] 打开外链失败：", e)
  })
}
