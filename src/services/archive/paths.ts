/**
 * 导出包（`remember2.package`）的条目路径、分卷命名与暂存目录（规格 §12）。
 *
 * 包内布局与本地存储布局一致，导入时可以先整体解压到 staging/ 校验，再原样合并：
 *
 * manifest.json
 * chats/{chatId}/chat.json
 * chats/{chatId}/messages.json
 * chats/{chatId}/summaries/{branchHash}.json
 * chats/{chatId}/att/{fileId}
 * roles/{roleId}/role.json
 * roles/{roleId}/cards.json
 * roles/{roleId}/state.json
 * roles/{roleId}/avatar
 */

export const PACKAGE_MANIFEST = 'manifest.json'
export const PACKAGE_FORMAT = 'remember2.package'
export const PACKAGE_VERSION = 1

/** 单卷上限 1.5GB（规格 §12.1）。 */
export const MAX_VOLUME_BYTES = 1.5 * 1024 * 1024 * 1024

/** 导入暂存：先全部解压到这里，校验通过后才写正式目录（规格 §12.2）。 */
export const stagingPackageContainer = 'staging/package'
export const stagingPackageRoot = (importId: string) =>
  `${stagingPackageContainer}/${importId}`

export const packageChatDir = (chatId: string) => `chats/${chatId}`
export const packageRoleDir = (roleId: string) => `roles/${roleId}`

/** 包内允许出现的条目：只接受存储布局中的固定文件名，避免把任意路径写进 VFS。 */
export const CHAT_FILE_NAMES = ['chat.json', 'messages.json'] as const
export const ROLE_FILE_NAMES = ['role.json', 'cards.json', 'state.json', 'avatar'] as const

const two = (value: number) => String(value).padStart(2, '0')

const stamp = (at: number) => {
  const date = new Date(at)
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(
    date.getHours()
  )}${two(date.getMinutes())}`
}

const safeTitle = (title: string) =>
  title
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .slice(0, 24)

/** 导出文件名基名；分卷时由 volumeFileName 追加 `-1ofN`。 */
export const exportBaseName = (
  scope: 'session' | 'all',
  title: string | undefined,
  at = Date.now()
) => (scope === 'all' ? `remember2-all-${stamp(at)}` : `remember2-chat-${safeTitle(title ?? '') || 'untitled'}-${stamp(at)}`)

export const volumeFileName = (base: string, index: number, count: number) =>
  count <= 1 ? `${base}.zip` : `${base}-${index}of${count}.zip`
