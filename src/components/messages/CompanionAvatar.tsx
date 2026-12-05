import { memo, useEffect, useState } from 'react'
import { roleAvatarUrl, useRoles } from '../../services/roles/roles.js'
import styles from './CompanionAvatar.module.css'

/** 头像圆形，用户上传；不填则用纯色块 + 名字首字（规格 §5）。objectURL 在换角色/卸载时释放。 */
export const CompanionAvatar = memo(function CompanionAvatar({ roleId }: { roleId: string }) {
  const role = useRoles((state) => state.roles.find((item) => item.id === roleId))
  const [url, setUrl] = useState<string | null>(null)
  const hasAvatar = Boolean(role?.avatar)

  useEffect(() => {
    if (!hasAvatar || !role) {
      setUrl(null)
      return
    }
    let cancelled = false
    let created: string | null = null
    void roleAvatarUrl(role).then((next) => {
      if (next === null) {
        return
      }
      if (cancelled) {
        URL.revokeObjectURL(next)
        return
      }
      created = next
      setUrl(next)
    })
    return () => {
      cancelled = true
      if (created) {
        URL.revokeObjectURL(created)
      }
    }
  }, [hasAvatar, role])

  const initial = Array.from(role?.name ?? '')[0] ?? ''
  return (
    <span className={styles.avatar} aria-hidden="true">
      {url ? <img src={url} alt="" /> : <span className={styles.initial}>{initial}</span>}
    </span>
  )
})
