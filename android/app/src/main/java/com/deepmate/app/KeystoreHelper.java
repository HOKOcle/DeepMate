package com.deepmate.app;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.KeyStore;
import java.security.UnrecoverableKeyException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * API Key 的 Android Keystore 加密（规格 §17）。
 *
 * - 算法：AES/GCM/NoPadding，256-bit，密钥别名固定 remember2-api-key（不允许改名，否则旧密文解不开）；
 * - 密文格式：版本号(1 byte) + IV 长度(1 byte) + IV + 密文，整体 Base64；
 * - 不清除 Key、不做哈希（哈希不可逆，Key 需要还原）；
 * - 换签名 / 系统清除密钥后解密抛 KeyPermanentlyInvalidatedException，由插件转成
 *   KEY_INVALIDATED 错误码，前端提示重新填写，不崩溃。
 */
final class KeystoreHelper {

    /** 固定别名：规格要求 remember2-api-key */
    private static final String KEY_ALIAS = "remember2-api-key";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;
    private static final int IV_BYTES = 12;
    private static final int KEY_SIZE_BITS = 256;
    private static final byte FORMAT_VERSION = 1;

    private KeystoreHelper() {}

    static String encrypt(String plaintext) throws GeneralSecurityException, IOException {
        SecretKey key = getOrCreateKey();
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] iv = cipher.getIV();
        if (iv == null || iv.length == 0 || iv.length > 255) {
            throw new GeneralSecurityException("Keystore 返回的 IV 不可用");
        }
        byte[] cipherText = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        byte[] output = new byte[2 + iv.length + cipherText.length];
        output[0] = FORMAT_VERSION;
        output[1] = (byte) iv.length;
        System.arraycopy(iv, 0, output, 2, iv.length);
        System.arraycopy(cipherText, 0, output, 2 + iv.length, cipherText.length);
        return Base64.encodeToString(output, Base64.NO_WRAP);
    }

    static String decrypt(String encoded) throws GeneralSecurityException, IOException {
        byte[] input;
        try {
            input = Base64.decode(encoded, Base64.NO_WRAP);
        } catch (IllegalArgumentException error) {
            throw new GeneralSecurityException("密文不是合法的 Base64", error);
        }
        if (input.length < 3 || input[0] != FORMAT_VERSION) {
            throw new GeneralSecurityException("不支持的密文格式版本");
        }
        int ivLength = input[1] & 0xFF;
        if (ivLength <= 0 || ivLength >= input.length - 1) {
            throw new GeneralSecurityException("密文 IV 长度异常");
        }
        byte[] iv = new byte[ivLength];
        System.arraycopy(input, 2, iv, 0, ivLength);
        byte[] cipherText = new byte[input.length - 2 - ivLength];
        System.arraycopy(input, 2 + ivLength, cipherText, 0, cipherText.length);

        SecretKey key = getExistingKey();
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        return new String(cipher.doFinal(cipherText), StandardCharsets.UTF_8);
    }

    /** Keystore 是否可用（老设备 / 部分模拟器可能没有 AndroidKeyStore） */
    static boolean isAvailable() {
        try {
            KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
            keyStore.load(null);
            return true;
        } catch (Exception error) {
            return false;
        }
    }

    private static SecretKey getExistingKey() throws GeneralSecurityException, IOException {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);
        Key key = keyStore.getKey(KEY_ALIAS, null);
        if (!(key instanceof SecretKey)) {
            throw new UnrecoverableKeyException("Keystore 中没有可用的 API Key 密钥（可能需要重新填写 API Key）");
        }
        return (SecretKey) key;
    }

    private static SecretKey getOrCreateKey() throws GeneralSecurityException, IOException {
        try {
            return getExistingKey();
        } catch (UnrecoverableKeyException missing) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
            KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(KEY_SIZE_BITS)
                // GCM 必须每次随机 IV，Keystore 默认随机加密即可
                .setRandomizedEncryptionRequired(true)
                // 设计决策 2026-12-05：聊天过程中不反复验证身份，密钥不能绑定用户认证。
                // 身份验证只做「进入 API 设置页」的 UI 门禁（见 DeviceAuthHelper），
                // 所以这里必须显式关闭 userAuthenticationRequired（false 也是默认值，写明便于代码审查）。
                .setUserAuthenticationRequired(false);
            generator.init(spec.build());
            return generator.generateKey();
        }
    }
}
