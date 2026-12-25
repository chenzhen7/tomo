/**
 * 快速聊天输入窗：胶囊输入框 + 发送键。
 * 窗口位置/高度/显示由主进程负责，这里只做输入交互（IME、Enter/Esc、
 * 自动增高）、发送键状态与草稿同步。
 */
import "./quick-chat.css"

import {
  QUICK_CHAT_LINE_HEIGHT,
  QUICK_CHAT_MAX_LINES,
  QUICK_CHAT_MIN_LINES,
  quickChatHeightForLines,
} from "@/shared/quick-chat"

const card = document.getElementById("card") as HTMLDivElement
const input = document.getElementById("input") as HTMLTextAreaElement
const sendButton = document.getElementById("send") as HTMLButtonElement

const BUSY_PLACEHOLDER = "正在回复上一条…"

let readOnly = false
let idlePlaceholder = ""
let lastHeight = 0
let draftTimer: number | null = null

function sendResize(height: number) {
  if (height === lastHeight) return
  lastHeight = height
  window.tomoQuickChat?.resize(height)
}

function scheduleDraftSync(value: string) {
  if (draftTimer !== null) window.clearTimeout(draftTimer)
  draftTimer = window.setTimeout(() => {
    draftTimer = null
    window.tomoQuickChat?.setDraft(value)
  }, 150)
}

function flushDraftSync() {
  if (draftTimer === null) return
  window.clearTimeout(draftTimer)
  draftTimer = null
  window.tomoQuickChat?.setDraft(input.value)
}

/** 按内容行数把输入框与窗口一起撑到 1–4 行 */
function fit() {
  input.style.height = `${QUICK_CHAT_LINE_HEIGHT}px`
  const lines = Math.min(
    QUICK_CHAT_MAX_LINES,
    Math.max(
      QUICK_CHAT_MIN_LINES,
      Math.ceil(input.scrollHeight / QUICK_CHAT_LINE_HEIGHT)
    )
  )
  input.style.height = `${lines * QUICK_CHAT_LINE_HEIGHT}px`
  // 多行时发送键贴住最后一行，圆角从胶囊收成卡片
  card.classList.toggle("multiline", lines > 1)
  sendResize(quickChatHeightForLines(lines))
}

/** 发送键只在有内容且可输入时点亮 */
function syncSend() {
  sendButton.disabled = readOnly || input.value.trim().length === 0
}

function applyReadOnly(next: boolean) {
  readOnly = next
  // 用 readOnly 而不是 disabled：禁用后输入框收不到键盘事件，Esc 就关不掉窗口了
  input.readOnly = next
  input.placeholder = next ? BUSY_PLACEHOLDER : idlePlaceholder
  card.classList.toggle("busy", next)
  syncSend()
  input.focus()
  input.setSelectionRange(input.value.length, input.value.length)
}

function send() {
  const text = input.value.trim()
  // 空内容不关窗：用户可能只是误触 Enter
  if (!text || readOnly) return
  if (draftTimer !== null) {
    window.clearTimeout(draftTimer)
    draftTimer = null
  }
  window.tomoQuickChat?.send(text)
}

window.tomoQuickChat?.onOpen((state) => {
  idlePlaceholder = `和 ${state.characterName} 说点什么…`
  input.value = state.draft
  applyReadOnly(state.readOnly)
  // value 写入后排版还没完成，下一帧再量 scrollHeight
  requestAnimationFrame(() => {
    fit()
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  })
})

window.tomoQuickChat?.onState((state) => applyReadOnly(state.readOnly))

input.addEventListener("input", () => {
  fit()
  syncSend()
  scheduleDraftSync(input.value)
})

input.addEventListener("keydown", (e) => {
  // 输入法组合中的 Enter 是选词，不是发送
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === "Escape") {
    e.preventDefault()
    flushDraftSync()
    window.tomoQuickChat?.close()
    return
  }
  if (e.key !== "Enter" || e.shiftKey || readOnly) return
  e.preventDefault()
  send()
})

sendButton.addEventListener("click", send)

// 打开后先给一个合理高度，避免首帧闪烁
sendResize(quickChatHeightForLines(1))
