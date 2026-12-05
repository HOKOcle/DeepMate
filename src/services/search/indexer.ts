/**
 * 原文倒排索引（规格 §6.5）：只存「词 → 消息 id 列表」，不存句子。
 *
 * 分词：主用 Intl.Segmenter 中文分词，再补两字切分与单字兜底，配停用词表；
 * 索引按 chat 分片落到 chats/{chatId}/index/{shard}.json，每片最多 INDEX_BATCH_SIZE 条，
 * 片与片之间用 requestIdleCallback 让出主线程。索引是派生数据，损坏或消息数量对不上就整份重建。
 */
import type { Message } from '../chat/types.js'
import { chatIndexDir, chatIndexPath, chatPath, chatsRoot, messagesPath } from '../storage/paths.js'
import { readVersioned } from '../storage/records.js'
import { listVfs, readVfsText, removeVfs, writeVfsText } from '../storage/vfs.js'

/** 每次最多索引 500 条（规格 §19：分批建立，避免长任务卡住界面） */
export const INDEX_BATCH_SIZE = 500

/** 停用词：分词后丢掉这些没有区分度的词（规格 §10.3） */
const STOPWORDS = new Set([
  '的', '了', '是', '在', '我', '你', '他', '她', '它', '们', '这', '那', '有', '和', '与', '就',
  '都', '也', '很', '还', '又', '再', '才', '只', '被', '把', '给', '对', '从', '到', '向', '于',
  '为', '以', '及', '或', '而', '但', '并', '且', '却', '则', '吗', '呢', '吧', '啊', '呀', '哦',
  '嗯', '哈', '啦', '嘛', '着', '过', '地', '得', '个', '些', '每', '各', '等', '之', '其', '所',
  '一', '不', '没', '会', '能', '要', '想', '说', '问', '是', '有', '上', '下', '里', '中', '外',
  '这', '那', '哪', '谁', '什么', '怎么', '为什么', '如何', '时候', '现在', '今天', '昨天', '明天',
  '那天', '上次', '上回', '之前', '以前', '后来', '当时', '那次', '记得', '那个', '叫什么', '还是',
  '就是', '可以', '但是', '因为', '所以', '如果', '然后', '而且', '不过', '其实', '真的', '已经',
  '一个', '一下', '一点', '有点', '好像', '应该', '可能', '知道', '觉得', '自己', '这样', '那样',
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'is', 'are', 'was', 'were', 'be', 'been', 'i',
  'you', 'he', 'she', 'it', 'we', 'they', 'me', 'my', 'your', 'this', 'that', 'and', 'or', 'but',
  'not', 'no', 'yes', 'do', 'does', 'did', 'have', 'has', 'had', 'can', 'could', 'will', 'would',
  'should', 'may', 'might', 'with', 'for', 'from', 'about', 'as', 'by', 'so', 'if', 'then', 'than',
  'too', 'very', 'just', 'also',
])

const CJK_CHAR = /^[\u3400-\u4dbf\u4e00-\u9fff]$/
const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff]+/g
const LATIN_WORD = /[a-zA-Z0-9]+/g

let segmenter: Intl.Segmenter | null | undefined

const getSegmenter = (): Intl.Segmenter | null => {
  if (segmenter !== undefined) {
    return segmenter
  }
  try {
    segmenter =
      typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
        : null
  } catch {
    segmenter = null
  }
  return segmenter
}

const addToken = (tokens: Set<string>, value: string) => {
  const token = value.trim().toLowerCase()
  if (!token) {
    return
  }
  if (CJK_CHAR.test(token)) {
    if (!STOPWORDS.has(token)) {
      tokens.add(token)
    }
    return
  }
  if (STOPWORDS.has(token)) {
    return
  }
  tokens.add(token)
}

/** 中文串：分词结果（≥2 字）、两字切分、单字兜底三层都进索引，保证 2 字关键词能命中 */
const addChineseRun = (tokens: Set<string>, run: string) => {
  const segment = getSegmenter()
  if (segment) {
    for (const item of segment.segment(run)) {
      if (item.isWordLike && item.segment.length >= 2) {
        addToken(tokens, item.segment)
      }
    }
  }
  for (let index = 0; index < run.length; index += 1) {
    addToken(tokens, run[index])
    if (index + 1 < run.length) {
      const pair = run.slice(index, index + 2)
      // 两个都是停用字的组合没有检索价值
      if (!(STOPWORDS.has(run[index]) && STOPWORDS.has(run[index + 1]))) {
        tokens.add(pair)
      }
    }
  }
}

/** 分词（规格 §10.3）：中文分词 + 两字切分 + 单字兜底 + 停用词；英文/数字整词 */
export const tokenize = (text: string): string[] => {
  const tokens = new Set<string>()
  const normalized = text.normalize('NFKC').toLowerCase()
  for (const run of normalized.match(CJK_RUN) ?? []) {
    addChineseRun(tokens, run)
  }
  for (const word of normalized.match(LATIN_WORD) ?? []) {
    if (word.length >= 2) {
      addToken(tokens, word)
    }
  }
  return [...tokens]
}

/** 只取「词」层：分词结果里 ≥2 字的中文词与英文词，用于关键词抽取与命中排序 */
export const words = (text: string): string[] =>
  tokenize(text).filter((token) => token.length >= 2)

/* ---------------- 索引文件 ---------------- */

type IndexShard = {
  chatId: string
  start: number
  count: number
  total: number
  lastId: string
  postings: Record<string, string[]>
}

type IndexItem = { id: string; text: string }

type MessagesFile = {
  messages?: {
    id?: unknown
    speaker?: unknown
    content?: unknown
    ts?: unknown
    excluded?: unknown
  }[]
}

/** 索引状态：是否已就绪（界面可据此显示「正在建立检索索引」） */
export const indexState = { ready: false, indexing: new Set<string>() }

const parseShard = (text: string | null): IndexShard | null => {
  if (!text) {
    return null
  }
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value !== 'object' || value === null) {
      return null
    }
    const shard = value as Partial<IndexShard>
    if (
      typeof shard.chatId !== 'string' ||
      typeof shard.start !== 'number' ||
      typeof shard.count !== 'number' ||
      typeof shard.total !== 'number' ||
      typeof shard.lastId !== 'string' ||
      typeof shard.postings !== 'object' ||
      shard.postings === null
    ) {
      return null
    }
    return {
      chatId: shard.chatId,
      start: shard.start,
      count: shard.count,
      total: shard.total,
      lastId: shard.lastId,
      postings: shard.postings as Record<string, string[]>,
    }
  } catch {
    return null
  }
}

const messageText = (message: Message): string =>
  message.role === 'user'
    ? message.content
    : message.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

const toItems = (messages: Message[]): IndexItem[] =>
  messages
    .filter((message) => message.excluded !== true)
    .map((message) => ({ id: message.id, text: messageText(message).trim() }))
    .filter((item) => item.text !== '')

/** 让出主线程：分批建索引时每批之间调用（规格 §19） */
const yieldToMain = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => resolve(), { timeout: 500 })
      return
    }
    setTimeout(resolve, 0)
  })

/** 读取已有索引的进度；分片损坏或与消息对不上时清空索引 */
const readIndexProgress = async (
  chatId: string,
  items: IndexItem[]
): Promise<{ indexed: number; ok: boolean }> => {
  const entries = await listVfs(chatIndexDir(chatId))
  const files = entries
    .filter((entry) => entry.kind === 'file' && entry.name.endsWith('.json'))
    .sort((a, b) => a.name.localeCompare(b.name))
  if (files.length === 0) {
    return { indexed: 0, ok: true }
  }
  const text = await readVfsText(files[files.length - 1].path)
  const shard = parseShard(text)
  if (
    !shard ||
    shard.chatId !== chatId ||
    shard.start + shard.count !== shard.total ||
    shard.total > items.length ||
    items[shard.total - 1]?.id !== shard.lastId
  ) {
    return { indexed: 0, ok: false }
  }
  return { indexed: shard.total, ok: true }
}

const buildShard = (chatId: string, items: IndexItem[], start: number, count: number): IndexShard => {
  const postings: Record<string, string[]> = {}
  const end = Math.min(items.length, start + count)
  for (let index = start; index < end; index += 1) {
    const item = items[index]
    for (const token of tokenize(item.text)) {
      const ids = postings[token]
      if (ids) {
        if (ids[ids.length - 1] !== item.id) {
          ids.push(item.id)
        }
      } else {
        postings[token] = [item.id]
      }
    }
  }
  return {
    chatId,
    start,
    count: end - start,
    total: end,
    lastId: items[end - 1]?.id ?? '',
    postings,
  }
}

const writeShard = async (chatId: string, shard: IndexShard): Promise<void> => {
  const index = Math.floor(shard.start / INDEX_BATCH_SIZE)
  await writeVfsText(chatIndexPath(chatId, index), JSON.stringify(shard))
}

/* ---------------- 内存缓存：合并后的 postings ---------------- */

type MergedIndex = { total: number; postings: Map<string, string[]> }

const merged = new Map<string, MergedIndex>()

const loadMerged = async (chatId: string): Promise<MergedIndex> => {
  const cached = merged.get(chatId)
  if (cached) {
    return cached
  }
  const postings = new Map<string, string[]>()
  let total = 0
  for (const entry of await listVfs(chatIndexDir(chatId))) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json')) {
      continue
    }
    const shard = parseShard(await readVfsText(entry.path))
    if (!shard || shard.chatId !== chatId) {
      continue
    }
    total = Math.max(total, shard.total)
    for (const [token, ids] of Object.entries(shard.postings)) {
      const existing = postings.get(token)
      if (existing) {
        existing.push(...ids)
      } else {
        postings.set(token, [...ids])
      }
    }
  }
  const value: MergedIndex = { total, postings }
  merged.set(chatId, value)
  return value
}

/* ---------------- 对外 API ---------------- */

const chatTasks = new Map<string, Promise<void>>()

const buildChatIndex = async (chatId: string, items: IndexItem[]): Promise<void> => {
  const progress = await readIndexProgress(chatId, items)
  if (!progress.ok) {
    // 分片损坏或消息被删改：清空后整份重建，避免断点续建漏内容
    await removeVfs(chatIndexDir(chatId))
    merged.delete(chatId)
  }
  const indexed = progress.ok ? progress.indexed : 0
  if (indexed >= items.length) {
    indexState.ready = true
    return
  }
  indexState.indexing.add(chatId)
  try {
    for (let start = indexed; start < items.length; start += INDEX_BATCH_SIZE) {
      const shard = buildShard(chatId, items, start, INDEX_BATCH_SIZE)
      await writeShard(chatId, shard)
      merged.delete(chatId)
      if (start + INDEX_BATCH_SIZE < items.length) {
        await yieldToMain()
      }
    }
    indexState.ready = true
  } finally {
    indexState.indexing.delete(chatId)
  }
}

/** 同一会话的建索引任务串行，避免两次处理同一批消息交错写分片 */
const runIndexBuild = async (chatId: string, items: IndexItem[]): Promise<void> => {
  const running = chatTasks.get(chatId)
  if (running) {
    await running.catch(() => undefined)
  }
  const task = buildChatIndex(chatId, items)
  chatTasks.set(chatId, task)
  try {
    await task
  } finally {
    if (chatTasks.get(chatId) === task) {
      chatTasks.delete(chatId)
    }
  }
}

/** 分批建立/增量更新会话索引；消息被删改时自动整份重建 */
export const ensureChatIndex = async (chatId: string, messages: Message[]): Promise<void> => {
  await runIndexBuild(chatId, toItems(messages))
}

const loadMessagesFile = async (chatId: string): Promise<IndexItem[]> => {
  const file = await readVersioned<MessagesFile>(messagesPath(chatId), 'messages')
  const items: IndexItem[] = []
  for (const message of file?.messages ?? []) {
    if (message.excluded === true || typeof message.id !== 'string') {
      continue
    }
    const text = typeof message.content === 'string' ? message.content.trim() : ''
    if (text) {
      items.push({ id: message.id, text })
    }
  }
  return items
}

/** 从磁盘读 messages.json 建索引：检索前不依赖 store 里是否已加载该会话 */
export const ensureChatIndexFromStorage = async (chatId: string): Promise<void> => {
  await runIndexBuild(chatId, await loadMessagesFile(chatId))
}

/** 某个角色名下的全部会话 id */
export const chatsOfRole = async (roleId: string): Promise<string[]> => {
  const ids: string[] = []
  for (const entry of await listVfs(chatsRoot)) {
    if (entry.kind !== 'directory') {
      continue
    }
    const chat = await readVersioned<{ roleId?: string }>(chatPath(entry.name), 'chat')
    if (chat?.roleId === roleId) {
      ids.push(entry.name)
    }
  }
  return ids
}

/** 重建某个角色全部会话的索引（索引损坏、或用户手动触发时） */
export const rebuildRoleIndex = async (roleId: string): Promise<void> => {
  for (const chatId of await chatsOfRole(roleId)) {
    await removeVfs(chatIndexDir(chatId))
    merged.delete(chatId)
    await buildChatIndex(chatId, await loadMessagesFile(chatId))
  }
}

/**
 * 用关键词查索引：返回 消息 id → 命中分。
 * 两字词权重 2、单字兜底权重 1；同一消息命中词越多分越高。
 */
export const searchIndex = async (
  chatId: string,
  tokens: string[]
): Promise<Map<string, number>> => {
  const scores = new Map<string, number>()
  if (tokens.length === 0) {
    return scores
  }
  let index: MergedIndex
  try {
    index = await loadMerged(chatId)
  } catch {
    return scores
  }
  for (const token of tokens) {
    const weight = token.length >= 2 ? 2 : 1
    for (const id of index.postings.get(token) ?? []) {
      scores.set(id, (scores.get(id) ?? 0) + weight)
    }
  }
  return scores
}

/** 索引里已经收录的消息数（调试/测试用） */
export const indexedCount = async (chatId: string): Promise<number> => (await loadMerged(chatId)).total

/** 清空某个会话的索引（重建或清空数据时用） */
export const clearChatIndex = async (chatId: string): Promise<void> => {
  merged.delete(chatId)
  await removeVfs(chatIndexDir(chatId))
}
