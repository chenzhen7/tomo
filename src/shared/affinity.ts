/**
 * 亲密度契约（唯一事实源）：阶段阈值、计分权重、里程碑、视图类型与 Prompt 文案。
 *
 * 主进程与渲染进程共用本文件。**只存累计分值**，阶段由 `affinityStageOf` 纯函数派生；
 * 分值只增不减，没有衰减与上限。规则见 docs/contracts/亲密度契约.md。
 */

import type { AbstractEvent } from "./events"

// ---------------------------------------------------------------- 阶段

export const AFFINITY_STAGES = [
  "acquaintance",
  "familiar",
  "close",
  "trusted",
  "intimate",
  "bonded",
] as const

export type AffinityStage = (typeof AFFINITY_STAGES)[number]

/**
 * 每个阶段的阈值与注入 Prompt 的行为提示。
 *
 * Prompt 只注入阶段名与这一段文案，**不注入分值/进度**：阶段不变时 system 前缀不变，
 * 聊天前缀缓存不会因为每轮 +1 而失效。
 */
export const AFFINITY_STAGE_META: Record<
  AffinityStage,
  { label: string; threshold: number; prompt: string }
> = {
  acquaintance: {
    label: "初识",
    threshold: 0,
    prompt: "你们刚刚认识，还处在「初识」阶段。保持礼貌和适度距离，不要过度打探用户。",
  },
  familiar: {
    label: "熟悉",
    threshold: 100,
    prompt: "你们已经「熟悉」，会自然寒暄；可以记住并提起用户说过的小事，语气比初识放松。",
  },
  close: {
    label: "亲近",
    threshold: 300,
    prompt: "你们处在「亲近」阶段。语气放松，不必一直客气；可以主动关心近况，但不要连续追问。",
  },
  trusted: {
    label: "信赖",
    threshold: 700,
    prompt: "你们互相信赖。可以表达自己的看法和情绪，不必总是附和；偶尔开点小玩笑。",
  },
  intimate: {
    label: "亲密",
    threshold: 1500,
    prompt: "你们已经很亲密。会有明显的偏爱，可以撒娇、吃醋、闹小情绪，但见好就收。",
  },
  bonded: {
    label: "羁绊",
    threshold: 3000,
    prompt: "你们的关系是长期的「羁绊」。默认用户会在，语气笃定、松弛，不需要反复确认关系。",
  },
}

export function isAffinityStage(v: unknown): v is AffinityStage {
  return typeof v === "string" && (AFFINITY_STAGES as readonly string[]).includes(v)
}

export function affinityStageOf(score: number): AffinityStage {
  let stage: AffinityStage = "acquaintance"
  for (const key of AFFINITY_STAGES) {
    if (score >= AFFINITY_STAGE_META[key].threshold) stage = key
    else break
  }
  return stage
}

/** 注入聊天 / 事件台词 Prompt 的关系段；阶段固定，缓存友好 */
export function relationshipPrompt(stage: AffinityStage): string {
  return `【关系阶段】\n${AFFINITY_STAGE_META[stage].prompt}`
}

// ---------------------------------------------------------------- 计分

/**
 * 陪伴语义事件的分值；不在表里的事件不计分（高频工具/文件事件刻意排除）。
 * 每次触发都计，不去重、不设上限。
 */
export const AFFINITY_EVENT_POINTS: Partial<Record<AbstractEvent, number>> = {
  "prompt-submit": 1,
  "turn-complete": 2,
  "task-completed": 2,
  "turn-failure": 1,
  "session-error": 1,
  "session-start": 1,
}

/** 每次成功生成（发送 / 重答 / 编辑重生成）的基础分 */
export const AFFINITY_GENERATION_POINTS = 1

// ---------------------------------------------------------------- 里程碑

export const AFFINITY_MILESTONES = [
  {
    key: "first-chat",
    label: "初次对话",
    description: "完成第一次对话",
    points: 10,
  },
  {
    key: "chat-100",
    label: "一百轮对话",
    description: "累计完成 100 轮对话",
    points: 30,
  },
  {
    key: "chat-500",
    label: "五百轮对话",
    description: "累计完成 500 轮对话",
    points: 100,
  },
  {
    key: "chat-1000",
    label: "一千轮对话",
    description: "累计完成 1000 轮对话",
    points: 200,
  },
  {
    key: "active-7",
    label: "相伴七日",
    description: "累计陪伴 7 个活跃日",
    points: 30,
  },
  {
    key: "active-30",
    label: "相伴三十日",
    description: "累计陪伴 30 个活跃日",
    points: 150,
  },
  {
    key: "first-task-completed",
    label: "第一次完成任务",
    description: "首次陪 Agent 完成任务",
    points: 10,
  },
  {
    key: "first-session",
    label: "第一次开启会话",
    description: "首次陪 Agent 开始一次会话",
    points: 5,
  },
  {
    key: "first-voice",
    label: "第一次听见她的声音",
    description: "首次合成角色语音",
    points: 10,
  },
  {
    key: "first-sticker",
    label: "第一次收到贴纸",
    description: "首次收到角色发来的贴纸",
    points: 5,
  },
  {
    key: "first-failure",
    label: "第一次一起扛过失败",
    description: "首次遇到 Agent 回复失败或会话出错",
    points: 5,
  },
  {
    key: "days-30",
    label: "认识满三十天",
    description: "认识满 30 天",
    points: 20,
  },
  {
    key: "days-100",
    label: "认识满一百天",
    description: "认识满 100 天",
    points: 50,
  },
  {
    key: "first-late-night",
    label: "第一次陪你熬夜",
    description: "本地 0:00–5:00 期间有过互动",
    points: 10,
  },
] as const

export type AffinityMilestoneKey = (typeof AFFINITY_MILESTONES)[number]["key"]

export interface AffinityMilestoneDefinition {
  key: AffinityMilestoneKey
  label: string
  description: string
  points: number
}

const MILESTONE_BY_KEY = new Map(
  AFFINITY_MILESTONES.map((definition) => [definition.key, definition]),
)

export function affinityMilestone(key: AffinityMilestoneKey): AffinityMilestoneDefinition {
  const definition = MILESTONE_BY_KEY.get(key)
  if (!definition) throw new Error(`未知的亲密度里程碑：${key}`)
  return definition
}

export function isAffinityMilestoneKey(v: unknown): v is AffinityMilestoneKey {
  return typeof v === "string" && MILESTONE_BY_KEY.has(v as AffinityMilestoneKey)
}

/** 里程碑判定上下文：计数器 + 本次观察到的首次标记 + 已达成集合 */
export interface AffinityMilestoneContext {
  chatRounds: number
  activeDays: number
  daysSinceCreated: number
  firstTaskCompleted: boolean
  firstSessionStarted: boolean
  firstVoice: boolean
  firstSticker: boolean
  firstFailure: boolean
  firstLateNight: boolean
  achieved: ReadonlySet<AffinityMilestoneKey>
}

function milestoneReached(
  key: AffinityMilestoneKey,
  ctx: AffinityMilestoneContext,
): boolean {
  switch (key) {
    case "first-chat":
      return ctx.chatRounds >= 1
    case "chat-100":
      return ctx.chatRounds >= 100
    case "chat-500":
      return ctx.chatRounds >= 500
    case "chat-1000":
      return ctx.chatRounds >= 1000
    case "active-7":
      return ctx.activeDays >= 7
    case "active-30":
      return ctx.activeDays >= 30
    case "first-task-completed":
      return ctx.firstTaskCompleted
    case "first-session":
      return ctx.firstSessionStarted
    case "first-voice":
      return ctx.firstVoice
    case "first-sticker":
      return ctx.firstSticker
    case "first-failure":
      return ctx.firstFailure
    case "days-30":
      return ctx.daysSinceCreated >= 30
    case "days-100":
      return ctx.daysSinceCreated >= 100
    case "first-late-night":
      return ctx.firstLateNight
    default:
      return false
  }
}

/** 本次观察新解锁的里程碑（未达成且条件成立的） */
export function affinityUnlockedMilestones(
  ctx: AffinityMilestoneContext,
): AffinityMilestoneKey[] {
  return AFFINITY_MILESTONES.filter(
    ({ key }) => !ctx.achieved.has(key) && milestoneReached(key, ctx),
  ).map(({ key }) => key)
}

// ---------------------------------------------------------------- 视图

export interface AffinityView {
  characterId: number
  score: number
  stage: AffinityStage
  /** 下一阶段阈值；最高阶段为 null */
  nextThreshold: number | null
  /** 距下一阶段还差多少分；最高阶段为 0 */
  toNext: number
  /** 当前阶段内的进度 0–100；最高阶段为 100 */
  progressPercent: number
  chatRounds: number
  activeDays: number
}

export interface AffinityMilestoneView extends AffinityMilestoneDefinition {
  /** ISO；null = 未达成 */
  achievedAt: string | null
}

export interface AffinityPanelView extends AffinityView {
  milestones: AffinityMilestoneView[]
}

/** 一次计分的结果；`unlocked` 只含本次新解锁的项 */
export interface AffinityChange {
  view: AffinityView
  previousStage: AffinityStage
  unlocked: AffinityMilestoneKey[]
}

/** 由分值/计数器算出视图，阶段与进度不落库 */
export function makeAffinityView(input: {
  characterId: number
  score: number
  chatRounds: number
  activeDays: number
}): AffinityView {
  const stage = affinityStageOf(input.score)
  const index = AFFINITY_STAGES.indexOf(stage)
  const nextStage = AFFINITY_STAGES[index + 1]
  const nextThreshold = nextStage ? AFFINITY_STAGE_META[nextStage].threshold : null
  const currentThreshold = AFFINITY_STAGE_META[stage].threshold
  const toNext = nextThreshold === null ? 0 : Math.max(0, nextThreshold - input.score)
  const progressPercent =
    nextThreshold === null
      ? 100
      : Math.min(
          100,
          Math.max(
            0,
            Math.round(
              ((input.score - currentThreshold) / (nextThreshold - currentThreshold)) * 100,
            ),
          ),
        )
  return {
    characterId: input.characterId,
    score: input.score,
    stage,
    nextThreshold,
    toNext,
    progressPercent,
    chatRounds: input.chatRounds,
    activeDays: input.activeDays,
  }
}
