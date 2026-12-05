import clsx from 'clsx'
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { Role } from '../../services/companion/types.js'
import {
  createRole,
  exportRole,
  importRole,
  uniqueRoleName,
  updateRole,
  useRoles,
  type RoleExport,
  type RoleInput,
} from '../../services/roles/roles.js'
import { popPage, replacePage, useUiStore } from '../../app/uiStore.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconChevronRightOutline14, IconDownloadOutline16, IconUploadOutline14 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { Select, type SelectOption } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { RoleAvatar, roleInitial } from './RoleAvatar.js'
import styles from './RoleEditorPage.module.css'

/** 三个示例句的槽位，固定写满 3 个输入框 */
const EXAMPLE_SLOTS = [0, 1, 2] as const

/** 从角色选择流程进来时，返回应回到角色选择页（requireRole 下 popPage 会被拦住） */
const closeEditor = () => {
  if (useUiStore.getState().requireRole) {
    replacePage({ name: 'roles' })
  } else {
    popPage()
  }
}

const safeFileName = (name: string): string =>
  name
    .replace(/[\\/:*?"<>|]/g, '')
    .trim()
    .slice(0, 40) || 'role'

const downloadJson = (name: string, text: string) => {
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** 只认自己的导出格式；其余 JSON 一律当无效文件 */
const isRoleExport = (value: unknown): value is RoleExport => {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate = value as { format?: unknown; role?: unknown }
  if (candidate.format !== 'remember2.role') {
    return false
  }
  const role = candidate.role
  return (
    typeof role === 'object' &&
    role !== null &&
    typeof (role as { name?: unknown }).name === 'string'
  )
}

/** 角色卡编辑页（规格 §5）：新建与编辑复用同一张表。 */
export const RoleEditorPage = ({ roleId }: { roleId: string | null }) => {
  const t = useTranslate()
  const ready = useRoles((state) => state.ready)
  const role = useRoles((state) =>
    roleId ? state.roles.find((item) => item.id === roleId) : undefined
  )

  if (roleId !== null && !ready) {
    return (
      <div className={styles.page}>
        <div className={styles.state}>{t('roleEditorLoading')}</div>
      </div>
    )
  }
  if (roleId !== null && !role) {
    return (
      <div className={styles.page}>
        <div className={styles.state}>
          <div>{t('roleEditorMissing')}</div>
          <Button variant="outlined" size="m" onClick={closeEditor}>
            {t('roleEditorBack')}
          </Button>
        </div>
      </div>
    )
  }
  return <RoleEditorForm key={roleId ?? 'new'} role={role ?? null} />
}

const RoleEditorForm = ({ role }: { role: Role | null }) => {
  const t = useTranslate()
  const [name, setName] = useState(role?.name ?? '')
  const [gender, setGender] = useState(role?.gender ?? '')
  const [persona, setPersona] = useState(role?.persona ?? '')
  const [tone, setTone] = useState(role?.tone ?? '')
  const [savesAs, setSavesAs] = useState(role?.savesAs ?? '')
  const [opening, setOpening] = useState(role?.opening ?? '')
  const [willSay, setWillSay] = useState<string[]>(() =>
    EXAMPLE_SLOTS.map((index) => role?.willSay[index] ?? '')
  )
  const [wontSay, setWontSay] = useState<string[]>(() =>
    EXAMPLE_SLOTS.map((index) => role?.wontSay[index] ?? '')
  )
  const [autoMemory, setAutoMemory] = useState(role?.autoMemory ?? true)
  const [avatarFile, setAvatarFile] = useState<File | null>(null)
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [pendingImport, setPendingImport] = useState<{
    data: RoleExport
    uniqueName: string
  } | null>(null)
  const previewRef = useRef<string | null>(null)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const importInputRef = useRef<HTMLInputElement>(null)

  // 预览用的 objectURL 在卸载时释放；换图时在 onAvatarPick 里释放上一张
  useEffect(
    () => () => {
      if (previewRef.current) {
        URL.revokeObjectURL(previewRef.current)
      }
    },
    []
  )

  const genderOptions = useMemo<SelectOption<string>[]>(
    () => [
      { value: '女', label: t('roleEditorGenderFemale') },
      { value: '男', label: t('roleEditorGenderMale') },
      { value: '其他', label: t('roleEditorGenderOther') },
    ],
    [t]
  )

  const onNameChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setName(event.target.value)
  }, [])
  const onPersonaChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    setPersona(event.target.value)
  }, [])
  const onToneChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    setTone(event.target.value)
  }, [])
  const onSavesAsChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setSavesAs(event.target.value)
  }, [])
  const onOpeningChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    setOpening(event.target.value)
  }, [])
  const onGenderChange = useCallback((value: string) => setGender(value), [])
  const toggleAutoMemory = useCallback(() => setAutoMemory((value) => !value), [])

  /** 两组示例句共用一个处理器，输入框通过 data-list / data-index 区分槽位 */
  const onExampleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const index = Number(input.dataset.index)
    if (!Number.isInteger(index)) {
      return
    }
    const update = input.dataset.list === 'wont' ? setWontSay : setWillSay
    update((lines) => lines.map((line, position) => (position === index ? input.value : line)))
  }, [])

  const openAvatarPicker = useCallback(() => avatarInputRef.current?.click(), [])
  const onAvatarPick = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) {
      return
    }
    if (previewRef.current) {
      URL.revokeObjectURL(previewRef.current)
    }
    const url = URL.createObjectURL(file)
    previewRef.current = url
    setAvatarPreview(url)
    setAvatarFile(file)
  }, [])

  const openImportPicker = useCallback(() => importInputRef.current?.click(), [])

  const applyImport = useCallback(async (data: RoleExport, renameTo: string | null) => {
    try {
      const payload: RoleExport = renameTo
        ? { ...data, role: { ...data.role, name: renameTo } }
        : data
      const imported = await importRole(payload)
      setPendingImport(null)
      showToast({ key: 'roleEditorImported' })
      // 导入成功后直接打开这张卡，避免留在原表单里改错文件
      replacePage({ name: 'roleEditor', roleId: imported.id })
    } catch {
      showToast({ key: 'roleEditorImportFailed', type: 'error' })
    }
  }, [])

  const onImportPick = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file) {
        return
      }
      try {
        const parsed: unknown = JSON.parse(await file.text())
        if (!isRoleExport(parsed)) {
          throw new Error('not a role export')
        }
        if (useRoles.getState().roles.some((item) => item.name === parsed.role.name)) {
          setPendingImport({ data: parsed, uniqueName: uniqueRoleName(parsed.role.name) })
          return
        }
        await applyImport(parsed, null)
      } catch {
        showToast({ key: 'roleEditorImportFailed', type: 'error' })
      }
    },
    [applyImport]
  )

  const exportCurrent = useCallback(async () => {
    if (!role) {
      return
    }
    try {
      const data = await exportRole(role.id)
      if (!data) {
        return
      }
      downloadJson(`${safeFileName(role.name)}.json`, JSON.stringify(data, null, 2))
      showToast({ key: 'roleEditorExported' })
    } catch {
      showToast({ key: 'roleEditorExportFailed', type: 'error' })
    }
  }, [role])

  const save = useCallback(async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      showToast({ key: 'roleEditorNameRequired', type: 'error' })
      return
    }
    if (saving) {
      return
    }
    setSaving(true)
    try {
      const input: RoleInput = {
        name: trimmed,
        gender,
        persona,
        tone,
        savesAs: savesAs.trim() || '你',
        opening,
        willSay,
        wontSay,
        autoMemory,
        avatarBlob: avatarFile,
      }
      if (role) {
        await updateRole(role.id, input)
      } else {
        await createRole(input)
      }
      showToast({ key: 'roleEditorSaved' })
      closeEditor()
    } catch {
      showToast({ key: 'roleEditorSaveFailed', type: 'error' })
    } finally {
      setSaving(false)
    }
  }, [autoMemory, avatarFile, gender, name, opening, persona, role, saving, savesAs, tone, willSay, wontSay])

  const cancelImport = useCallback(() => setPendingImport(null), [])

  const avatarFallback = name.trim() ? roleInitial(name) : '＋'

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <IconButton
          size="m"
          tone="primary"
          className={styles.backButton}
          icon={<IconChevronRightOutline14 />}
          tooltip={t('roleEditorBack')}
          onClick={closeEditor}
        />
        <div className={styles.title}>
          {role ? t('roleEditorEditTitle') : t('roleEditorNewTitle')}
        </div>
        <div className={styles.headerActions}>
          <IconButton
            icon={<IconUploadOutline14 />}
            tooltip={t('roleEditorImport')}
            onClick={openImportPicker}
          />
          {role ? (
            <IconButton
              icon={<IconDownloadOutline16 />}
              tooltip={t('roleEditorExport')}
              onClick={() => void exportCurrent()}
            />
          ) : null}
        </div>
      </div>

      <div className={styles.scroll}>
        <div className={styles.form}>
          <div className={styles.avatarField}>
            <button
              type="button"
              className={styles.avatarButton}
              aria-label={t('roleEditorAvatar')}
              onClick={openAvatarPicker}
            >
              {avatarPreview ? (
                <img className={styles.avatarImage} src={avatarPreview} alt="" />
              ) : role ? (
                <RoleAvatar role={role} size="xl" />
              ) : (
                <span className={styles.avatarFallback}>{avatarFallback}</span>
              )}
            </button>
            <div className={styles.avatarText}>
              <div className={styles.label}>{t('roleEditorAvatar')}</div>
              <div className={styles.hint}>{t('roleEditorAvatarHint')}</div>
            </div>
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/*"
              hidden
              onChange={onAvatarPick}
            />
          </div>

          <label className={styles.field}>
            <span className={styles.label}>{t('roleEditorName')}</span>
            <input
              className={styles.input}
              value={name}
              maxLength={40}
              placeholder={t('roleEditorNamePlaceholder')}
              onChange={onNameChange}
            />
          </label>

          <div className={styles.field}>
            <span className={styles.label}>{t('roleEditorGender')}</span>
            <div className={styles.inlineControl}>
              <Select
                ariaLabel={t('roleEditorGender')}
                value={gender}
                placeholder={t('roleEditorGender')}
                options={genderOptions}
                onChange={onGenderChange}
              />
            </div>
          </div>

          <label className={styles.field}>
            <span className={styles.label}>{t('roleEditorPersona')}</span>
            <span className={styles.hint}>{t('roleEditorPersonaHint')}</span>
            <textarea
              className={styles.textarea}
              rows={5}
              value={persona}
              placeholder={t('roleEditorPersonaHint')}
              onChange={onPersonaChange}
            />
          </label>

          <label className={styles.field}>
            <span className={styles.label}>{t('roleEditorTone')}</span>
            <span className={styles.hint}>{t('roleEditorToneHint')}</span>
            <textarea
              className={styles.textarea}
              rows={3}
              value={tone}
              onChange={onToneChange}
            />
          </label>

          <div className={styles.field}>
            <span className={styles.label}>{t('roleEditorWillSay')}</span>
            <span className={styles.hint}>{t('roleEditorExampleHint')}</span>
            <div className={styles.exampleList}>
              {EXAMPLE_SLOTS.map((slot) => (
                <input
                  key={`will-${slot}`}
                  className={styles.input}
                  data-list="will"
                  data-index={slot}
                  value={willSay[slot]}
                  maxLength={80}
                  placeholder={t('roleEditorWillSayPlaceholder')}
                  onChange={onExampleChange}
                />
              ))}
            </div>
          </div>

          <div className={styles.field}>
            <span className={styles.label}>{t('roleEditorWontSay')}</span>
            <div className={styles.exampleList}>
              {EXAMPLE_SLOTS.map((slot) => (
                <input
                  key={`wont-${slot}`}
                  className={styles.input}
                  data-list="wont"
                  data-index={slot}
                  value={wontSay[slot]}
                  maxLength={80}
                  placeholder={t('roleEditorWontSayPlaceholder')}
                  onChange={onExampleChange}
                />
              ))}
            </div>
          </div>

          <label className={styles.field}>
            <span className={styles.label}>{t('roleEditorOpening')}</span>
            <span className={styles.hint}>{t('roleEditorOpeningHint')}</span>
            <textarea
              className={styles.textarea}
              rows={2}
              value={opening}
              placeholder={t('roleEditorOpeningPlaceholder')}
              onChange={onOpeningChange}
            />
          </label>

          <label className={styles.field}>
            <span className={styles.label}>{t('roleEditorSavesAs')}</span>
            <span className={styles.hint}>{t('roleEditorSavesAsHint')}</span>
            <input
              className={styles.input}
              value={savesAs}
              maxLength={20}
              placeholder={t('roleEditorSavesAsPlaceholder')}
              onChange={onSavesAsChange}
            />
          </label>

          <div className={styles.switchRow}>
            <div className={styles.switchText}>
              <div className={styles.label}>{t('roleEditorAutoMemory')}</div>
              <div className={styles.hint}>{t('roleEditorAutoMemoryHint')}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoMemory}
              aria-label={t('roleEditorAutoMemory')}
              className={clsx(styles.switch, autoMemory && styles.switchOn)}
              onClick={toggleAutoMemory}
            >
              <span className={styles.switchThumb} />
            </button>
          </div>
        </div>
      </div>

      <div className={styles.footer}>
        <Button variant="outlined" disabled={saving} onClick={closeEditor}>
          {t('roleEditorCancel')}
        </Button>
        <Button variant="primary" disabled={saving} onClick={() => void save()}>
          {saving ? t('roleEditorSaving') : t('roleEditorSave')}
        </Button>
      </div>

      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => void onImportPick(event)}
      />

      {pendingImport ? (
        <Modal
          title={t('roleEditorImportSameNameTitle')}
          onClose={cancelImport}
          footer={
            <>
              <Button variant="outlined" onClick={cancelImport}>
                {t('roleEditorCancel')}
              </Button>
              <Button
                variant="primary"
                onClick={() =>
                  void applyImport(pendingImport.data, pendingImport.uniqueName)
                }
              >
                {t('roleEditorImportConfirm')}
              </Button>
            </>
          }
        >
          {t('roleEditorImportSameNameDescription', {
            name: pendingImport.data.role.name,
            unique: pendingImport.uniqueName,
          })}
        </Modal>
      ) : null}
    </div>
  )
}
