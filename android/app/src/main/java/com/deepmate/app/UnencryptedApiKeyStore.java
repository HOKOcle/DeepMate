package com.deepmate.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

/**
 * 设备未设锁屏、且用户拒绝先设置锁屏时的 API Key 兜底存储（设计决策 2026-12-05）。
 *
 * 安全说明（务必按原样告知用户）：
 * - 这里存的是 **明文**，只用于「设备没有锁屏且用户明确接受风险」的兜底路径；
 * - 不做任何加密，任何能拿到设备数据（root、备份、调试）的人都能读到；
 * - 一旦用户在系统里设置了锁屏，Web 层应改用 Keystore 加密存储，并调用
 *   clearApiKeyUnencrypted 清掉明文副本（插件方法已提供）；
 * - AndroidManifest 的 allowBackup 目前为 true，系统云备份可能把该明文带出去，
 *   正式发布建议 lead 评估关闭 allowBackup 或用 dataExtractionRules 排除。
 */
final class UnencryptedApiKeyStore {

    private static final String TAG = "DeepMateInsecureKey";

    /** 文件名与键名都带 insecure 字样，避免被误认为加密存储 */
    private static final String PREFS_NAME = "deepmate_api_key_insecure";
    private static final String KEY_API_KEY = "api_key";
    private static final String KEY_SAVED_AT = "saved_at";

    private UnencryptedApiKeyStore() {}

    static boolean save(Context context, String apiKey) {
        if (apiKey == null || apiKey.isEmpty()) {
            return false;
        }
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            boolean saved = prefs
                .edit()
                .putString(KEY_API_KEY, apiKey)
                .putLong(KEY_SAVED_AT, System.currentTimeMillis())
                .commit();
            if (!saved) {
                Log.w(TAG, "写入明文 API Key 失败");
            }
            return saved;
        } catch (RuntimeException error) {
            Log.w(TAG, "写入明文 API Key 异常", error);
            return false;
        }
    }

    static String load(Context context) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String apiKey = prefs.getString(KEY_API_KEY, null);
            return apiKey == null || apiKey.isEmpty() ? null : apiKey;
        } catch (RuntimeException error) {
            Log.w(TAG, "读取明文 API Key 异常", error);
            return null;
        }
    }

    static boolean clear(Context context) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            return prefs.edit().remove(KEY_API_KEY).remove(KEY_SAVED_AT).commit();
        } catch (RuntimeException error) {
            Log.w(TAG, "清除明文 API Key 异常", error);
            return false;
        }
    }
}
