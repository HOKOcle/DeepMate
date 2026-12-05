/**
 * 带版本号的记录读写（规格 §4「每条记录带 version 字段，读到旧版本先做数据迁移再加载」）。
 *
 * 每个 kind 维护一张升级表：version → 升级函数。读出时从记录里的 version 逐级升到 DATA_VERSION；
 * 没有 version 字段的按 0 处理。升级只补字段、不改语义，避免旧数据直接炸在界面里。
 */
import { DATA_VERSION } from './paths.js'
import { readVfsText, writeVfsText } from './vfs.js'

export type RecordKind =
  | 'role'
  | 'cards'
  | 'state'
  | 'chat'
  | 'messages'
  | 'summary'
  | 'settings'
  | 'secret'
  | 'pending'

type Raw = Record<string, unknown>
type Upgrade = (raw: Raw) => Raw

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const asString = (value: unknown) => (typeof value === 'string' ? value : '')
const asNumber = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback
const asBool = (value: unknown) => value === true

/** 0 → 1：补齐规格要求的字段，旧版本缺省值取「未设置」 */
const upgrades: Record<RecordKind, Record<number, Upgrade>> = {
  role: {
    0: (raw) => ({
      ...raw,
      gender: asString(raw.gender),
      tone: asString(raw.tone),
      savesAs: asString(raw.savesAs),
      willSay: asArray(raw.willSay).map(asString),
      wontSay: asArray(raw.wontSay).map(asString),
      opening: asString(raw.opening),
      autoMemory: raw.autoMemory === undefined ? true : asBool(raw.autoMemory),
      createdAt: asNumber(raw.createdAt, Date.now()),
      updatedAt: asNumber(raw.updatedAt, Date.now()),
    }),
  },
  cards: {
    0: (raw) => ({
      ...raw,
      cards: asArray(raw.cards)
        .filter((card): card is Raw => typeof card === 'object' && card !== null)
        .map((card) => ({
          ...card,
          tags: asArray(card.tags).map(asString),
          evidence: asString(card.evidence),
          ctx: asString(card.ctx),
          sourceMsgId: typeof card.sourceMsgId === 'string' ? card.sourceMsgId : null,
          sourceChatId: typeof card.sourceChatId === 'string' ? card.sourceChatId : null,
          weight: asNumber(card.weight, 0.6),
          supersededBy: typeof card.supersededBy === 'string' ? card.supersededBy : null,
          keep: asBool(card.keep),
          enabled: card.enabled === undefined ? true : asBool(card.enabled),
          unverified: asBool(card.unverified),
          archived: asBool(card.archived),
          createdAt: asNumber(card.createdAt, Date.now()),
          lastUsed: asNumber(card.lastUsed, 0),
        })),
    }),
  },
  state: {
    0: (raw) => ({
      ...raw,
      emotions: asArray(raw.emotions).filter((item): item is Raw => typeof item === 'object' && item !== null),
      bond: asNumber(raw.bond, 0.3),
      knots: asArray(raw.knots).filter((item): item is Raw => typeof item === 'object' && item !== null),
      log: asArray(raw.log).filter((item): item is Raw => typeof item === 'object' && item !== null),
    }),
  },
  chat: {
    0: (raw) => ({
      ...raw,
      roleId: asString(raw.roleId),
      title: asString(raw.title),
      createdAt: asNumber(raw.createdAt, Date.now()),
      lastActive: asNumber(raw.lastActive, asNumber(raw.createdAt, Date.now())),
    }),
  },
  messages: {
    0: (raw) => ({
      ...raw,
      messages: asArray(raw.messages).filter(
        (item): item is Raw => typeof item === 'object' && item !== null
      ),
      coveredUpTo: asNumber(raw.coveredUpTo, 0),
    }),
  },
  summary: {
    0: (raw) => ({
      ...raw,
      text: asString(raw.text),
      coveredUpTo: asString(raw.coveredUpTo),
      coveredIndex: asNumber(raw.coveredIndex, 0),
      createdAt: asNumber(raw.createdAt, Date.now()),
    }),
  },
  settings: {
    0: (raw) => ({
      ...raw,
      fontSize: asNumber(raw.fontSize, 14),
      reducedMotion: asBool(raw.reducedMotion),
    }),
  },
  secret: {
    0: (raw) => ({
      ...raw,
      salt: asString(raw.salt),
      iv: asString(raw.iv),
      cipher: asString(raw.cipher),
    }),
  },
  pending: {
    0: (raw) => ({
      ...raw,
      sessions: asArray(raw.sessions),
      progress: asNumber(raw.progress, 0),
    }),
  },
}

const currentVersion = (raw: Raw): number => asNumber(raw.version, 0)

const upgrade = (kind: RecordKind, raw: Raw): Raw => {
  let data = raw
  let version = currentVersion(data)
  // 未来版本的数据保持原样读取，避免升级过程把不认识的字段丢掉。
  while (version < DATA_VERSION) {
    const step = upgrades[kind][version]
    if (!step) {
      break
    }
    data = step(data)
    version += 1
  }
  return { ...data, version: DATA_VERSION }
}

export const readVersioned = async <T>(path: string, kind: RecordKind): Promise<T | null> => {
  const text = await readVfsText(path)
  if (text === null) {
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  return upgrade(kind, raw as Raw) as T
}

export const writeVersioned = async (path: string, value: object): Promise<void> => {
  await writeVfsText(path, JSON.stringify({ ...value, version: DATA_VERSION }))
}

/** 迁移版本号对外暴露，用于存储位置页显示数据格式版本 */
export const dataVersion = DATA_VERSION

export const isVersioned = (value: object): value is { version: number } =>
  Object.hasOwn(value, 'version')
