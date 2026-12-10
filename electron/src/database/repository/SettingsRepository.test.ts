import { describe, expect, it } from "vitest"

import { openDatabase } from "../db"
import { SettingsRepository } from "./SettingsRepository"

function setup() {
  return new SettingsRepository(openDatabase(":memory:"))
}

describe("SettingsRepository", () => {
  describe("激活角色指针（全局唯一）", () => {
    it("未设置时为 null（零角色状态）", () => {
      expect(setup().getActiveCharacter()).toBeNull()
    })

    it("set/get/置空往返", () => {
      const repo = setup()
      repo.setActiveCharacter(7)
      expect(repo.getActiveCharacter()).toBe(7)
      repo.setActiveCharacter(null)
      expect(repo.getActiveCharacter()).toBeNull()
    })

    it("只有一个指针：后设置的值覆盖前一个", () => {
      const repo = setup()
      repo.setActiveCharacter(7)
      repo.setActiveCharacter(9)
      expect(repo.getActiveCharacter()).toBe(9)
    })
  })

  describe("文件对话框上次目录", () => {
    it("未记录时为 null", () => {
      expect(setup().getLastDir("audio")).toBeNull()
    })

    it("set/get 往返，重复 set 覆盖旧值", () => {
      const repo = setup()
      repo.setLastDir("audio", "D:\\music")
      expect(repo.getLastDir("audio")).toBe("D:\\music")
      repo.setLastDir("audio", "E:\\voice")
      expect(repo.getLastDir("audio")).toBe("E:\\voice")
    })

    it("按用途隔离", () => {
      const repo = setup()
      repo.setLastDir("audio", "D:\\music")
      expect(repo.getLastDir("package")).toBeNull()
    })
  })

  describe("宠物窗口位置", () => {
    it("未记录时为 null（用默认右下角）", () => {
      expect(setup().getPetPosition()).toBeNull()
    })

    it("set/get 往返", () => {
      const repo = setup()
      repo.setPetPosition({ x: 120, y: 340 })
      expect(repo.getPetPosition()).toEqual({ x: 120, y: 340 })
    })

    it("clear 后回到未记录态（重置位置 = 删记录，不是写一份坐标）", () => {
      const repo = setup()
      repo.setPetPosition({ x: 120, y: 340 })
      repo.clearPetPosition()
      expect(repo.getPetPosition()).toBeNull()
    })

    it("clear 不影响其它设置项", () => {
      const repo = setup()
      repo.setPetPosition({ x: 120, y: 340 })
      repo.setPetVisible(false)
      repo.clearPetPosition()
      expect(repo.getPetVisible()).toBe(false)
    })
  })

  describe("桌面宠物总开关", () => {
    it("未设置时为 true（缺省显示——宠物是 2.0 的主轴，默认藏起来说不通）", () => {
      expect(setup().getPetVisible()).toBe(true)
    })

    it("set/get 往返", () => {
      const repo = setup()
      repo.setPetVisible(false)
      expect(repo.getPetVisible()).toBe(false)
      repo.setPetVisible(true)
      expect(repo.getPetVisible()).toBe(true)
    })

    it("值损坏时按显示处理（宁可多显示一只，也不要让用户以为宠物坏了）", () => {
      const db = openDatabase(":memory:")
      // 绕过 setter 直接写库，模拟存量里的坏值
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("pet:visible", '"yes please"')
      expect(new SettingsRepository(db).getPetVisible()).toBe(true)
    })
  })

  describe("开机自启", () => {
    it("缺省是开，set/get 往返", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      expect(repo.getAutostart()).toBe(true)
      repo.setAutostart(false)
      expect(new SettingsRepository(db).getAutostart()).toBe(false)
    })
  })

  describe("悬停操作栏位置", () => {
    it("默认底部，三种布局可持久化且不影响现有开关", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      expect(repo.getPetToolbarPosition()).toBe("bottom")
      repo.setPetVisible(false)
      for (const position of ["bottom", "left", "right"] as const) {
        repo.setPetToolbarPosition(position)
        expect(new SettingsRepository(db).getPetToolbarPosition()).toBe(
          position
        )
      }
      expect(repo.getPetVisible()).toBe(false)
    })

    it("损坏值明确报错，不伪装成默认位置", () => {
      const db = openDatabase(":memory:")
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("pet:toolbarPosition", '"top"')
      expect(() => new SettingsRepository(db).getPetToolbarPosition()).toThrow(
        "设置项 pet:toolbarPosition 损坏"
      )
      db.$client
        .prepare("UPDATE settings SET value = ? WHERE key = ?")
        .run("not-json", "pet:toolbarPosition")
      expect(() => new SettingsRepository(db).getPetToolbarPosition()).toThrow("不是合法 JSON")
    })
  })

  describe("宠物展示大小", () => {
    it("老用户默认 100%，保存后跨实例读取；不改变气泡、开关和侧栏偏好", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      expect(repo.getPetScale()).toBe(100)
      repo.setPetVisible(false)
      repo.setPetToolbarPosition("left")
      repo.setPetBubbleFontSize(16)
      for (const scale of [50, 110, 150, 100]) {
        repo.setPetScale(scale)
        expect(new SettingsRepository(db).getPetScale()).toBe(scale)
      }
      expect(repo.getPetVisible()).toBe(false)
      expect(repo.getPetToolbarPosition()).toBe("left")
      expect(repo.getPetBubbleFontSize()).toBe(16)
    })

    it("非法写入不会覆盖上次设置", () => {
      const repo = setup()
      repo.setPetScale(125)
      for (const value of [0, 49, 151, 101, NaN, Infinity, "100", null]) {
        expect(() => repo.setPetScale(value as number)).toThrow("非法的宠物大小")
        expect(repo.getPetScale()).toBe(125)
      }
    })

    it("损坏的存储值报错，不悄悄恢复到默认大小", () => {
      const db = openDatabase(":memory:")
      for (const value of ["null", '"100"', "151", "101", "not-json"]) {
        db.$client.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)")
          .run("pet:scale", value)
        // 每次新实例：设置读取有进程内缓存，这里模拟的是启动时读到存量坏值
        expect(() => new SettingsRepository(db).getPetScale()).toThrow("设置项 pet:scale")
      }
    })
  })

  describe("气泡外观", () => {
    it("默认漫画对白 / 站酷快乐体 / 14px，set/get 往返", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      expect(repo.getPetBubbleSettings()).toEqual({
        style: "comic",
        font: "kuaile",
        fontSize: 14,
      })
      repo.setPetBubbleStyle("note")
      repo.setPetBubbleFont("wenkai")
      repo.setPetBubbleFontSize(15)
      expect(new SettingsRepository(db).getPetBubbleSettings()).toEqual({
        style: "note",
        font: "wenkai",
        fontSize: 15,
      })
    })

    it("不影响宠物窗口的其它设置", () => {
      const repo = setup()
      repo.setPetVisible(false)
      repo.setPetToolbarPosition("left")
      repo.setPetBubbleStyle("variety")
      repo.setPetBubbleFont("kaiti")
      repo.setPetBubbleFontSize(10)
      expect(repo.getPetVisible()).toBe(false)
      expect(repo.getPetToolbarPosition()).toBe("left")
    })

    it("损坏值明确报错，不伪装成默认值", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      const insert = (key: string, value: string) =>
        db.$client
          .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
          .run(key, value)
      insert("pet:bubbleStyle", '"achievement"')
      insert("pet:bubbleFont", '"qingke"')
      insert("pet:bubbleFontSize", "30")
      expect(() => repo.getPetBubbleStyle()).toThrow(
        "设置项 pet:bubbleStyle 损坏"
      )
      expect(() => repo.getPetBubbleFont()).toThrow(
        "设置项 pet:bubbleFont 损坏"
      )
      expect(() => repo.getPetBubbleFontSize()).toThrow(
        "设置项 pet:bubbleFontSize 损坏"
      )
    })
  })

  describe("工作快照注入开关", () => {
    it("缺省关闭，写入后能读回", () => {
      const repo = setup()
      expect(repo.getWorkSnapshotEnabled()).toBe(false)
      repo.setWorkSnapshotEnabled(true)
      expect(repo.getWorkSnapshotEnabled()).toBe(true)
      repo.setWorkSnapshotEnabled(false)
      expect(repo.getWorkSnapshotEnabled()).toBe(false)
    })

    it("值损坏时回退默认关", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("privacy.workSnapshot", '"no"')
      expect(repo.getWorkSnapshotEnabled()).toBe(false)
    })
  })

  describe("角色贴纸频率", () => {
    it("每角色独立，缺省「偶尔」，写入后能读回", () => {
      const repo = setup()
      expect(repo.getCharacterStickerFrequency(1)).toBe("occasional")
      repo.setCharacterStickerFrequency(1, "off")
      expect(repo.getCharacterStickerFrequency(1)).toBe("off")
      expect(repo.getCharacterStickerFrequency(2)).toBe("occasional")
      repo.setCharacterStickerFrequency(1, "always")
      expect(repo.getCharacterStickerFrequency(1)).toBe("always")
      repo.setCharacterStickerFrequency(1, null)
      expect(repo.getCharacterStickerFrequency(1)).toBe("occasional")
    })

    it("值损坏时抛错（严格设置项，不静默回退）", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("characterStickerFrequency:1", '"often"')
      expect(() => repo.getCharacterStickerFrequency(1)).toThrow("损坏")
    })
  })

  describe("多气泡开关", () => {
    it("缺省开启，写入后能读回", () => {
      const repo = setup()
      expect(repo.getMultiBubbleEnabled()).toBe(true)
      repo.setMultiBubbleEnabled(false)
      expect(repo.getMultiBubbleEnabled()).toBe(false)
    })

    it("值损坏时回退默认开", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("chat.multiBubble", '"no"')
      expect(repo.getMultiBubbleEnabled()).toBe(true)
    })
  })

  describe("聊天页主题跟随开关", () => {
    it("缺省开启，写入后能读回", () => {
      const repo = setup()
      expect(repo.getCharacterThemeEnabled()).toBe(true)
      repo.setCharacterThemeEnabled(false)
      expect(repo.getCharacterThemeEnabled()).toBe(false)
    })

    it("值损坏时回退默认开", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("chat.characterTheme", '"no"')
      expect(repo.getCharacterThemeEnabled()).toBe(true)
    })
  })

  describe("会话摘要触发设置", () => {
    it("缺省 80% / 10 条，写入后能读回", () => {
      const repo = setup()
      expect(repo.getSummaryTriggerPercent()).toBe(80)
      expect(repo.getSummaryKeepMessages()).toBe(10)

      repo.setSummaryTriggerPercent(65)
      repo.setSummaryKeepMessages(20)
      expect(repo.getSummaryTriggerPercent()).toBe(65)
      expect(repo.getSummaryKeepMessages()).toBe(20)
    })

    it("越界写入抛错；存量越界读出时 clamp", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      expect(() => repo.setSummaryTriggerPercent(59)).toThrow("60–90")
      expect(() => repo.setSummaryTriggerPercent(91)).toThrow("60–90")
      expect(() => repo.setSummaryKeepMessages(3)).toThrow("4–30")
      expect(() => repo.setSummaryKeepMessages(31)).toThrow("4–30")

      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("chat.summaryTriggerPercent", "999")
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("chat.summaryKeepMessages", "1")
      expect(repo.getSummaryTriggerPercent()).toBe(90)
      expect(repo.getSummaryKeepMessages()).toBe(4)
    })

    it("非数字值抛错，不静默回退", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("chat.summaryTriggerPercent", '"80"')
      expect(() => repo.getSummaryTriggerPercent()).toThrow("损坏")
    })
  })

  describe("3.0 模型配置", () => {
    const entry = {
      id: "m1",
      vendor: "deepseek" as const,
      label: "DeepSeek · DeepSeek Flash",
      model: "deepseek-flash",
      baseURL: "https://api.deepseek.com/v1",
      maxTokens: 2048,
      contextWindow: 1_048_576,
    }

    it("模型列表缺省为空数组，set/get 往返", () => {
      const repo = setup()
      expect(repo.getModels()).toEqual([])

      repo.setModels([entry])
      expect(repo.getModels()).toEqual([entry])
    })

    it("模型列表损坏时抛错（不静默当成空列表）", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("models", '{"not":"an array"}')
      expect(() => repo.getModels()).toThrow("models 损坏")
    })

    it("Key 按模型条目隔离，null/空字符串都清除", () => {
      const repo = setup()
      expect(repo.getModelKey("m1")).toBeNull()
      repo.setModelKey("m1", "sk-1")
      repo.setModelKey("m2", "sk-2")
      expect(repo.getModelKey("m1")).toBe("sk-1")
      expect(repo.getModelKey("m2")).toBe("sk-2")

      repo.setModelKey("m1", null)
      expect(repo.getModelKey("m1")).toBeNull()
      repo.setModelKey("m2", "")
      expect(repo.getModelKey("m2")).toBeNull()
    })

    it("聊天/摘要模型指针 set/get/清除", () => {
      const repo = setup()
      expect(repo.getChatModelId()).toBeNull()
      expect(repo.getSummaryModelId()).toBeNull()

      repo.setChatModelId("m1")
      repo.setSummaryModelId("m2")
      expect(repo.getChatModelId()).toBe("m1")
      expect(repo.getSummaryModelId()).toBe("m2")

      repo.setChatModelId(null)
      repo.setSummaryModelId(null)
      expect(repo.getChatModelId()).toBeNull()
      expect(repo.getSummaryModelId()).toBeNull()
    })

    it("指针损坏时抛错", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("chatModelId", '""')
      expect(() => repo.getChatModelId()).toThrow("chatModelId 损坏")
    })

    it("情绪模型指针 set/get 往返，null 删除", () => {
      const repo = setup()
      expect(repo.getEmotionModelId()).toBeNull()
      repo.setEmotionModelId("m3")
      expect(repo.getEmotionModelId()).toBe("m3")
      repo.setEmotionModelId(null)
      expect(repo.getEmotionModelId()).toBeNull()
    })

    it("Token 校准表 set/get 往返", () => {
      const repo = setup()
      expect(repo.getTokenCalibration()).toEqual({})
      repo.setTokenCalibration({
        "p1/m1": { factor: 1.2, samples: 3 },
      })
      expect(repo.getTokenCalibration()).toEqual({
        "p1/m1": { factor: 1.2, samples: 3 },
      })
    })
  })

  describe("聊天窗口位置尺寸", () => {
    it("未记录时为 null（用默认居中）", () => {
      expect(setup().getChatWindowBounds()).toBeNull()
    })

    it("set/get 往返并取整", () => {
      const repo = setup()
      repo.setChatWindowBounds({ x: 10.4, y: -20.6, width: 1080, height: 760 })
      expect(repo.getChatWindowBounds()).toEqual({
        x: 10,
        y: -21,
        width: 1080,
        height: 760,
      })
    })

    it("尺寸非法时抛错，不静默使用坏坐标", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run(
          "chat:windowBounds",
          '{"x":10,"y":20,"width":0,"height":760}',
        )
      expect(() => repo.getChatWindowBounds()).toThrow("坐标或尺寸非法")
    })
  })

  describe("全局思考状态", () => {
    it("未设置为 null，set/get/置空往返", () => {
      const repo = setup()
      expect(repo.getThinkingState()).toBeNull()
      repo.setThinkingState({
        modelId: "m1",
        enabled: true,
        level: "high",
      })
      expect(repo.getThinkingState()).toEqual({
        modelId: "m1",
        enabled: true,
        level: "high",
      })
      repo.setThinkingState(null)
      expect(repo.getThinkingState()).toBeNull()
    })

    it("坏数据抛错，不静默回退", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("thinkingState", '{"modelId":"m1","enabled":"yes","level":null}')
      expect(() => repo.getThinkingState()).toThrow("thinkingState 损坏")
    })
  })

  describe("聊天语音", () => {
    const entry = {
      id: "tts-1",
      vendor: "fish" as const,
      label: "Fish Audio · s2.1-pro",
      model: "s2.1-pro",
      baseURL: "https://api.fish.audio",
    }

    it("语音模型列表缺省为空，set/get 往返；坏数据抛错", () => {
      const repo = setup()
      expect(repo.getTtsEntries()).toEqual([])
      repo.setTtsEntries([entry])
      expect(repo.getTtsEntries()).toEqual([entry])

      const db = openDatabase(":memory:")
      const bad = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("ttsEntries", '{"not":"an array"}')
      expect(() => bad.getTtsEntries()).toThrow("ttsEntries 损坏")
    })

    it("TTS Key 按条目隔离，null/空字符串都清除", () => {
      const repo = setup()
      expect(repo.getTtsKey("tts-1")).toBeNull()
      repo.setTtsKey("tts-1", "sk-1")
      repo.setTtsKey("tts-2", "sk-2")
      expect(repo.getTtsKey("tts-1")).toBe("sk-1")
      expect(repo.getTtsKey("tts-2")).toBe("sk-2")
      repo.setTtsKey("tts-1", null)
      repo.setTtsKey("tts-2", "")
      expect(repo.getTtsKey("tts-1")).toBeNull()
      expect(repo.getTtsKey("tts-2")).toBeNull()
    })

    it("发语音频率按角色隔离，缺省 30%，set/get/清除/坏数据", () => {
      const repo = setup()
      expect(repo.getCharacterVoiceFrequency(1)).toBe(30)
      repo.setCharacterVoiceFrequency(1, 65)
      expect(repo.getCharacterVoiceFrequency(1)).toBe(65)
      expect(repo.getCharacterVoiceFrequency(2)).toBe(30)

      repo.setCharacterVoiceFrequency(1, null)
      expect(repo.getCharacterVoiceFrequency(1)).toBe(30)
      expect(() => repo.setCharacterVoiceFrequency(1, 101)).toThrow(
        "语音频率必须是 0-100 的整数",
      )

      const db = openDatabase(":memory:")
      const bad = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("characterVoiceFrequency:1", "101")
      expect(() => bad.getCharacterVoiceFrequency(1)).toThrow(
        "characterVoiceFrequency:1 损坏",
      )
    })

    it("角色音色按角色隔离，set/get/清除往返", () => {
      const repo = setup()
      expect(repo.getCharacterVoice(1)).toBeNull()
      repo.setCharacterVoice(1, {
        entryId: "tts-1",
        voiceId: "alloy",
        voiceLabel: "Alloy",
      })
      expect(repo.getCharacterVoice(1)).toEqual({
        entryId: "tts-1",
        voiceId: "alloy",
        voiceLabel: "Alloy",
      })
      expect(repo.getCharacterVoice(2)).toBeNull()
      repo.setCharacterVoice(1, null)
      expect(repo.getCharacterVoice(1)).toBeNull()
    })

    it("角色音色坏数据抛错", () => {
      const db = openDatabase(":memory:")
      const repo = new SettingsRepository(db)
      db.$client
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("characterVoice:1", '{"entryId":"tts-1"}')
      expect(() => repo.getCharacterVoice(1)).toThrow("characterVoice:1 损坏")
    })
  })
})

describe("SettingsRepository · 搭话", () => {
  it("开关默认开启，可关闭", () => {
    const repo = setup()
    expect(repo.getNudgeEnabled()).toBe(true)
    repo.setNudgeEnabled(false)
    expect(repo.getNudgeEnabled()).toBe(false)
  })

  it("每天最多消耗 3 次；跨到新的本地日自动重置", () => {
    const repo = setup()
    const day1 = new Date(2026, 11, 4, 10, 0)
    expect(repo.getNudgeBudget(day1)).toEqual({ day: "2026-12-04", count: 0 })

    expect(repo.consumeNudgeBudget(day1)).toBe(true)
    expect(repo.consumeNudgeBudget(day1)).toBe(true)
    expect(repo.consumeNudgeBudget(day1)).toBe(true)
    expect(repo.consumeNudgeBudget(day1)).toBe(false)
    expect(repo.getNudgeBudget(day1)).toEqual({ day: "2026-12-04", count: 3 })

    const day2 = new Date(2026, 11, 5, 9, 0)
    expect(repo.getNudgeBudget(day2)).toEqual({ day: "2026-12-05", count: 0 })
    expect(repo.consumeNudgeBudget(day2)).toBe(true)
    expect(repo.getNudgeBudget(day2).count).toBe(1)
  })
})

describe("SettingsRepository · AI 模式", () => {
  it("每角色开关默认关闭，按角色隔离", () => {
    const repo = setup()
    expect(repo.getCharacterEventAi(1)).toBe(false)
    repo.setCharacterEventAi(1, true)
    expect(repo.getCharacterEventAi(1)).toBe(true)
    expect(repo.getCharacterEventAi(2)).toBe(false)
    repo.setCharacterEventAi(1, false)
    expect(repo.getCharacterEventAi(1)).toBe(false)
  })

  it("eventModelId 未设置为 null，set/清除往返", () => {
    const repo = setup()
    expect(repo.getEventModelId()).toBeNull()
    repo.setEventModelId("model-1")
    expect(repo.getEventModelId()).toBe("model-1")
    repo.setEventModelId(null)
    expect(repo.getEventModelId()).toBeNull()
  })
})
