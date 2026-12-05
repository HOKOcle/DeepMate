/** 情感陪伴层的数据模型（规格 §4 ~ §10）。 */

/** 情绪类型固定八种（规格 §9.1） */
export const EMOTION_TYPES = [
  '平静',
  '开心',
  '低落',
  '委屈',
  '生气',
  '想念',
  '不安',
  '得意',
] as const

export type EmotionType = (typeof EMOTION_TYPES)[number]

/** 单条情绪：类型 + 强度（0–1）+ 起因 */
export type Emotion = {
  type: EmotionType
  intensity: number
  cause: string
  /** 该强度对应的时间戳，衰减按它起算（规格 §9.2） */
  since: number
}

/** 心结阶段：刚产生冷淡 → 24 小时后挑明 → 72 小时未解转闷气 → 软化 → 已解开 */
export type KnotState = 'cold' | 'raised' | 'sulking' | 'softened' | 'resolved'

export type Knot = {
  id: string
  cause: string
  createdAt: number
  state: KnotState
  /** 进入当前阶段的时间 */
  updatedAt: number
  resolvedAt?: number
}

/** 最近变化时间线的一条记录（规格 §9.5：显示最近 20 条） */
export type StateLogEntry = {
  at: number
  /** 触发事件，写成词 */
  event: string
  emotions: string
  bond: number
}

export type RoleState = {
  version: number
  emotions: Emotion[]
  /** 亲近 0–1 */
  bond: number
  knots: Knot[]
  log: StateLogEntry[]
}

/** 记忆维度，九个（规格 §6.1） */
export const CARD_TYPES = [
  '偏好',
  '日常',
  '人际',
  '我们',
  '经历',
  '目标',
  '沟通方式',
  '特性',
  '情绪支持',
] as const

export type CardType = (typeof CARD_TYPES)[number]

export type MemoryCard = {
  id: string
  roleId: string
  type: CardType
  text: string
  tags: string[]
  /** 逐字引用原文片段；对不上原文的卡片不得进入默认检索 */
  evidence: string
  /** 当时可观察的样子，只记看到的，可空 */
  ctx: string
  sourceMsgId: string | null
  /** 卡片从哪个会话提取；null = 旧数据/手动卡，视为公共卡 */
  sourceChatId: string | null
  weight: number
  /** 被哪张新卡取代；非 null 时读取跳过 */
  supersededBy: string | null
  /** 用户手动 pin，不衰减 */
  keep: boolean
  createdAt: number
  lastUsed: number
  /** 手动停用 */
  enabled: boolean
  /** evidence 校验失败：降权保留，不进入默认检索 */
  unverified: boolean
  /** 超出 1000 张上限后归档：文件保留，不参与检索 */
  archived: boolean
}

export type Role = {
  version: number
  id: string
  name: string
  /** 头像文件名（roles/{id}/avatar）；空串时用纯色块 + 名字首字 */
  avatar: string
  gender: string
  /** 自由文本人设 */
  persona: string
  /** 说话方式：句尾、称呼、节奏 */
  tone: string
  /** 她怎么称呼用户 */
  savesAs: string
  willSay: string[]
  wontSay: string[]
  /** 首次开口 */
  opening: string
  /** 自动记忆开关（可按角色单独设） */
  autoMemory: boolean
  createdAt: number
  updatedAt: number
}

export type Summary = {
  version: number
  chatId: string
  /** 分支前缀 SHA-256 指纹 */
  branchHash: string
  text: string
  /** 摘要覆盖到的消息 id 与时间（此前的内容不再逐字放进请求） */
  coveredUpTo: string
  coveredIndex: number
  createdAt: number
}

/** 角色状态词的显示映射（规格 §9.5：写成词，不写数字） */
export const describeEmotion = (emotion: Emotion | undefined): string => {
  if (!emotion || emotion.intensity < 0.15) {
    return '平静'
  }
  const level = emotion.intensity >= 0.75 ? '很强' : emotion.intensity >= 0.45 ? '明显' : '淡淡'
  return `${level}的${emotion.type}`
}

export const describeBond = (bond: number): string => {
  if (bond >= 0.85) {
    return '很亲近'
  }
  if (bond >= 0.65) {
    return '亲近'
  }
  if (bond >= 0.45) {
    return '有些熟'
  }
  if (bond >= 0.25) {
    return '还客气'
  }
  return '生疏'
}
