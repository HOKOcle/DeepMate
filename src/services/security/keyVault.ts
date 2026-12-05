/**
 * API Key 的加密存储（规格 §17）：
 * - Web：WebCrypto AES-GCM，密钥由用户 PIN 经 PBKDF2 派生；禁止哈希存储（哈希不可逆，Key 需要还原）。
 * - Android：优先走 Android Keystore 原生插件；插件不可用时回落 WebCrypto。
 * 换签名/丢密钥导致解密失败时只标记「需要重新填写」，不抛到界面、不崩溃。
 */
import { isNative } from '../platform/index.js'
import { rootPaths } from '../storage/paths.js'
import { readVersioned, writeVersioned } from '../storage/records.js'
import { removeVfs } from '../storage/vfs.js'

type VaultFile = {
  version: number
  mode: 'webcrypto' | 'keystore'
  /** PBKDF2 盐，base64 */
  salt: string
  /** AES-GCM IV，base64 */
  iv: string
  /** 密文，base64 */
  cipher: string
  /** PIN 校验位：同一把钥匙加密的固定串，用来区分「PIN 错」与「密文损坏」 */
  checkIv?: string
  checkCipher?: string
  iterations: number
  createdAt: number
}

/** 校验位明文：解出来等于它说明 PIN 正确 */
const CHECK_PLAINTEXT = 'deepmate-vault-check'

const PBKDF2_ITERATIONS = 210_000
const KEY_ALGORITHM = { name: 'AES-GCM', length: 256 } as const

let vault: VaultFile | null = null
let loaded = false
/** 解锁后保留派生密钥，重新加密 / 修改 PIN 时复用；不保留 PIN 本身 */
let unlockedKey: CryptoKey | null = null
let reentryNeeded = false

const toBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

const fromBase64 = (text: string): Uint8Array => {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

const randomBytes = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length))

/** TS 7 的 DOM 类型区分 Uint8Array<ArrayBufferLike> 与 BufferSource；这里统一转成 ArrayBuffer */
const asBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

const deriveKey = async (pin: string, salt: Uint8Array): Promise<CryptoKey> => {
  const material = await crypto.subtle.importKey(
    'raw',
    asBuffer(new TextEncoder().encode(pin)),
    'PBKDF2',
    false,
    ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: asBuffer(salt), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    material,
    KEY_ALGORITHM,
    false,
    ['encrypt', 'decrypt']
  )
}

const encryptWith = async (key: CryptoKey, plaintext: string) => {
  const iv = randomBytes(12)
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: asBuffer(iv) },
    key,
    asBuffer(new TextEncoder().encode(plaintext))
  )
  return { iv: toBase64(iv), cipher: toBase64(new Uint8Array(cipher)) }
}

const decryptWith = async (key: CryptoKey, iv: string, cipher: string): Promise<string> =>
  new TextDecoder().decode(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: asBuffer(fromBase64(iv)) },
      key,
      asBuffer(fromBase64(cipher))
    )
  )

/** 原生 Keystore 方法：插件不存在时返回 null，调用方回落 WebCrypto */
type NativeCipher = { cipher?: string }

const nativeEncrypt = async (plaintext: string): Promise<string | null> => {
  if (!isNative()) {
    return null
  }
  const result = (await callKeystore('encryptKey', { plaintext })) as NativeCipher | null
  return result?.cipher ?? null
}

const nativeDecrypt = async (cipher: string): Promise<string | null> => {
  if (!isNative()) {
    return null
  }
  const result = (await callKeystore('decryptKey', { cipher })) as { plaintext?: string } | null
  return result?.plaintext ?? null
}

const callKeystore = async (
  method: string,
  args: Record<string, unknown>
): Promise<unknown | null> => {
  const capacitor = (globalThis as { Capacitor?: { Plugins?: Record<string, unknown> } }).Capacitor
  const plugin = capacitor?.Plugins?.Remember2Platform as
    | Record<string, ((args: Record<string, unknown>) => Promise<unknown>) | undefined>
    | undefined
  const fn = plugin?.[method]
  if (!fn) {
    return null
  }
  try {
    return await fn(args)
  } catch {
    return null
  }
}

export const initVault = async (): Promise<void> => {
  vault = await readVersioned<VaultFile>(rootPaths.apiKey, 'secret')
  loaded = true
}

/** 是否已经设置过 Key + PIN */
export const hasVault = (): boolean => vault !== null

/** 解密失败（换签名、密码错误）需要用户重新填写 Key */
export const needsKeyReentry = (): boolean => reentryNeeded

export const clearVault = async (): Promise<void> => {
  vault = null
  unlockedKey = null
  reentryNeeded = false
  await removeVfs(rootPaths.apiKey)
}

/** 首次设置：PIN + API Key */
export const setupVault = async (pin: string, apiKey: string): Promise<void> => {
  const now = Date.now()
  const nativeCipher = await nativeEncrypt(apiKey)
  if (nativeCipher) {
    vault = {
      version: 0,
      mode: 'keystore',
      salt: '',
      iv: '',
      cipher: nativeCipher,
      iterations: 0,
      createdAt: now,
    }
    await writeVersioned(rootPaths.apiKey, vault)
    return
  }
  const salt = randomBytes(16)
  const key = await deriveKey(pin, salt)
  const { iv, cipher } = await encryptWith(key, apiKey)
  const check = await encryptWith(key, CHECK_PLAINTEXT)
  vault = {
    version: 0,
    mode: 'webcrypto',
    salt: toBase64(salt),
    iv,
    cipher,
    checkIv: check.iv,
    checkCipher: check.cipher,
    iterations: PBKDF2_ITERATIONS,
    createdAt: now,
  }
  unlockedKey = key
  await writeVersioned(rootPaths.apiKey, vault)
}

/** 解锁：返回 API Key；PIN 错误或密文损坏返回 null（界面据此提示） */
export const unlockVault = async (pin: string): Promise<string | null> => {
  if (!vault) {
    return null
  }
  if (vault.mode === 'keystore') {
    const plaintext = await nativeDecrypt(vault.cipher)
    if (plaintext === null) {
      reentryNeeded = true
      return null
    }
    return plaintext
  }
  try {
    const key = await deriveKey(pin, fromBase64(vault.salt))
    // 先校验 PIN：能解开校验位说明 PIN 对，解不开只是输错，不标记「需要重新填写」
    if (vault.checkIv && vault.checkCipher) {
      try {
        const check = await decryptWith(key, vault.checkIv, vault.checkCipher)
        if (check !== CHECK_PLAINTEXT) {
          return null
        }
      } catch {
        return null
      }
    }
    const plaintext = await decryptWith(key, vault.iv, vault.cipher)
    unlockedKey = key
    reentryNeeded = false
    return plaintext
  } catch {
    // PIN 正确但密文解不开：换签名 / 清空证书后的旧密文，只提示重新填写，不崩溃
    reentryNeeded = true
    return null
  }
}

/** 已解锁状态下更换 API Key：用内存里的派生密钥重新加密 */
export const replaceApiKey = async (apiKey: string): Promise<boolean> => {
  if (!vault) {
    return false
  }
  if (vault.mode === 'keystore') {
    const cipher = await nativeEncrypt(apiKey)
    if (!cipher) {
      return false
    }
    vault = { ...vault, cipher, createdAt: Date.now() }
    await writeVersioned(rootPaths.apiKey, vault)
    return true
  }
  if (!unlockedKey) {
    return false
  }
  const { iv, cipher } = await encryptWith(unlockedKey, apiKey)
  const check = await encryptWith(unlockedKey, CHECK_PLAINTEXT)
  vault = { ...vault, iv, cipher, checkIv: check.iv, checkCipher: check.cipher, createdAt: Date.now() }
  await writeVersioned(rootPaths.apiKey, vault)
  return true
}

/** 修改 PIN：先用旧 PIN 解开，再用新 PIN 重新加密 */
export const changePin = async (oldPin: string, newPin: string): Promise<boolean> => {
  const apiKey = await unlockVault(oldPin)
  if (apiKey === null) {
    return false
  }
  if (vault?.mode === 'keystore') {
    return true
  }
  await setupVault(newPin, apiKey)
  return true
}

/** 解密失败后用户重新填写：清掉旧密文并重建 */
export const recoverWithNewKey = async (pin: string, apiKey: string): Promise<void> => {
  reentryNeeded = false
  await clearVault()
  await setupVault(pin, apiKey)
}

export const isVaultLoaded = (): boolean => loaded

/** 当前密文是否由 Android Keystore 保管（Web 端为 false） */
export const isNativeVault = (): boolean => vault?.mode === 'keystore'
