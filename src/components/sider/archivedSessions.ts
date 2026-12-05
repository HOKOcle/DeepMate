/**
 * 已归档会话（规格 §11.4）：归档只是从抽屉会话列表里隐藏，不改存储层。
 *
 * SessionSummary 没有 archived 字段（存储层由 lead 维护，不改），因此在本地
 * localStorage 记一份「会话 id → 归档时间」的清单；归档后从列表隐藏，可在抽屉底部
 * 「已归档」折叠区恢复。换设备/清缓存会丢失这份清单，但会话本身不受影响。
 */
import { create } from 'zustand'

const STORAGE_KEY = 'remember2:archived-sessions'

type ArchivedMap = Record<string, number>

type ArchivedState = { archived: ArchivedMap }

const readArchived = (): ArchivedMap => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {}
    }
    const result: ArchivedMap = {}
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        result[id] = value
      }
    }
    return result
  } catch {
    return {}
  }
}

const writeArchived = (archived: ArchivedMap) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(archived))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

export const useArchivedSessions = create<ArchivedState>(() => ({ archived: readArchived() }))

export const archiveSession = (sessionId: string) => {
  useArchivedSessions.setState((state) => {
    if (state.archived[sessionId] !== undefined) {
      return state
    }
    const archived = { ...state.archived, [sessionId]: Date.now() }
    writeArchived(archived)
    return { archived }
  })
}

export const restoreSession = (sessionId: string) => {
  useArchivedSessions.setState((state) => {
    if (state.archived[sessionId] === undefined) {
      return state
    }
    const archived = Object.fromEntries(
      Object.entries(state.archived).filter(([id]) => id !== sessionId)
    )
    writeArchived(archived)
    return { archived }
  })
}

/** 删掉的会话从归档清单里剔除，避免长期留下无效 id */
export const pruneArchivedSessions = (existingIds: ReadonlySet<string>) => {
  useArchivedSessions.setState((state) => {
    const entries = Object.entries(state.archived).filter(([id]) => existingIds.has(id))
    if (entries.length === Object.keys(state.archived).length) {
      return state
    }
    const archived = Object.fromEntries(entries)
    writeArchived(archived)
    return { archived }
  })
}
