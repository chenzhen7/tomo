import * as React from "react"

import { splitLinks } from "./linkify"

/**
 * 气泡正文：纯文本，不渲染 Markdown。
 * 内部换行原样保留（与微信/QQ 一致）；首尾空白不显示，避免流式首帧顶出一行空白。
 * 裸 http(s) URL 变成链接；真正打开由 ChatWindow 的 setWindowOpenHandler 交给系统浏览器。
 */
export function PlainText({ text }: { text: string }) {
  const parts = React.useMemo(() => splitLinks(text.trim()), [text])
  return (
    <div className="whitespace-pre-wrap leading-relaxed break-words">
      {parts.map((part, index) =>
        part.kind === "link" ? (
          <a
            key={index}
            href={part.href}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
          >
            {part.text}
          </a>
        ) : (
          <React.Fragment key={index}>{part.text}</React.Fragment>
        ),
      )}
    </div>
  )
}
