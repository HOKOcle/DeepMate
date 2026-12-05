/**
 * 解锁页（规格 §17）：已存在加密 Key 时，启动先输入 PIN 解密。
 *
 * - PIN 错误：提示「PIN 不正确」，可重试；
 * - 换签名 / 密文损坏导致无法解密：显示「无法解密，请重新填写 API Key」，
 *   并提供重新设置 PIN + 重填 Key 的入口，不崩溃；
 * - 解密成功：把明文 Key 放回内存（settings.apiKey）后交给 onUnlocked。
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  hasVault,
  initVault,
  isVaultLoaded,
  needsKeyReentry,
  unlockVault,
} from '../../services/security/keyVault.js'
import { setApiKey } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { PinSetupForm } from './PinSetup.js'
import styles from './Settings.module.css'

export const PinGate = ({ onUnlocked }: { onUnlocked: (apiKey: string) => void }) => {
  const t = useTranslate()
  const [ready, setReady] = useState(isVaultLoaded())
  const [vaultExists, setVaultExists] = useState(hasVault())
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<'pin' | 'decrypt' | null>(null)
  const [recovering, setRecovering] = useState(false)
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    []
  )

  useEffect(() => {
    if (isVaultLoaded()) {
      setVaultExists(hasVault())
      return
    }
    let cancelled = false
    void initVault()
      .then(() => {
        if (!cancelled) {
          setVaultExists(hasVault())
          setReady(true)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReady(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const unlock = async () => {
    if (!pin || busy) {
      return
    }
    setBusy(true)
    setFailure(null)
    try {
      const apiKey = await unlockVault(pin)
      if (apiKey === null) {
        if (alive.current) {
          setFailure(needsKeyReentry() ? 'decrypt' : 'pin')
          setPin('')
        }
        return
      }
      setApiKey(apiKey)
      if (alive.current) {
        onUnlocked(apiKey)
      }
    } catch {
      // 任何底层解密异常都按「无法解密」处理，不让页面崩掉
      if (alive.current) {
        setFailure('decrypt')
      }
    } finally {
      if (alive.current) {
        setBusy(false)
      }
    }
  }

  const onRecovered = (apiKey: string) => {
    setApiKey(apiKey)
    onUnlocked(apiKey)
  }

  return (
    <div className={styles.pinScreen} role="dialog" aria-modal="true" aria-label={t('stPinGateTitle')}>
      <div className={styles.pinCard}>
        <div className={styles.pinBrand}>{t('stProductName')}</div>
        <h1 className={styles.pinTitle}>{t('stPinGateTitle')}</h1>
        {!vaultExists ? (
          // 兜底：加密文件不存在（被清掉或首次），直接走设置流程
          ready ? (
            <PinSetupForm onDone={onRecovered} desc={t('stPinSetupDesc')} />
          ) : (
            <p className={styles.pinDesc}>{t('stPinLoading')}</p>
          )
        ) : recovering ? (
          <>
            <p className={styles.pinDesc}>{t('stPinRecoverDesc')}</p>
            <PinSetupForm onDone={onRecovered} recovery />
          </>
        ) : (
          <>
            <p className={styles.pinDesc}>{t('stPinGateDesc')}</p>
            <label className={styles.pinField}>
              <span className={styles.pinFieldLabel}>{t('stPinInputLabel')}</span>
              <input
                className={styles.pinInput}
                type="password"
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                maxLength={12}
                value={pin}
                disabled={busy}
                placeholder="••••"
                aria-label={t('stPinInputLabel')}
                onChange={(event) =>
                  setPin(event.currentTarget.value.replace(/\D/g, '').slice(0, 12))
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    void unlock()
                  }
                }}
              />
            </label>
            {failure ? (
              <div className={styles.pinError} role="alert">
                {t(failure === 'decrypt' ? 'stPinDecryptFailed' : 'stPinWrong')}
              </div>
            ) : null}
            <Button block className={styles.pinSubmit} disabled={busy || !pin} onClick={() => void unlock()}>
              {busy ? t('stPinUnlocking') : t('stPinUnlock')}
            </Button>
            {/* 恢复入口常驻：只在解密失败时才露出来，等于把忘 PIN 的人锁在门外 */}
            <button
              type="button"
              className={styles.pinLink}
              onClick={() => {
                setFailure(null)
                setRecovering(true)
              }}
            >
              {t('stPinRecover')}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
