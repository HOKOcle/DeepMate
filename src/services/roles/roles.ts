/**
 * 角色卡（规格 §5）：人设独立于聊天记录存放，导入历史、清空会话都不碰 roles/。
 *
 * 落盘：roles/{roleId}/role.json；头像原件 roles/{roleId}/avatar。
 */
import { create } from 'zustand'
import { useCards } from '../memory/cards.js'
import { createId } from '../../utils/id.js'
import { CARD_TYPES, type Role } from '../companion/types.js'
import { avatarPath, roleDir, rolePath, rolesRoot } from '../storage/paths.js'
import { readVersioned, writeVersioned } from '../storage/records.js'
import { listVfs, readVfsBlob, removeVfs, writeVfsBlob } from '../storage/vfs.js'

export type RoleInput = {
  name: string
  gender?: string
  persona?: string
  tone?: string
  savesAs?: string
  willSay?: string[]
  wontSay?: string[]
  opening?: string
  autoMemory?: boolean
  /** 新建角色时附带的头像（data URL 或 Blob） */
  avatarBlob?: Blob | null
}

export type RoleExport = { format: 'remember2.role'; version: number; role: Role; avatar: string | null }

type RolesState = {
  ready: boolean
  error: boolean
  roles: Role[]
  /** 当前角色；新建对话必须先用它 */
  activeRoleId: string | null
}

export const useRoles = create<RolesState>(() => ({
  ready: false,
  error: false,
  roles: [],
  activeRoleId: null,
}))

const { getState: get, setState: set } = useRoles

/** 默认示例角色：第一次打开没有角色卡时写入一张，避免「必须先选角色但没有角色」的死锁。
 *  用户可以改、可以删，删光后会再次出现。 */
const sampleRole = (): Role => {
  const now = Date.now()
  return {
    version: 0,
    id: createId(),
    name: '小满',
    avatar: '',
    gender: '女',
    persona:
      '住在一座南方小城，做着一份朝九晚五的工作。说话不急，习惯先听完再回答。对气味和天气很敏感，会记住别人随口提过的小事。不喜欢说教，也不假装什么都懂。',
    tone: '句子偏短，句尾常带「嗯」「呀」；不用敬语；称呼对方时直接叫名字，偶尔叫「你」；心情好的时候会连着说好几句。',
    savesAs: '你',
    willSay: [
      '嗯，我在。你慢慢说。',
      '这件事你上次提过一句，我记着呢。',
      '要不要先歇一会儿，剩下的明天再想。',
    ],
    wontSay: [
      '作为一个人工智能，我不能……',
      '建议你咨询专业人士。',
      '亲爱的用户，很高兴为您服务。',
    ],
    opening: '你来啦。',
    autoMemory: true,
    createdAt: now,
    updatedAt: now,
  }
}

const normalizeRole = (role: Role): Role => ({
  ...role,
  willSay: role.willSay.slice(0, 3),
  wontSay: role.wontSay.slice(0, 3),
  avatar: role.avatar ?? '',
  name: role.name || '未命名角色',
})

export const loadRoles = async (): Promise<void> => {
  try {
    const roles: Role[] = []
    for (const entry of await listVfs(rolesRoot)) {
      if (entry.kind !== 'directory') {
        continue
      }
      const role = await readVersioned<Role>(rolePath(entry.name), 'role')
      if (role) {
        roles.push(normalizeRole(role))
      }
    }
    if (roles.length === 0) {
      const role = sampleRole()
      await writeVersioned(rolePath(role.id), role)
      // 卡片文件先建好，记忆页与提取流程不必处理「文件不存在」
      await writeVersioned(`roles/${role.id}/cards.json`, { cards: [] })
      roles.push(role)
    }
    roles.sort((a, b) => b.updatedAt - a.updatedAt)
    const saved = get().activeRoleId
    set({
      ready: true,
      error: false,
      roles,
      activeRoleId: saved && roles.some((role) => role.id === saved) ? saved : roles[0].id,
    })
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('[roles] load failed', error)
    set({ ready: true, error: true })
  }
}

export const getRole = (id: string | null | undefined): Role | undefined =>
  id ? get().roles.find((role) => role.id === id) : undefined

export const activeRole = (): Role | undefined => getRole(get().activeRoleId)

/** 当前角色 id；新建对话必须用它（规格 §5） */
export const activeRoleId = (): string | null => get().activeRoleId

export const setActiveRole = (id: string) => {
  if (get().roles.some((role) => role.id === id)) {
    // 不同角色的记忆卡必须完全隔离：切换时先清掉上一角色的内存缓存
    useCards.setState({ roleId: null, cards: [], ready: false })
    set({ activeRoleId: id })
  }
}

const parseAvatar = async (blob: Blob): Promise<string> => blob.type || 'image/png'

const writeAvatar = async (roleId: string, blob: Blob): Promise<string> => {
  await writeVfsBlob(avatarPath(roleId), blob)
  return parseAvatar(blob)
}

export const createRole = async (input: RoleInput): Promise<Role> => {
  const now = Date.now()
  const role: Role = {
    version: 0,
    id: createId(),
    name: input.name.trim() || '未命名角色',
    avatar: '',
    gender: input.gender ?? '',
    persona: input.persona ?? '',
    tone: input.tone ?? '',
    savesAs: input.savesAs ?? '你',
    willSay: (input.willSay ?? []).filter((line) => line.trim()).slice(0, 3),
    wontSay: (input.wontSay ?? []).filter((line) => line.trim()).slice(0, 3),
    opening: input.opening ?? '',
    autoMemory: input.autoMemory ?? true,
    createdAt: now,
    updatedAt: now,
  }
  if (input.avatarBlob) {
    role.avatar = await writeAvatar(role.id, input.avatarBlob)
  }
  await writeVersioned(rolePath(role.id), role)
  await writeVersioned(`roles/${role.id}/cards.json`, { cards: [] })
  set((state) => ({ roles: [role, ...state.roles], activeRoleId: role.id }))
  return role
}

export const updateRole = async (id: string, patch: Partial<RoleInput>): Promise<void> => {
  const existing = getRole(id)
  if (!existing) {
    return
  }
  const role: Role = {
    ...existing,
    ...(patch.name === undefined ? {} : { name: patch.name.trim() || existing.name }),
    ...(patch.gender === undefined ? {} : { gender: patch.gender }),
    ...(patch.persona === undefined ? {} : { persona: patch.persona }),
    ...(patch.tone === undefined ? {} : { tone: patch.tone }),
    ...(patch.savesAs === undefined ? {} : { savesAs: patch.savesAs }),
    ...(patch.willSay === undefined
      ? {}
      : { willSay: patch.willSay.filter((line) => line.trim()).slice(0, 3) }),
    ...(patch.wontSay === undefined
      ? {}
      : { wontSay: patch.wontSay.filter((line) => line.trim()).slice(0, 3) }),
    ...(patch.opening === undefined ? {} : { opening: patch.opening }),
    ...(patch.autoMemory === undefined ? {} : { autoMemory: patch.autoMemory }),
    updatedAt: Date.now(),
  }
  if (patch.avatarBlob) {
    role.avatar = await writeAvatar(id, patch.avatarBlob)
  }
  await writeVersioned(rolePath(id), role)
  set((state) => ({
    roles: state.roles.map((item) => (item.id === id ? role : item)),
  }))
}

/** 删除角色：连同 cards.json、state.json、avatar 与所属会话一起清理 */
export const deleteRole = async (id: string): Promise<void> => {
  await removeVfs(roleDir(id))
  set((state) => {
    const roles = state.roles.filter((role) => role.id !== id)
    return {
      roles,
      activeRoleId: state.activeRoleId === id ? (roles[0]?.id ?? null) : state.activeRoleId,
    }
  })
}

export const roleAvatarUrl = async (role: Role): Promise<string | null> => {
  if (!role.avatar) {
    return null
  }
  const blob = await readVfsBlob(avatarPath(role.id))
  return blob ? URL.createObjectURL(blob) : null
}

/** 导出单张角色卡（规格 §5 支持单张导出/导入 JSON） */
export const exportRole = async (id: string): Promise<RoleExport | null> => {
  const role = getRole(id)
  if (!role) {
    return null
  }
  const blob = role.avatar ? await readVfsBlob(avatarPath(id)) : null
  const avatar = blob ? await blobToDataUrl(blob) : null
  return { format: 'remember2.role', version: 1 as const, role, avatar }
}

const blobToDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('read avatar failed'))
    reader.readAsDataURL(blob)
  })

const dataUrlToBlob = async (dataUrl: string): Promise<Blob> => (await fetch(dataUrl)).blob()

/** 导入角色卡；同名冲突由调用方决定是否调用 */
export const importRole = async (data: RoleExport): Promise<Role> => {
  const source = data.role
  const now = Date.now()
  const role: Role = {
    ...source,
    id: createId(),
    version: 0,
    createdAt: now,
    updatedAt: now,
    willSay: (source.willSay ?? []).slice(0, 3),
    wontSay: (source.wontSay ?? []).slice(0, 3),
    avatar: '',
  }
  if (data.avatar) {
    role.avatar = await writeAvatar(role.id, await dataUrlToBlob(data.avatar))
  }
  await writeVersioned(rolePath(role.id), role)
  await writeVersioned(`roles/${role.id}/cards.json`, { cards: [] })
  set((state) => ({ roles: [role, ...state.roles] }))
  return role
}

/** 「两者都留」时自动加后缀：角色名(2) */
export const uniqueRoleName = (name: string): string => {
  const names = new Set(get().roles.map((role) => role.name))
  if (!names.has(name)) {
    return name
  }
  let index = 2
  while (names.has(`${name}(${index})`)) {
    index += 1
  }
  return `${name}(${index})`
}

export const allCardTypes = CARD_TYPES
