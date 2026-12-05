/**
 * 设置 → API（规格 §11.6 / §17）：
 * API Key 遮码显示、可修改（写入 keyVault 加密存储）、手动查余额、修改 PIN、单独清除 Key。
 *
 * 余额失败、Key 无效、解密失败都给出明确提示；任何出错都不让页面崩掉。
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { verifyApiKey } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import { fetchBalance, type BalanceInfo } from '../../services/cost/balance.js'
import { isNative } from '../../services/platform/index.js'
import {
  authenticateDeviceCredential,
  clearApiKeyUnencrypted,
  hasDeviceCredential,
  openSecuritySettings,
} from '../../services/security/deviceAuth.js'
import {
  changePin,
  clearVault,
  hasVault,
  isNativeVault,
  needsKeyReentry,
  replaceApiKey,
  setupVault,
  unlockVault,
} from '../../services/security/keyVault.js'
import { setApiKey, useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconEditOutline16, IconLoadingOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { PinSetupForm } from './PinSetup.js'
import { SettingsGroup, SettingsSubPage, SettingCell } from './SettingsShared.js'
import { IconKey20, IconLock20, IconTrash20, IconWallet20 } from './SettingsIcons.js'
import styles from './Settings.module.css'

/** 把接口错误归类成一句人话 */
const useApiErrorMessage = () => {
  const t = useTranslate()
  return (error: unknown): string => {
    switch (classifyApiError(error)) {
      case 'unauthorized':
        return t('stApiKeyInvalid')
      case 'network':
        return t('commonNetworkErrorToast')
      case 'insufficientBalance':
        return t('insufficientBalance')
      case 'rateLimited':
        return t('rateLimited')
      default:
        return error instanceof Error ? error.message : String(error)
    }
  }
}

export const ApiPage = ({ onBack }: { onBack: () => void }) => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const describeError = useApiErrorMessage()
  const [vaulted, setVaulted] = useState(() => hasVault())
  const [editing, setEditing] = useState(() => !apiKey)
  const [keyInput, setKeyInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const [balance, setBalance] = useState<BalanceInfo | null>(null)
  const [balanceBusy, setBalanceBusy] = useState(false)
  const [balanceError, setBalanceError] = useState<string | null>(null)
  const balanceAbort = useRef<AbortController | null>(null)

  const [clearOpened, setClearOpened] = useState(false)
  const [pinOpened, setPinOpened] = useState(false)
  const [pendingSetupKey, setPendingSetupKey] = useState<string | null>(null)

  const reentry = needsKeyReentry()

  // 手机端：不设 App 内 PIN，进入本页先做系统身份验证（设计决策）。
  const native = isNative()
  const [deviceAuthed, setDeviceAuthed] = useState(!native)
  const [deviceSecure, setDeviceSecure] = useState(true)
  const [authBusy, setAuthBusy] = useState(false)

  useEffect(() => {
    if (!native) {
      return
    }
    let cancelled = false
    void hasDeviceCredential().then((secure) => {
      if (!cancelled) {
        setDeviceSecure(secure)
      }
    })
    return () => {
      cancelled = true
    }
  }, [native])

  /** 系统锁屏验证通过后，才允许查看/修改 Key；Keystore 解密失败时提示重填，不崩 */
  const verifyDevice = async () => {
    setAuthBusy(true)
    try {
      const ok = await authenticateDeviceCredential()
      if (!ok) {
        showToast({ key: 'stNativeAuthFailed', type: 'error' })
        return
      }
      if (!useSettings.getState().apiKey) {
        const key = (await unlockVault('')) ?? null
        if (key) {
          setApiKey(key)
        }
      }
      setDeviceAuthed(true)
    } finally {
      setAuthBusy(false)
    }
  }

  // 离开页面时中断余额请求
  useEffect(
    () => () => {
      balanceAbort.current?.abort()
    },
    []
  )

  const saveKey = async () => {
    const key = keyInput.trim()
    if (!key || saving) {
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      try {
        await verifyApiKey(key)
      } catch (verifyError) {
        setSaveError(describeError(verifyError))
        return
      }
      if (vaulted) {
        const replaced = await replaceApiKey(key)
        if (!replaced) {
          setSaveError(t('stApiKeyNeedUnlock'))
          return
        }
        setApiKey(key)
        setEditing(false)
        setKeyInput('')
        showToast({ key: 'stApiKeySavedToast' })
        return
      }
      // 手机端首次保存：直接交给 Keystore，不设 App 内 PIN；无锁屏时走风险确认流程
      if (native) {
        const secure = await hasDeviceCredential()
        if (!secure) {
          setPendingSetupKey(key)
          setPinOpened(true)
          return
        }
        await setupVault('', key)
        if (!isNativeVault()) {
          setSaveError(t('stPinSetupFailed', { message: 'Keystore unavailable' }))
          return
        }
        setApiKey(key)
        setVaulted(true)
        setEditing(false)
        setKeyInput('')
        showToast({ key: 'stApiKeySavedToast' })
        return
      }
      // Web：还没有加密文件，先设置 PIN，再加密保存
      setPendingSetupKey(key)
      setPinOpened(true)
    } finally {
      setSaving(false)
    }
  }

  const removeKey = async () => {
    await clearVault()
    if (native) {
      await clearApiKeyUnencrypted()
    }
    setApiKey(null)
    setVaulted(false)
    setBalance(null)
    setClearOpened(false)
    setEditing(true)
    showToast({ key: 'stApiKeyCleared' })
  }

  const queryBalance = async () => {
    const key = useSettings.getState().apiKey
    if (!key) {
      setBalanceError(t('stApiBalanceNoKey'))
      return
    }
    balanceAbort.current?.abort()
    const controller = new AbortController()
    balanceAbort.current = controller
    setBalanceBusy(true)
    setBalanceError(null)
    try {
      setBalance(await fetchBalance(key, controller.signal))
    } catch (error) {
      if (!controller.signal.aborted) {
        setBalanceError(describeError(error))
      }
    } finally {
      if (!controller.signal.aborted) {
        setBalanceBusy(false)
      }
    }
  }

  const keyStatus = apiKey
    ? t('stApiKeySavedHint')
    : vaulted
      ? t('stApiKeySavedHint')
      : t('stApiKeyNotSet')

  // 手机端：先过系统锁屏验证，再展示/修改 Key（设计决策：不用 App 内 PIN）
  if (native && !deviceAuthed) {
    return (
      <SettingsSubPage title={t('stApiTitle')} onBack={onBack}>
        <div className={styles.alert} role="status">
          {t('stNativeAuthDesc')}
        </div>
        <SettingsGroup>
          {!deviceSecure ? (
            <div className={styles.groupBlock}>
              <div className={styles.rowDescError} role="alert">
                {t('stNativeNoLockWarn')}
              </div>
            </div>
          ) : null}
          <div className={styles.groupBlock}>
            {deviceSecure ? (
              <Button block disabled={authBusy} onClick={() => void verifyDevice()}>
                {authBusy ? t('stNativeAuthBusy') : t('stNativeAuthButton')}
              </Button>
            ) : (
              <Button block onClick={() => void openSecuritySettings()}>
                {t('stNativeSetLock')}
              </Button>
            )}
          </div>
        </SettingsGroup>
      </SettingsSubPage>
    )
  }

  return (
    <SettingsSubPage title={t('stApiTitle')} onBack={onBack}>
      {reentry ? (
        <div className={styles.alert} role="alert">
          {t('stPinDecryptFailed')}
        </div>
      ) : null}

      <SettingsGroup label={t('stGroupConnection')}>
        {apiKey && !editing ? (
          <SettingCell
            icon={<IconKey20 />}
            label={t('stApiKeyLabel')}
            description={keyStatus}
            action={
              <span className={styles.keyValue}>
                <span className={styles.apiKeyMask}>{'*'.repeat(Math.min(apiKey.length, 64))}</span>
                <IconButton
                  tone="primary"
                  icon={<IconEditOutline16 />}
                  tooltip={t('stApiKeyEdit')}
                  onClick={() => {
                    setKeyInput('')
                    setSaveError(null)
                    setEditing(true)
                  }}
                />
              </span>
            }
          />
        ) : (
          <div className={styles.groupBlock}>
            <div className={styles.blockLabel}>{t('stApiKeyLabel')}</div>
            <div className={styles.apiKeyInput}>
              <input
                type="password"
                placeholder={t('stApiKeyPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                value={keyInput}
                disabled={saving}
                onChange={(event) => setKeyInput(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    void saveKey()
                  }
                }}
              />
            </div>
            <div className={styles.rowDesc}>{keyStatus}</div>
            <div className={styles.keyActions}>
              <Button
                size="m"
                disabled={saving || !keyInput.trim()}
                onClick={() => void saveKey()}
              >
                {saving ? t('stApiKeySaving') : t('stApiKeySave')}
              </Button>
              {apiKey ? (
                <Button
                  variant="outlined"
                  size="m"
                  disabled={saving}
                  onClick={() => {
                    setKeyInput('')
                    setSaveError(null)
                    setEditing(false)
                  }}
                >
                  {t('cancel')}
                </Button>
              ) : null}
            </div>
            {saveError ? (
              <div className={styles.rowDescError} role="alert">
                {saveError}
              </div>
            ) : null}
          </div>
        )}

        <SettingCell
          icon={<IconWallet20 />}
          label={t('stApiBalanceLabel')}
          description={t('stApiBalanceRowDesc')}
          status={
            balanceError
              ? { key: 'stApiBalanceFailed', params: { message: balanceError }, error: true }
              : undefined
          }
          action={
            <Button
              variant="outlined"
              size="m"
              className={styles.cellButton}
              disabled={balanceBusy}
              onClick={() => void queryBalance()}
            >
              {balanceBusy ? <IconLoadingOutline16 /> : null}
              {balanceBusy ? t('stApiBalanceQuerying') : t('stApiBalanceQuery')}
            </Button>
          }
        />

        {balance ? (
          <div className={styles.groupBlock}>
            <div className={styles.balanceBox}>
              <div className={styles.balanceHead}>
                <span>{t('stApiBalanceLabel')}</span>
                <span className={styles.balanceAvailable}>
                  {balance.available ? t('stMemoryEnabled') : t('stApiBalanceUnavailable')}
                </span>
              </div>
              {balance.rows.length === 0 ? (
                <div className={styles.rowDesc}>{t('stNoData')}</div>
              ) : (
                balance.rows.map((row) => (
                  <div key={row.currency} className={styles.balanceRow}>
                    <span className={styles.balanceCurrency}>{row.currency}</span>
                    <span className={styles.balanceValue}>
                      {t('stApiBalanceTotal')} {row.total}
                    </span>
                    <span className={styles.balanceSub}>
                      {t('stApiBalanceGranted')} {row.granted}
                    </span>
                    <span className={styles.balanceSub}>
                      {t('stApiBalanceToppedUp')} {row.toppedUp}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}
      </SettingsGroup>

      <SettingsGroup label={t('stGroupSecurity')}>
        {/* 手机端没有 App 内 PIN，隐藏「修改 PIN」，只保留清除 Key */}
        {native ? null : (
          <SettingCell
            icon={<IconLock20 />}
            label={t('stApiPinChange')}
            description={t('stApiPinDesc')}
            disabled={!vaulted}
            onClick={() => setPinOpened(true)}
          />
        )}
        <SettingCell
          icon={<IconTrash20 />}
          label={t('stApiKeyClear')}
          description={t('stApiKeyClearDesc')}
          danger
          disabled={!vaulted && !apiKey}
          onClick={() => setClearOpened(true)}
        />
      </SettingsGroup>

      {clearOpened ? (
        <Modal
          title={t('stApiKeyClearTitle')}
          onClose={() => setClearOpened(false)}
          footer={
            <div className={styles.modalActions}>
              <Button variant="outlined" size="m" autoFocus onClick={() => setClearOpened(false)}>
                {t('cancel')}
              </Button>
              <Button variant="danger" size="m" onClick={() => void removeKey()}>
                {t('stApiKeyClear')}
              </Button>
            </div>
          }
        >
          <div className={styles.modalText}>{t('stApiKeyClearBody')}</div>
        </Modal>
      ) : null}

      {pendingSetupKey ? (
        <Modal
          title={native ? t('stNativeTitle') : t('stPinSetupTitle')}
          onClose={() => setPendingSetupKey(null)}
        >
          <PinSetupForm
            fixedApiKey={pendingSetupKey}
            desc={native ? t('stNativeDesc') : t('stPinSetupDesc')}
            mode={native ? 'native' : 'pin'}
            onDone={() => {
              setPendingSetupKey(null)
              setVaulted(true)
              setEditing(false)
              setKeyInput('')
              showToast({ key: 'stApiKeySavedToast' })
            }}
          />
        </Modal>
      ) : null}

      {!native && pinOpened && vaulted ? (
        <ChangePinModal onClose={() => setPinOpened(false)} />
      ) : null}
    </SettingsSubPage>
  )
}

/** 修改 PIN：先用旧 PIN 解开，再用新 PIN 重新加密；失败只提示，不改变现状。 */
const ChangePinModal = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    if (next.length < 4) {
      setError(t('stApiPinTooShort'))
      return
    }
    if (next !== confirm) {
      setError(t('stApiPinMismatch'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const changed = await changePin(current, next)
      if (!changed) {
        setError(t('stApiPinWrong'))
        return
      }
      showToast({ key: 'stApiPinChanged' })
      onClose()
    } catch {
      setError(t('stApiPinChangeFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={t('stApiPinChangeTitle')}
      onClose={onClose}
      footer={
        <div className={styles.modalActions}>
          <Button variant="outlined" size="m" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button size="m" disabled={busy || !current} onClick={() => void submit()}>
            {t('confirm')}
          </Button>
        </div>
      }
    >
      <div className={styles.pinForm}>
        <PinField label={t('stApiPinCurrent')} value={current} onChange={setCurrent} autoFocus />
        <PinField label={t('stApiPinNew')} value={next} onChange={setNext} />
        <PinField label={t('stApiPinConfirm')} value={confirm} onChange={setConfirm} />
        {error ? (
          <div className={styles.error} role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

const PinField = ({
  label,
  value,
  onChange,
  autoFocus,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  autoFocus?: boolean
}) => (
  <label className={styles.pinField}>
    <span className={styles.pinFieldLabel}>{label}</span>
    <input
      className={styles.pinInput}
      type="password"
      inputMode="numeric"
      autoComplete="off"
      maxLength={12}
      autoFocus={autoFocus}
      value={value}
      aria-label={label}
      onChange={(event) => onChange(event.currentTarget.value.replace(/\D/g, '').slice(0, 12))}
    />
  </label>
)
