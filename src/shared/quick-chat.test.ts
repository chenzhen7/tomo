import { describe, expect, it } from "vitest"

import {
  clampQuickChatBounds,
  clampQuickChatHeight,
  clampQuickChatPosition,
  QUICK_CHAT_CHROME_HEIGHT,
  QUICK_CHAT_LINE_HEIGHT,
  QUICK_CHAT_MIN_CONTENT_HEIGHT,
  quickChatHeightForLines,
} from "./quick-chat"

const WORK_AREA = { x: 0, y: 0, width: 1920, height: 1080 }

describe("快速聊天窗口高度", () => {
  it("按行数增高，单行由发送键撑高", () => {
    expect(quickChatHeightForLines(1)).toBe(
      QUICK_CHAT_CHROME_HEIGHT + QUICK_CHAT_MIN_CONTENT_HEIGHT
    )
    expect(quickChatHeightForLines(2)).toBe(
      QUICK_CHAT_CHROME_HEIGHT + 2 * QUICK_CHAT_LINE_HEIGHT
    )
    expect(quickChatHeightForLines(4)).toBe(
      QUICK_CHAT_CHROME_HEIGHT + 4 * QUICK_CHAT_LINE_HEIGHT
    )
  })

  it("行数夹在 1–4 行", () => {
    expect(quickChatHeightForLines(0)).toBe(quickChatHeightForLines(1))
    expect(quickChatHeightForLines(-3)).toBe(quickChatHeightForLines(1))
    expect(quickChatHeightForLines(9)).toBe(quickChatHeightForLines(4))
  })

  it("渲染层量出的任意高度夹到 1–4 行区间", () => {
    expect(clampQuickChatHeight(0)).toBe(quickChatHeightForLines(1))
    expect(clampQuickChatHeight(9999)).toBe(quickChatHeightForLines(4))
    expect(clampQuickChatHeight(70)).toBe(70)
  })
})

describe("快速聊天窗口定位", () => {
  const size = { width: 360, height: quickChatHeightForLines(1) }

  it("默认出现在光标右下 8px", () => {
    expect(clampQuickChatPosition({ x: 100, y: 100 }, size, WORK_AREA)).toEqual(
      {
        x: 108,
        y: 108,
      }
    )
  })

  it("右下越界时翻到光标左侧 / 上方", () => {
    expect(
      clampQuickChatPosition({ x: 1800, y: 1060 }, size, WORK_AREA)
    ).toEqual({ x: 1800 - 360 - 8, y: 1060 - size.height - 8 })
  })

  it("工作区坐标可以为负（左侧副屏）", () => {
    const leftScreen = { x: -1920, y: 0, width: 1920, height: 1080 }
    expect(
      clampQuickChatPosition({ x: -1900, y: -20 }, size, leftScreen)
    ).toEqual({ x: -1892, y: 0 })
  })

  it("窗口比工作区还大时优先露出左上角", () => {
    const tiny = { x: 50, y: 60, width: 200, height: 50 }
    expect(clampQuickChatPosition({ x: 150, y: 100 }, size, tiny)).toEqual({
      x: 50,
      y: 60,
    })
  })
})

describe("clampQuickChatBounds", () => {
  it("保持尺寸，只把左上角夹进工作区", () => {
    expect(
      clampQuickChatBounds(
        { x: 1900, y: -50, width: 360, height: 64 },
        WORK_AREA
      )
    ).toEqual({ x: 1560, y: 0, width: 360, height: 64 })
  })
})
