/**
 * 原文检索（规格 §6.5）：本地倒排索引，两边说话人都搜，取前 3 段、每段截 300 字，
 * 带 `YYYY-MM-DD HH:MM` 与说话人。检索不到时由调用方明确告知模型「没有检索到相关记录」。
 *
 * 触发条件：用户发言含「上次 / 那天 / 你说过 / 之前 / 记得 / 那个叫什么」，
 * 或捞到的记忆卡为 0 张，或问的细节在卡片里只有结论没有过程（启发式，见 shouldSearchRaw）。
 */
import { formatDateTime } from '../../utils/format.js'
import { messagesPath } from '../storage/paths.js'
import { readVersioned } from '../storage/records.js'
import {
  chatsOfRole,
  ensureChatIndexFromStorage,
  searchIndex,
  tokenize,
  words,
} from './indexer.js'

/** 每段截断字数（规格 §6.5） */
const EXCERPT_LENGTH = 300
/** 最多返回段数（规格 §6.5） */
const EXCERPT_LIMIT = 3
/** 关键词上限 */
const KEYWORD_LIMIT = 6

export type RawExcerpt = {
  /** `[2026-12-02 23:14] 用户：...` */
  line: string
  messageId: string
  ts: number
  speaker: 'user' | 'assistant'
}

export type RawSearchResult = {
  /** 是否触发过检索（触发条件见规格 §6.5） */
  attempted: boolean
  excerpts: RawExcerpt[]
  /** 抽出的检索词，写进提示词便于说明 */
  keywords: string[]
}

type RawMessage = {
  id: string
  speaker: 'user' | 'assistant'
  content: string
  ts: number
  excluded?: boolean
}

type MessagesFile = { messages?: RawMessage[] }

/* ---------------- 触发条件 ---------------- */

/** 规格 §6.5 的锚点词；补几个同义说法，本地检索很便宜，多搜一次不亏 */
const ANCHOR = /(上次|那天|你说过|之前|记得|那个叫什么|上回|那次|以前|还记得|当时)/
/** 追问过程/细节的说法：用于「卡片只有结论没有过程」的启发式判断 */
const DETAIL_ASK = /(怎么|为什么|如何|具体|细节|过程|后来|之后|然后|发生了什么|怎么回事|什么时候|在哪里|哪一天|谁)/

export const shouldSearchRaw = (question: string, cardCount: number): boolean => {
  const text = question.trim()
  if (!text) {
    return false
  }
  if (ANCHOR.test(text)) {
    return true
  }
  if (cardCount === 0) {
    return true
  }
  // 卡片很少又是在追问过程：卡片里大概只有结论，补一次原文检索
  return cardCount < 3 && text.length > 8 && DETAIL_ASK.test(text)
}

/* ---------------- 关键词抽取 ---------------- */

/** 去掉「上次」「那天」「你说过」这类没有区分度的锚点短语（规格 §6.5） */
const ANCHOR_PHRASES: RegExp[] = [
  /(?:你|我)?(?:上次|上回|那次|那天|之前|以前|当时|后来)(?:说|提|讲|聊)?(?:过)?/g,
  /你还?记得吗?/g,
  /你(?:说|讲|提)过的?/g,
  /那个叫什么(?:来着)?/g,
  /叫什么来着/g,
  /记得/g,
]

const stripAnchors = (question: string): string =>
  ANCHOR_PHRASES.reduce((text, pattern) => text.replace(pattern, ' '), question)

/**
 * 抽关键词：名词优先无法真做词性标注，这里用「长词优先」近似
 * （中文里 2 字以上的实体词通常就是名词），长度相同时保留出现顺序；都不行时退回单字。
 * 含虚词的字串（如「的事」这类两字切分）没有区分度，直接丢掉。
 */
const NOISE_CHARS =
  /[的了是我你他她它这那个吗呢吧啊呀哦嗯哈啦嘛着过地得就都也很还又再才被把给对从到向于为以及或而但并且却则之其每各等些上中里来去]/u

export const extractKeywords = (question: string): string[] => {
  const cleaned = stripAnchors(question)
  const wordTokens = [...new Set(words(cleaned))].filter(
    (token) => !NOISE_CHARS.test(token)
  )
  if (wordTokens.length > 0) {
    return wordTokens.sort((a, b) => b.length - a.length).slice(0, KEYWORD_LIMIT)
  }
  const charTokens = [...new Set(tokenize(cleaned).filter((token) => token.length === 1))].filter(
    (token) => !NOISE_CHARS.test(token)
  )
  return charTokens.slice(0, KEYWORD_LIMIT)
}

/* ---------------- 原文片段 ---------------- */

const loadMessages = async (chatId: string): Promise<RawMessage[]> => {
  const file = await readVersioned<MessagesFile>(messagesPath(chatId), 'messages')
  const messages: RawMessage[] = []
  for (const message of file?.messages ?? []) {
    if (message.excluded === true || typeof message.content !== 'string') {
      continue
    }
    const content = message.content.trim()
    if (!content) {
      continue
    }
    messages.push({
      id: message.id,
      speaker: message.speaker === 'assistant' ? 'assistant' : 'user',
      content,
      ts: typeof message.ts === 'number' ? message.ts : 0,
    })
  }
  return messages
}

/** 每段截 300 字：尽量让第一个关键词落在片段里 */
const excerptText = (content: string, keywords: string[]): string => {
  let hit = -1
  for (const keyword of keywords) {
    const index = content.indexOf(keyword)
    if (index >= 0 && (hit < 0 || index < hit)) {
      hit = index
    }
  }
  const start = hit <= 80 ? 0 : hit - 80
  const end = Math.min(content.length, start + EXCERPT_LENGTH)
  const body = content.slice(start, end)
  return `${start > 0 ? '…' : ''}${body}${end < content.length ? '…' : ''}`
}

const toExcerpt = (message: RawMessage, keywords: string[]): RawExcerpt => {
  const time = formatDateTime(message.ts) ?? ''
  const speaker = message.speaker === 'user' ? '用户' : '你'
  return {
    line: `[${time}] ${speaker}：${excerptText(message.content, keywords)}`,
    messageId: message.id,
    ts: message.ts,
    speaker: message.speaker,
  }
}

type ScoredMessage = { message: RawMessage; score: number }

const collectExcerpts = async (
  chatId: string,
  keywords: string[]
): Promise<ScoredMessage[]> => {
  await ensureChatIndexFromStorage(chatId)
  const scores = await searchIndex(chatId, keywords)
  if (scores.size === 0) {
    return []
  }
  const messages = await loadMessages(chatId)
  const scored: ScoredMessage[] = []
  for (const message of messages) {
    const score = scores.get(message.id)
    if (score !== undefined) {
      scored.push({ message, score })
    }
  }
  return scored.sort((a, b) => b.score - a.score || b.message.ts - a.message.ts)
}

/**
 * 检索原文：关键词 → 倒排索引 → 按命中分排序取前 3 段。
 * `speaker` 不作为过滤条件，用户和角色两边都搜（规格 §6.5）。
 */
export const searchRawMessages = async (
  _roleId: string,
  question: string,
  chatId: string,
  signal?: AbortSignal
): Promise<RawSearchResult> => {
  const keywords = extractKeywords(question)
  if (keywords.length === 0) {
    return { attempted: true, excerpts: [], keywords: [] }
  }
  if (signal?.aborted) {
    return { attempted: true, excerpts: [], keywords }
  }
  const scored = await collectExcerpts(chatId, keywords)
  return {
    attempted: true,
    excerpts: scored.slice(0, EXCERPT_LIMIT).map(({ message }) => toExcerpt(message, keywords)),
    keywords,
  }
}

/** 模型可通过 search_history(keyword) 追加检索：跨该角色全部会话，取前 3 段 */
export const searchRawByKeyword = async (
  roleId: string,
  keyword: string,
  signal?: AbortSignal
): Promise<RawExcerpt[]> => {
  const keywords = extractKeywords(keyword)
  if (keywords.length === 0) {
    return []
  }
  const results: ScoredMessage[] = []
  for (const chatId of await chatsOfRole(roleId)) {
    if (signal?.aborted) {
      break
    }
    results.push(...(await collectExcerpts(chatId, keywords)))
  }
  return results
    .sort((a, b) => b.score - a.score || b.message.ts - a.message.ts)
    .slice(0, EXCERPT_LIMIT)
    .map(({ message }) => toExcerpt(message, keywords))
}
