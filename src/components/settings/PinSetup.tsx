/**
 * 首次设置 Key（规格 §17 + 设计决策「手机端不要 PIN」）：
 *
 * - Web（mode='pin'）：PIN 用于 WebCrypto AES-GCM 加密 API Key，明文 Key 只在内存里存在。
 * - Android（mode='native'）：不设 App 内 PIN。API Key 交给系统 Keystore；
 *   设备未设锁屏时提示先设置锁屏，用户拒绝则允许「不加密保存」并明确风险。
 *   Android 上只有进入「API 设置页」才做系统身份验证（见 deviceAuth.ts / ApiPage）。
 *
 * 这个组件用于「还没有可用 Key」的启动场景；App 渲染 `<PinSetup mode=... onDone={...} />`。
 * 内部也导出 `PinSetupForm`，供设置页复用。
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { verifyApiKey } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import {
  authenticateDeviceCredential,
  clearApiKeyUnencrypted,
  hasDeviceCredential,
  openSecuritySettings,
  saveApiKeyUnencrypted,
} from '../../services/security/deviceAuth.js'
import {
  initVault,
  isNativeVault,
  isVaultLoaded,
  recoverWithNewKey,
  setupVault,
} from '../../services/security/keyVault.js'
import { setApiKey } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { showToast } from '../base/toastState.js'
import styles from './Settings.module.css'

const MIN_PIN_LENGTH = 4

export type SetupMode = 'pin' | 'native'

/** 只允许数字 PIN，长度上限防止误输入超长串 */
const normalizePin = (value: string): string => value.replace(/\D/g, '').slice(0, 12)

const PinInput = ({
  value,
  onChange,
  label,
  autoFocus,
  disabled,
  onEnter,
}: {
  value: string
  onChange: (value: string) => void
  label: string
  autoFocus?: boolean
  disabled?: boolean
  onEnter?: () => void
}) => (
  <label className={styles.pinField}>
    <span className={styles.pinFieldLabel}>{label}</span>
    <input
      className={styles.pinInput}
      type="password"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      maxLength={12}
      autoFocus={autoFocus}
      disabled={disabled}
      value={value}
      placeholder="••••"
      aria-label={label}
      onChange={(event) => onChange(normalizePin(event.currentTarget.value))}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          onEnter?.()
        }
      }}
    />
  </label>
)

/**
 * PIN（Web）/ 仅 API Key（Android）+ 校验。
 * 先校验 Key（断网时允许先保存，联网后如无效会在聊天页提示），再写加密文件，最后把明文放回内存。
 */
export const PinSetupForm = ({
  onDone,
  fixedApiKey,
  submitLabel,
  desc,
  recovery = false,
  mode = 'pin',
}: {
  onDone: (apiKey: string) => void
  /** 已经校验过的 Key：设置页里复用表单时不再重复输入 */
  fixedApiKey?: string
  submitLabel?: string
  desc?: string
  /** 换签名 / 密文损坏后的重建：走 recoverWithNewKey，清掉旧密文并重置「需要重填」标记 */
  recovery?: boolean
  /** Web 用 PIN；Android 用系统 Keystore（无 App 内 PIN） */
  mode?: SetupMode
}) => {
  const t = useTranslate()
  const [apiKey, setApiKeyValue] = useState(fixedApiKey ?? '')
  const [pin, setPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Android：设备是否有锁屏；null 表示还在检测 */
  const [deviceSecure, setDeviceSecure] = useState<boolean | null>(null)
  /** Android：无锁屏时是否正在询问「不加密保存」 */
  const [riskOpened, setRiskOpened] = useState(false)
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    []
  )

  useEffect(() => {
    if (mode !== 'native') {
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
  }, [mode])

  const verify = async (key: string): Promise<boolean> => {
    try {
      await verifyApiKey(key)
      return true
    } catch (verifyError) {
      if (classifyApiError(verifyError) === 'unauthorized') {
        if (alive.current) {
          setError(t('stPinApiKeyInvalid'))
        }
        return false
      }
      // 断网时先让用户完成设置，联网后再由聊天页给出具体错误
      return true
    }
  }

  const finish = (key: string) => {
    setApiKey(key)
    if (alive.current) {
      onDone(key)
    }
  }

  const saveUnencrypted = async (key: string) => {
    setBusy(true)
    setError(null)
    try {
      const saved = await saveApiKeyUnencrypted(key)
      if (!saved) {
        setError(t('stPinSetupFailed', { message: t('stUnknown') }))
        return
      }
      setRiskOpened(false)
      showToast({ key: 'stNativeSavedUnencrypted' })
      finish(key)
    } finally {
      if (alive.current) {
        setBusy(false)
      }
    }
  }

  const submit = async () => {
    const key = (fixedApiKey ?? apiKey).trim()
    if (!key) {
      setError(t('stPinNeedApiKey'))
      return
    }
    if (mode === 'pin') {
      if (pin.length < MIN_PIN_LENGTH) {
        setError(t('stPinTooShort'))
        return
      }
      if (pin !== confirmPin) {
        setError(t('stPinMismatch'))
        return
      }
    }
    setBusy(true)
    setError(null)
    try {
      if (!(await verify(key))) {
        return
      }
      if (mode === 'native') {
        const secure = await hasDeviceCredential()
        if (alive.current) {
          setDeviceSecure(secure)
        }
        if (!secure) {
          // 设备没有锁屏：不能「先设置锁屏再说」；按需求提供风险已知的不加密保存
          setRiskOpened(true)
          return
        }
        await (recovery ? recoverWithNewKey('', key) : setupVault('', key))
        if (!isNativeVault() && isVaultLoaded()) {
          // 原生 Keystore 不可用时不能退化成「空 PIN 派生的 WebCrypto 密文」
          setError(t('stPinSetupFailed', { message: 'Keystore unavailable' }))
          return
        }
        // 已有锁屏并保存为加密密文后，清掉可能存在的明文副本
        await clearApiKeyUnencrypted()
        finish(key)
        return
      }
      await (recovery ? recoverWithNewKey(pin, key) : setupVault(pin, key))
      finish(key)
    } catch (setupError) {
      if (alive.current) {
        setError(
          t('stPinSetupFailed', {
            message: setupError instanceof Error ? setupError.message : String(setupError),
          })
        )
      }
    } finally {
      if (alive.current) {
        setBusy(false)
      }
    }
  }

  const pendingKey = (fixedApiKey ?? apiKey).trim()

  return (
    <div className={styles.pinForm}>
      {desc ? <p className={styles.pinDesc}>{desc}</p> : null}
      {fixedApiKey ? null : (
        <label className={styles.pinField}>
          <span className={styles.pinFieldLabel}>{t('stPinApiKeyLabel')}</span>
          <input
            className={styles.pinInput}
            type="password"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            value={apiKey}
            placeholder={t('stApiKeyPlaceholder')}
            aria-label={t('stPinApiKeyLabel')}
            onChange={(event) => setApiKeyValue(event.currentTarget.value)}
          />
        </label>
      )}
      {mode === 'pin' ? (
        <>
          <PinInput
            label={t('stPinNewLabel')}
            value={pin}
            onChange={setPin}
            autoFocus={Boolean(fixedApiKey)}
            disabled={busy}
          />
          <PinInput
            label={t('stPinConfirmLabel')}
            value={confirmPin}
            onChange={setConfirmPin}
            disabled={busy}
            onEnter={() => void submit()}
          />
        </>
      ) : deviceSecure === false ? (
        <div className={styles.pinDesc} role="status">
          {t('stNativeNoLockWarn')}
        </div>
      ) : null}
      {riskOpened ? (
        <div className={styles.pinRisk} role="alert">
          <div className={styles.pinRiskTitle}>{t('stNativeSaveAnywayTitle')}</div>
          <div className={styles.pinRiskBody}>{t('stNativeSaveAnywayRisk')}</div>
          <div className={styles.pinRiskActions}>
            <Button
              variant="outlined"
              size="m"
              disabled={busy}
              onClick={() => {
                setRiskOpened(false)
                void openSecuritySettings()
              }}
            >
              {t('stNativeSetLock')}
            </Button>
            <Button
              variant="danger"
              size="m"
              disabled={busy || !pendingKey}
              onClick={() => void saveUnencrypted(pendingKey)}
            >
              {t('stNativeSaveAnyway')}
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <div className={styles.pinError} role="alert">
          {error}
        </div>
      ) : null}
      <Button
        block
        className={styles.pinSubmit}
        disabled={busy || (mode === 'native' && deviceSecure === false && !riskOpened)}
        onClick={() => void submit()}
      >
        {busy ? t('stNativeAuthBusy') : (submitLabel ?? t('stPinCreate'))}
      </Button>
      {mode === 'native' && deviceSecure === false && !riskOpened ? (
        <Button
          block
          variant="outlined"
          size="m"
          disabled={busy}
          onClick={() => setRiskOpened(true)}
        >
          {t('stNativeSaveAnyway')}
        </Button>
      ) : null}
    </div>
  )
}

/** 启动时的首次设置页（App 渲染）；Android 传 mode="native" 不显示任何 PIN 输入 */
export const PinSetup = ({
  onDone,
  mode = 'pin',
}: {
  onDone: (apiKey: string) => void
  mode?: SetupMode
}) => {
  const t = useTranslate()
  const [ready, setReady] = useState(isVaultLoaded())
  const [loadError, setLoadError] = useState(false)
  useEffect(() => {
    if (isVaultLoaded()) {
      return
    }
    let cancelled = false
    void initVault()
      .then(() => {
        if (!cancelled) {
          setReady(true)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const title = mode === 'native' ? t('stNativeTitle') : t('stPinSetupTitle')
  const setupDesc = mode === 'native' ? t('stNativeDesc') : t('stPinSetupDesc')
  return (
    <div className={styles.pinScreen} role="dialog" aria-modal="true" aria-label={title}>
      <div className={styles.pinCard}>
        <div className={styles.pinBrand}>{t('stProductName')}</div>
        <h1 className={styles.pinTitle}>{title}</h1>
        {loadError ? (
          <div className={styles.pinError} role="alert">
            {t('stPinSetupFailed', { message: t('stUnknown') })}
          </div>
        ) : !ready ? (
          <p className={styles.pinDesc}>{t('stPinLoading')}</p>
        ) : (
          <PinSetupForm onDone={onDone} desc={setupDesc} mode={mode} />
        )}
      </div>
    </div>
  )
}

/** 供设置页在 Android 上复用：验证系统身份后再改 Key */
export { authenticateDeviceCredential }
