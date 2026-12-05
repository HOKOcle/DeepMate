/** 记忆服务文案（键名以 memory 开头，避免与上游 en.ts/zh.ts 的键冲突）。中英各一份，缺英文时回落中文。 */

export const memoryZh = {
  /** 聊天顶部摘要提示（规格 §8）：淡提示，点开可看 */
  memorySummaryHint: '早前对话已整理成摘要，点开可看',
  memorySummaryTitle: '对话摘要',
  memorySummaryEmpty: '还没有可看的摘要',
  /** 记忆提取失败时的轻提示；按规格 §11.8 记忆写入不弹通知，只在需要时用行内文字 */
  memoryExtractFailed: '这次没记住，下次再试',
  memoryRetrieveFailed: '记忆读取失败，已使用默认维度',
} as const

export const memoryEn = {
  memorySummaryHint: 'Earlier conversation has been summarized. Tap to view.',
  memorySummaryTitle: 'Conversation summary',
  memorySummaryEmpty: 'No summary yet',
  memoryExtractFailed: 'Nothing was saved this time; it will retry next round',
  memoryRetrieveFailed: 'Memory lookup failed; default dimension used',
} as const
