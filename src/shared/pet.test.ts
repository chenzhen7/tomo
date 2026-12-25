import { describe, expect, it } from "vitest"

import {
  PET_SHEET_COLUMNS,
  PET_STATE_DURATION_MS,
  PET_STATE_FRAME_MS,
  PET_STATE_ROWS,
  PET_BODY_SIZE,
  PET_BUBBLE_BAND_HEIGHT,
  PET_BUBBLE_FONT_CSS,
  PET_BUBBLE_FONT_FACE,
  PET_BUBBLE_FONT_SIZE_MAX,
  PET_BUBBLE_FONT_SIZE_MIN,
  PET_BUBBLE_FONTS,
  PET_BUBBLE_STYLES,
  PET_TOOLBAR_LANE_HEIGHT,
  petLayout,
  isPetScale,
  resizedPetBodyPosition,
  isPetBubbleFont,
  isPetBubbleFontSize,
  isPetBubbleStyle,
  isPetToolbarAction,
  isPetToolbarPosition,
  petWindowPosition,
  petToolbarPosition,
  derivePreviewGeometry,
  petBubbleTone,
  deriveSheetGeometry,
  frameAtMs,
  frameStep,
  nextFrameStep,
  isSafeRelPath,
  parseWebmPetJson,
  missingWebmCoreStates,
  resolveWebmState,
  webmSemanticPetState,
  webmStateKeyFor,
  WEBM_CORE_STATES,
  previewGeometryError,
  sheetGeometryError,
  stateDurationMs,
} from "./pet"

describe("deriveSheetGeometry", () => {
  it("v1 图集 1536×1872 → 192×208 帧 × 9 行", () => {
    expect(deriveSheetGeometry(1536, 1872)).toEqual({
      frameW: 192,
      frameH: 208,
      rows: 9,
    })
  })

  it("v2 图集 1536×2288 → 11 行", () => {
    expect(deriveSheetGeometry(1536, 2288)).toEqual({
      frameW: 192,
      frameH: 208,
      rows: 11,
    })
  })

  it("整数缩放（768×936 → 96×104 帧，9 行）也可推导", () => {
    expect(deriveSheetGeometry(768, 936)).toEqual({
      frameW: 96,
      frameH: 104,
      rows: 9,
    })
  })

  it("高分辨率图集（N=5，7680×9360 → 960×1040 帧，9 行）也可推导", () => {
    expect(deriveSheetGeometry(7680, 9360)).toEqual({
      frameW: 960,
      frameH: 1040,
      rows: 9,
    })
  })

  it("行数不足 9 或尺寸不成比例 → null（不静默兜底）", () => {
    expect(deriveSheetGeometry(1536, 1000)).toBeNull()
    expect(deriveSheetGeometry(1000, 1872)).toBeNull()
    // 1536×1664 = 8 行 < 9 个标准状态
    expect(deriveSheetGeometry(1536, 1664)).toBeNull()
  })

  it("帧高算不成整数 → null（分数源矩形会让像素画采样到相邻行）", () => {
    // 256×312：帧宽 32、帧高 32×13/12 = 34.67，行数恰好 9——旧规则会放行，实为坏网格
    expect(deriveSheetGeometry(256, 312)).toBeNull()
    expect(deriveSheetGeometry(512, 624)).toBeNull()
  })

  it("不合规尺寸给出可执行的提示（含可用尺寸示例）", () => {
    expect(sheetGeometryError(256, 312)).toContain("256×312")
    expect(sheetGeometryError(256, 312)).toContain("1536×1872")
  })
})

describe("derivePreviewGeometry（服务端裁下的整图第一行）", () => {
  it("1536×208 → 192×208 帧、单行", () => {
    expect(derivePreviewGeometry(1536, 208)).toEqual({
      frameW: 192,
      frameH: 208,
      rows: 1,
    })
  })

  it("整数缩放的一行（768×104 → 96×104 帧）也可推导", () => {
    expect(derivePreviewGeometry(768, 104)).toEqual({
      frameW: 96,
      frameH: 104,
      rows: 1,
    })
  })

  it("高分辨率预览条（N=5，7680×1040 → 960×1040 帧）也可推导", () => {
    expect(derivePreviewGeometry(7680, 1040)).toEqual({
      frameW: 960,
      frameH: 1040,
      rows: 1,
    })
  })

  it("**两条规则互相挡住对方的输入**——这是必须显式声明形状的理由", () => {
    // 预览条不是合法整图：只有 1 行，整图规则要求 ≥ 9 行 → 落空（报错，而非画出碎帧）
    expect(deriveSheetGeometry(1536, 208)).toBeNull()
    // 反之整图不是合法预览条：帧高对不上整条高度
    expect(derivePreviewGeometry(1536, 1872)).toBeNull()
  })

  it("条高不等于一帧或尺寸不成比例 → null（不静默兜底）", () => {
    // 两行：服务端只裁一行，多出来的行说明这 URL 不是服务端裁的那条
    expect(derivePreviewGeometry(1536, 416)).toBeNull()
    // 帧高 200×208/192 = 216.67，分数源矩形会采样到相邻行
    expect(derivePreviewGeometry(1600, 208)).toBeNull()
  })

  it("不合规尺寸给出可执行的提示（含可用尺寸示例）", () => {
    expect(previewGeometryError(1536, 416)).toContain("1536×416")
    expect(previewGeometryError(1536, 416)).toContain("1536×208")
  })
})

describe("frameAtMs", () => {
  // idle 的节拍是不规则的（呼吸里夹眨眼）：[280,110,110,140,140,320]，总 1100ms
  const idle = PET_STATE_FRAME_MS.idle

  it("按逐帧时长推进，帧边界处进位", () => {
    expect(frameAtMs(0, idle)).toBe(0)
    expect(frameAtMs(279, idle)).toBe(0)
    expect(frameAtMs(280, idle)).toBe(1)
    expect(frameAtMs(389, idle)).toBe(1)
    expect(frameAtMs(390, idle)).toBe(2)
  })

  it("末帧吃满它自己的加长时长（idle 末帧 320ms，不是 140ms）", () => {
    expect(frameAtMs(780, idle)).toBe(5)
    expect(frameAtMs(1099, idle)).toBe(5)
  })

  it("总时长处回卷到首帧", () => {
    expect(frameAtMs(1100, idle)).toBe(0)
    expect(frameAtMs(1380, idle)).toBe(1)
  })

  it("非法表抛错（空表 / 时长全零）", () => {
    expect(() => frameAtMs(0, [])).toThrow()
    expect(() => frameAtMs(0, [0, 0])).toThrow()
  })
})

describe("stateDurationMs", () => {
  it("一轮总时长 = 逐帧时长求和（主进程的瞬时态闹钟按它定时）", () => {
    expect(stateDurationMs("idle")).toBe(1100)
    expect(stateDurationMs("waving")).toBe(700)
    expect(stateDurationMs("jumping")).toBe(840)
    expect(stateDurationMs("failed")).toBe(1220)
    expect(stateDurationMs("running-right")).toBe(1060)
  })

  it("逐行总和与 PawPause 的 durationMs 一致（规范表三方交叉验证的一环）", () => {
    expect(PET_STATE_ROWS.map(stateDurationMs)).toEqual([
      1100, 1060, 1060, 700, 840, 1220, 1010, 820, 1030,
    ])
  })
})

describe("frameStep", () => {
  it("循环态按节拍取模，跑过多少轮都照常循环", () => {
    expect(frameStep("idle", 0, false)).toBe(0)
    expect(frameStep("idle", 780, false)).toBe(5)
    expect(frameStep("idle", 1100, false)).toBe(0)
    expect(frameStep("idle", 1100 * 5, false)).toBe(0)
  })

  it("瞬时态播完一整轮停在该行末帧，等主进程的闹钟归位", () => {
    // waving = [140,140,140,280]，总 700ms
    expect(frameStep("waving", 0, true)).toBe(0)
    expect(frameStep("waving", 699, true)).toBe(3)
    expect(frameStep("waving", 700, true)).toBe(3)
    // 停住后一直报同一帧（回卷会让画面闪一下），归位不归这里管
    expect(frameStep("waving", 5000, true)).toBe(3)
  })

  it("末帧的加长拍要放满，不能一到末帧就回卷", () => {
    // waving 末帧自 420ms 起、停 280ms 到 700ms 止。若在 700ms 处回卷，这一拍被整个吞掉，
    // 动作收尾看起来是被截断的。
    expect(frameStep("waving", 420, true)).toBe(3)
    expect(frameStep("waving", 690, true)).toBe(3)
  })

  it("同一个状态标为循环态时，越界也不停（分类由调用方从 PET_STATE_KIND 取）", () => {
    expect(frameStep("waving", 700, false)).toBe(0)
    expect(frameStep("waving", 840, false)).toBe(1)
  })
})

describe("状态表完整性", () => {
  it("9 个标准状态行，行序与 PetDex 规格一致", () => {
    expect(PET_STATE_ROWS).toEqual([
      "idle",
      "running-right",
      "running-left",
      "waving",
      "jumping",
      "failed",
      "waiting",
      "running",
      "review",
    ])
  })

  it("逐行帧数 = PetDex 规范表（三方实现一致：官方 sprite.zig / PawPause / 本表）", () => {
    // 这组数字是**规范**，不是量出来的——生态里的包行内短帧是常态（idle 只有 6 帧、
    // waving 只有 4 帧），按 PET_SHEET_COLUMNS=8 取模就会播到空白格上。
    expect(PET_STATE_ROWS.map((s) => PET_STATE_FRAME_MS[s].length)).toEqual([
      6, 8, 8, 4, 5, 8, 6, 6, 6,
    ])
  })

  it("每个状态的逐帧时长表都非空、且放得进 8 列网格", () => {
    for (const state of PET_STATE_ROWS) {
      const frameMs = PET_STATE_FRAME_MS[state]
      expect(frameMs.length).toBeGreaterThan(0)
      expect(frameMs.length).toBeLessThanOrEqual(PET_SHEET_COLUMNS)
      for (const ms of frameMs) expect(ms).toBeGreaterThan(0)
    }
    expect(PET_SHEET_COLUMNS).toBe(8)
  })
})

describe("petBubbleTone", () => {
  it("失败类事件 → error，权限请求 → ask，其余 → normal", () => {
    expect(petBubbleTone("post-tool-use-failure")).toBe("error")
    expect(petBubbleTone("turn-failure")).toBe("error")
    expect(petBubbleTone("session-error")).toBe("error")
    expect(petBubbleTone("permission-request")).toBe("ask")
    expect(petBubbleTone("turn-complete")).toBe("normal")
    expect(petBubbleTone("session-start")).toBe("normal")
  })

  it("目录外的事件名按 normal 处理，不抛错", () => {
    expect(petBubbleTone("not-in-catalog")).toBe("normal")
  })
})

describe("悬停操作栏布局", () => {
  const { bodyOffset: PET_BODY_OFFSET, windowSize: PET_WINDOW_SIZE } = petLayout()
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 }

  it("旧版本保存的本体坐标不随操作栏留白改变", () => {
    const body = { x: 340, y: 420 }
    const position = petWindowPosition(body, workArea, workArea)
    expect({
      x: position.x + PET_BODY_OFFSET.x,
      y: position.y + PET_BODY_OFFSET.y,
    }).toEqual(body)
  })

  it("窗口固定预留底部操作栏带，顶部透明带覆盖气泡与 3:4 溢出", () => {
    expect(PET_WINDOW_SIZE.height).toBe(
      PET_BODY_SIZE.height + PET_BODY_OFFSET.y + PET_TOOLBAR_LANE_HEIGHT
    )
    expect(PET_BODY_OFFSET.y).toBeGreaterThanOrEqual(PET_BUBBLE_BAND_HEIGHT)
  })

  it("拖到左右边缘时，本体贴边，外侧透明留白允许越出屏幕", () => {
    expect(petWindowPosition({ x: -500, y: -500 }, workArea, workArea)).toEqual({
      x: -PET_BODY_OFFSET.x,
      y: 0,
    })
    const position = petWindowPosition({ x: 3000, y: 2000 }, workArea, workArea)
    expect(position.x + PET_BODY_OFFSET.x + PET_BODY_SIZE.width).toBe(1920)
    expect(position.y + PET_WINDOW_SIZE.height).toBe(1080)
  })

  it("支持位于主屏左侧的负坐标显示器", () => {
    const area = { x: -1920, y: -200, width: 1920, height: 1080 }
    expect(petWindowPosition({ x: -1880, y: -180 }, area, area)).toEqual({
      x: -1880 - PET_BODY_OFFSET.x,
      y: -200,
    })
    const position = petWindowPosition({ x: -30, y: 850 }, area, area)
    expect(position.x + PET_BODY_OFFSET.x + PET_BODY_SIZE.width).toBe(0)
    expect(position.y + PET_WINDOW_SIZE.height).toBe(880)
  })

  it("只有用户选择的侧栏贴到同侧边缘时才翻到另一侧", () => {
    const rightEdge = 1920 - PET_BODY_SIZE.width
    expect(petToolbarPosition(0, workArea, "left")).toBe("right")
    expect(petToolbarPosition(rightEdge, workArea, "right")).toBe("left")
    expect(petToolbarPosition(0, workArea, "right")).toBe("right")
    expect(petToolbarPosition(rightEdge, workArea, "left")).toBe("left")
  })

  it("选择底部时，贴左右边缘也保持底部", () => {
    for (const x of [0, 1920 - PET_BODY_SIZE.width]) {
      expect(petToolbarPosition(x, workArea, "bottom")).toBe("bottom")
    }
  })

  it("离开左右边缘后保留原操作栏位置", () => {
    for (const preferred of ["bottom", "left", "right"] as const) {
      for (const x of [1, 800, 1920 - PET_BODY_SIZE.width - 1]) {
        expect(petToolbarPosition(x, workArea, preferred)).toBe(preferred)
      }
    }
  })

  it("负坐标显示器也按本屏的左右边缘决定操作栏方向", () => {
    const area = { x: -1920, width: 1920 }
    expect(petToolbarPosition(-1920, area, "left")).toBe("right")
    expect(petToolbarPosition(-PET_BODY_SIZE.width, area, "right")).toBe("left")
    expect(petToolbarPosition(-1000, area, "bottom")).toBe("bottom")
  })

  it("本体可以贴住工作区底边，操作栏带压在任务栏上", () => {
    const withTaskbar = { x: 0, y: 0, width: 1920, height: 1032 }
    const display = { x: 0, y: 0, width: 1920, height: 1080 }
    const position = petWindowPosition(
      { x: 800, y: 5000 },
      withTaskbar,
      display
    )
    // 本体底边 = 任务栏上沿
    expect(position.y + PET_BODY_OFFSET.y + PET_BODY_SIZE.height).toBe(1032)
    // 操作栏带越出工作区进入任务栏，但整窗仍在显示器内
    expect(position.y + PET_WINDOW_SIZE.height).toBeGreaterThan(1032)
    expect(position.y + PET_WINDOW_SIZE.height).toBeLessThanOrEqual(1080)
  })

  it("任务栏比操作栏带还薄时，整窗被显示器底边挡住（操作栏不被裁）", () => {
    const withThinTaskbar = { x: 0, y: 0, width: 1920, height: 1050 }
    const display = { x: 0, y: 0, width: 1920, height: 1080 }
    const position = petWindowPosition(
      { x: 800, y: 5000 },
      withThinTaskbar,
      display
    )
    expect(position.y + PET_WINDOW_SIZE.height).toBe(1080)
    expect(position.y + PET_BODY_OFFSET.y + PET_BODY_SIZE.height).toBe(1034)
  })

  it("只接收三种位置与明确的快捷操作，不接受任意设置写入", () => {
    for (const position of ["bottom", "left", "right"])
      expect(isPetToolbarPosition(position)).toBe(true)
    // 顶部会压住头顶气泡带，已不再支持
    expect(isPetToolbarPosition("top")).toBe(false)
    for (const action of ["chat", "toggle-sound", "hide-pet", "close-pet"])
      expect(isPetToolbarAction(action)).toBe(true)
    expect(isPetToolbarAction("open-tomo")).toBe(false)
    expect(isPetToolbarAction("toggle-bubble")).toBe(false)
    expect(isPetToolbarAction("more")).toBe(false)
    for (const value of [null, {}, true, "setGuard", "quit"]) {
      expect(isPetToolbarPosition(value)).toBe(false)
      expect(isPetToolbarAction(value)).toBe(false)
    }
  })
})

describe("宠物展示大小", () => {
  it("只允许 50%–150%，每次 5%，拒绝非有限值和类型混淆", () => {
    for (let scale = 50; scale <= 150; scale += 5) expect(isPetScale(scale)).toBe(true)
    for (const value of [0, 49, 151, 101, 75.5, NaN, Infinity, "100", null, true]) {
      expect(isPetScale(value)).toBe(false)
      expect(() => petLayout(value as number)).toThrow("非法的宠物大小")
    }
  })

  it("默认布局覆盖 WebM 多画幅舞台；缩小时为气泡和操作栏留足空间", () => {
    expect(petLayout()).toEqual({
      bodySize: { width: 192, height: 208 },
      bodyOffset: { x: 56, y: 128 },
      stageSize: { width: 278, height: 278 },
      stageOffset: { x: 13, y: 58 },
      windowSize: { width: 304, height: 382 },
    })
    expect(petLayout(50)).toEqual({
      bodySize: { width: 96, height: 104 },
      bodyOffset: { x: 104, y: 128 },
      stageSize: { width: 140, height: 139 },
      stageOffset: { x: 82, y: 93 },
      windowSize: { width: 304, height: 278 },
    })
    expect(petLayout(150)).toEqual({
      bodySize: { width: 288, height: 312 },
      bodyOffset: { x: 64, y: 128 },
      stageSize: { width: 416, height: 416 },
      stageOffset: { x: 0, y: 24 },
      windowSize: { width: 416, height: 486 },
    })
  })

  it("多次往返缩放保持脚底中点，不积累整数取整漂移", () => {
    const initial = { x: 400, y: 500 }
    let body = initial
    let previous = 100
    for (let i = 0; i < 10; i++) {
      for (const scale of [55, 60, 95, 150, 100]) {
        body = resizedPetBodyPosition(body, previous, scale)
        const { bodySize } = petLayout(scale)
        expect(body.x + Math.floor(bodySize.width / 2)).toBe(496)
        expect(body.y + bodySize.height).toBe(708)
        previous = scale
      }
    }
    expect(body).toEqual(initial)
  })

  it("每个尺寸在负坐标屏幕贴边时都留得下气泡、按钮和整个本体", () => {
    const area = { x: -1920, y: -200, width: 1920, height: 1032 }
    const bounds = { ...area, height: 1080 }
    for (let scale = 50; scale <= 150; scale += 5) {
      const { bodySize, bodyOffset, windowSize } = petLayout(scale)
      const left = petWindowPosition({ x: -9999, y: -9999 }, area, bounds, scale)
      const right = petWindowPosition({ x: 9999, y: 9999 }, area, bounds, scale)
      expect(left.y).toBe(area.y)
      expect(left.x + bodyOffset.x).toBeGreaterThanOrEqual(area.x)
      expect(right.x + bodyOffset.x + bodySize.width).toBeLessThanOrEqual(0)
      expect(right.y + bodyOffset.y + bodySize.height).toBe(area.y + area.height)
      expect(right.y + windowSize.height).toBeLessThanOrEqual(bounds.y + bounds.height)
      expect(petToolbarPosition(left.x + bodyOffset.x, area, "left", scale)).toBe("right")
      expect(petToolbarPosition(right.x + bodyOffset.x, area, "right", scale)).toBe("left")
      for (const pos of [left, right]) {
        const center = pos.x + bodyOffset.x + bodySize.width / 2
        expect(center - 88).toBeGreaterThanOrEqual(area.x)
        expect(center + 88).toBeLessThanOrEqual(0)
      }
    }
  })
})

describe("气泡外观契约", () => {
  it("只接受入选的五种样式，成就通知明确不支持", () => {
    for (const style of PET_BUBBLE_STYLES)
      expect(isPetBubbleStyle(style)).toBe(true)
    expect(PET_BUBBLE_STYLES).toHaveLength(5)
    expect(isPetBubbleStyle("achievement")).toBe(false)
    for (const value of [null, {}, true, "comic "])
      expect(isPetBubbleStyle(value)).toBe(false)
  })

  it("字体与 CSS 栈一一对应，每个字体都有后备", () => {
    for (const font of PET_BUBBLE_FONTS) {
      expect(isPetBubbleFont(font)).toBe(true)
      expect(PET_BUBBLE_FONT_CSS[font]).toMatch(/serif/)
      // document.fonts.load 用的是首字体名，两处必须指向同一个 family
      expect(PET_BUBBLE_FONT_CSS[font]).toContain(PET_BUBBLE_FONT_FACE[font])
    }
    // 庆科黄油体已排除
    expect(isPetBubbleFont("qingke")).toBe(false)
  })

  it("字号只接受上下限内的整数", () => {
    expect(isPetBubbleFontSize(PET_BUBBLE_FONT_SIZE_MIN)).toBe(true)
    expect(isPetBubbleFontSize(PET_BUBBLE_FONT_SIZE_MAX)).toBe(true)
    for (const value of [
      PET_BUBBLE_FONT_SIZE_MIN - 1,
      PET_BUBBLE_FONT_SIZE_MAX + 1,
      12.5,
      "12",
      null,
    ])
      expect(isPetBubbleFontSize(value)).toBe(false)
  })
})

describe("WebM 宠物包契约（tomo-webm）", () => {
  it("isSafeRelPath 拒绝路径穿越、绝对路径与反斜杠", () => {
    expect(isSafeRelPath("states/idle.webm")).toBe(true)
    expect(isSafeRelPath("cover.webp")).toBe(true)
    for (const bad of ["", "/abs.webm", "../up.webm", "states/../x.webm", "a\\b.webm", "C:a.webm"]) {
      expect(isSafeRelPath(bad)).toBe(false)
    }
  })

  it("parseWebmPetJson 规范化单路径与数组并去重", () => {
    const parsed = parseWebmPetJson({
      format: "tomo-webm",
      version: 1,
      name: " 提弗洛斯 ",
      cover: "cover.webp",
      states: {
        idle: ["states/idle-1.webm", "states/idle-1.webm", "states/idle-2.webm"],
        running: "states/running.webm",
      },
      extras: ["states/extra-tea.webm", "states/extra-tea.webm"],
    })
    expect(parsed.name).toBe("提弗洛斯")
    expect(parsed.states.idle).toEqual(["states/idle-1.webm", "states/idle-2.webm"])
    expect(parsed.states.running).toEqual(["states/running.webm"])
    expect(parsed.extras).toEqual(["states/extra-tea.webm"])
  })

  it("missingWebmCoreStates 检查 7+1 必选态（不含可选 review）", () => {
    const full = Object.fromEntries(WEBM_CORE_STATES.map((s) => [s, ["states/a.webm"]]))
    expect(missingWebmCoreStates(full)).toEqual([])
    expect(missingWebmCoreStates({ idle: ["states/idle.webm"] })).toEqual([
      "running",
      "poke",
      "success",
      "waving",
      "waiting",
      "failed",
      "dragging",
    ])
  })

  it("resolveWebmState 按契约回退（failed 不借用正向动作）", () => {
    expect(resolveWebmState("review", { idle: ["a"] })).toBe("idle")
    expect(resolveWebmState("review", { running: ["r"], idle: ["a"] })).toBe("running")
    expect(resolveWebmState("running-left", { dragging: ["d"], idle: ["a"] })).toBe("dragging")
    expect(resolveWebmState("running-right", { running: ["r"], idle: ["a"] })).toBe("running")
    expect(resolveWebmState("jumping", { success: ["s"], poke: ["p"], waving: ["w"] })).toBe("success")
    expect(resolveWebmState("jumping", { poke: ["p"], waving: ["w"] })).toBeNull()
    expect(resolveWebmState("jumping", { waving: ["w"] })).toBeNull()
    expect(resolveWebmState("success", { poke: ["p"], waving: ["w"] })).toBeNull()
    expect(resolveWebmState("jumping", { poke: ["p"] }, "interaction")).toBe("poke")
    expect(resolveWebmState("jumping", { success: ["s"], waving: ["w"] }, "interaction")).toBe("waving")
    expect(resolveWebmState("jumping", { success: ["s"] }, "interaction")).toBeNull()
    expect(resolveWebmState("poke", { waving: ["w"] })).toBe("waving")
    expect(resolveWebmState("waving", { poke: ["p"] })).toBe("poke")
    expect(resolveWebmState("waving", { idle: ["a"] })).toBeNull()
    expect(resolveWebmState("failed", { waving: ["w"], idle: ["a"] })).toBeNull()
    expect(webmStateKeyFor("jumping")).toBe("success")
    expect(webmStateKeyFor("jumping", "interaction")).toBe("poke")
    expect(webmStateKeyFor("jumping", "idle")).toBe("poke")
    expect(webmSemanticPetState("success")).toBe("jumping")
    expect(webmSemanticPetState("poke")).toBeNull()
    expect(webmSemanticPetState("dragging")).toBeNull()
  })
})

describe("nextFrameStep 与预计算时长", () => {
  it("PET_STATE_DURATION_MS 与逐帧时长数组之和一致", () => {
    for (const [state, frames] of Object.entries(PET_STATE_FRAME_MS)) {
      expect(PET_STATE_DURATION_MS[state as keyof typeof PET_STATE_FRAME_MS]).toBe(
        frames.reduce((sum, ms) => sum + ms, 0),
      )
    }
  })

  it("循环态返回精确的剩余毫秒数，瞬时态播完返回 delayMs = null", () => {
    // idle = [280, 110, 110, 140, 140, 320]
    expect(nextFrameStep("idle", 0, false)).toEqual({ frame: 0, delayMs: 280 })
    expect(nextFrameStep("idle", 279, false)).toEqual({ frame: 0, delayMs: 1 })
    expect(nextFrameStep("idle", 280, false)).toEqual({ frame: 1, delayMs: 110 })
    expect(nextFrameStep("idle", 1100, false)).toEqual({ frame: 0, delayMs: 280 })

    // waving = [140, 140, 140, 280], total = 700
    expect(nextFrameStep("waving", 420, true)).toEqual({ frame: 3, delayMs: 280 })
    expect(nextFrameStep("waving", 700, true)).toEqual({ frame: 3, delayMs: null })
    expect(nextFrameStep("waving", 9999, true)).toEqual({ frame: 3, delayMs: null })
  })
})
