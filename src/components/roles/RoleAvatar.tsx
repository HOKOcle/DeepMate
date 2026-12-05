import clsx from 'clsx'
import { memo, useEffect, useState } from 'react'
import type { Role } from '../../services/companion/types.js'
import { roleAvatarUrl } from '../../services/roles/roles.js'
import styles from './RoleAvatar.module.css'

export type RoleAvatarSize = 's' | 'm' | 'l' | 'xl'

/** 没有头像时的纯色底，全部取自 theme.css 的静态色板；深浅色两套都成立 */
const TONE_COUNT = 5

const toneClass = (role: Role): string => {
  let hash = 0
  for (const char of role.id) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  }
  return styles[`tone${hash % TONE_COUNT}`] ?? styles.tone0
}

/** 名字首字：按码点取，避免 emoji 被截成半个代理对 */
export const roleInitial = (name: string): string => Array.from(name.trim())[0] ?? '?'

/**
 * 圆形角色头像：有头像时读 roles/{id}/avatar，没有时用纯色块 + 名字首字。
 * 头像 Blob 的 objectURL 在卸载或角色换头像时释放（规格 §5 / §11.2）。
 */
export const RoleAvatar = memo(function RoleAvatar({
  role,
  size = 'm',
}: {
  role: Role
  size?: RoleAvatarSize
}) {
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!role.avatar) {
      setUrl(null)
      return
    }
    let disposed = false
    let objectUrl: string | null = null
    void roleAvatarUrl(role)
      .then((next) => {
        if (disposed) {
          if (next) {
            URL.revokeObjectURL(next)
          }
          return
        }
        objectUrl = next
        setUrl(next)
      })
      .catch(() => {
        if (!disposed) {
          setUrl(null)
        }
      })
    return () => {
      disposed = true
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }, [role])

  return (
    <span className={clsx(styles.avatar, styles[size], toneClass(role))} aria-hidden="true">
      {url ? <img className={styles.image} src={url} alt="" /> : roleInitial(role.name)}
    </span>
  )
})
