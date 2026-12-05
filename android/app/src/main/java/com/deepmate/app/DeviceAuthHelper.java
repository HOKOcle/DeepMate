package com.deepmate.app;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.fragment.app.FragmentActivity;
import java.util.concurrent.Executor;

/**
 * 系统身份验证（设计决策 2026-12-05）：App 内不再设置 PIN，只在打开「API 设置页」时
 * 用系统锁屏身份验证（锁屏密码 / 图案 / 指纹）做 UI 门禁。
 *
 * 实现分层（按 API 级别）：
 * - Android 11（API 30）+：androidx.biometric.BiometricPrompt，
 *   setAllowedAuthenticators(BIOMETRIC_WEAK | DEVICE_CREDENTIAL)。
 *   DEVICE_CREDENTIAL 只有在 API 30+ 才允许与生物识别组合，因此低版本不尝试组合；
 * - Android 8.0（API 26）– Android 10（API 29）：androidx.biometric 1.1.0 不支持
 *   DEVICE_CREDENTIAL 组合，改用 KeyguardManager.createConfirmDeviceCredentialIntent
 *   拉起系统锁屏确认页（返回 RESULT_OK 视为验证通过）；
 * - 两者都不可用时视为验证失败（返回 authenticated=false），不抛异常到 Web。
 *
 * 注意：这里只做「进入设置页」的门禁。Keystore 里的 API Key 密钥本身
 * 不绑定用户认证（setUserAuthenticationRequired(false)），否则聊天过程中每次
 * 解密都要弹指纹，与「聊天不验证」的要求冲突。
 */
final class DeviceAuthHelper {

    private static final String TAG = "DeepMateAuth";

    /** 验证结果回调；始终在主线程执行 */
    interface AuthCallback {
        void onAuthResult(boolean authenticated, String reason);
    }

    /** 当前正在显示的系统验证框；仅用于取消与防 GC */
    private BiometricPrompt prompt;
    private AuthCallback currentCallback;

    /** KeyguardManager.isDeviceSecure()：设备是否设了锁屏（PIN / 图案 / 密码） */
    static boolean isDeviceSecure(Context context) {
        try {
            KeyguardManager manager =
                (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
            return manager != null && manager.isDeviceSecure();
        } catch (RuntimeException error) {
            Log.w(TAG, "查询锁屏状态失败", error);
            return false;
        }
    }

    /** 低版本兜底：系统锁屏确认页 Intent；设备未设锁屏或系统不支持时返回 null */
    static Intent createKeyguardIntent(Context context, String title, String subtitle) {
        try {
            KeyguardManager manager =
                (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
            if (manager == null) {
                return null;
            }
            Intent intent = manager.createConfirmDeviceCredentialIntent(title, subtitle);
            if (intent == null) {
                return null;
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            return intent;
        } catch (RuntimeException error) {
            Log.w(TAG, "创建系统锁屏确认页失败", error);
            return null;
        }
    }

    /** 打开系统「安全」设置页，供用户先设置锁屏；返回是否成功拉起 */
    static boolean openSecuritySettings(Context context) {
        try {
            Intent intent = new Intent(Settings.ACTION_SECURITY_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            return true;
        } catch (ActivityNotFoundException missing) {
            Log.w(TAG, "系统没有安全设置页，改为打开设置首页", missing);
        } catch (RuntimeException error) {
            Log.w(TAG, "打开安全设置页失败", error);
        }
        try {
            // 部分 ROM 没有独立的「安全」页：退化到设置首页，用户仍可自己找到锁屏设置
            Intent fallback = new Intent(Settings.ACTION_SETTINGS);
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(fallback);
            return true;
        } catch (RuntimeException error) {
            Log.w(TAG, "打开设置首页失败", error);
            return false;
        }
    }

    /**
     * 尝试拉起 BiometricPrompt（DEVICE_CREDENTIAL）。必须在主线程调用。
     *
     * @return true 表示系统验证界面已显示，结果通过 callback 返回；
     *         false 表示当前 API 版本 / 设备不支持，调用方改用 KeyguardManager 兜底。
     */
    boolean showBiometricPrompt(
        FragmentActivity activity,
        String title,
        String subtitle,
        AuthCallback callback
    ) {
        if (activity == null || activity.isFinishing()) {
            return false;
        }
        // DEVICE_CREDENTIAL 与生物识别组合只有 API 30+ 支持
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return false;
        }
        try {
            currentCallback = callback;
            prompt = new BiometricPrompt(
                activity,
                new Executor() {
                    @Override
                    public void execute(Runnable command) {
                        activity.runOnUiThread(command);
                    }
                },
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        deliver(true, "");
                    }

                    @Override
                    public void onAuthenticationError(int errorCode, CharSequence errString) {
                        deliver(false, reasonOf(errorCode, errString));
                    }

                    // onAuthenticationFailed：本次指纹不匹配，系统会让用户重试，不结束调用
                }
            );
            BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setSubtitle(subtitle)
                .setAllowedAuthenticators(
                    BiometricManager.Authenticators.BIOMETRIC_WEAK
                        | BiometricManager.Authenticators.DEVICE_CREDENTIAL
                )
                .setConfirmationRequired(false)
                .build();
            prompt.authenticate(info);
            return true;
        } catch (RuntimeException error) {
            // 例如 FragmentManager 状态已保存 / ROM 不支持该组合：交给锁屏确认页兜底
            Log.w(TAG, "系统验证框不可用，改用锁屏确认页", error);
            clear();
            return false;
        }
    }

    /** 取消当前验证（不会回调 currentCallback） */
    void cancel() {
        currentCallback = null;
        BiometricPrompt active = prompt;
        prompt = null;
        if (active != null) {
            try {
                active.cancelAuthentication();
            } catch (RuntimeException error) {
                Log.w(TAG, "取消系统验证失败", error);
            }
        }
    }

    /** 清空内部引用（不触发取消） */
    private void clear() {
        currentCallback = null;
        prompt = null;
    }

    private void deliver(boolean authenticated, String reason) {
        AuthCallback callback = currentCallback;
        clear();
        if (callback != null) {
            callback.onAuthResult(authenticated, reason);
        }
    }

    private String reasonOf(int errorCode, CharSequence errString) {
        String message = errString == null ? "" : errString.toString();
        switch (errorCode) {
            case BiometricPrompt.ERROR_USER_CANCELED:
            case BiometricPrompt.ERROR_NEGATIVE_BUTTON:
            case BiometricPrompt.ERROR_CANCELED:
                return "USER_CANCELED";
            case BiometricPrompt.ERROR_NO_BIOMETRICS:
                return "NO_BIOMETRICS";
            case BiometricPrompt.ERROR_HW_NOT_PRESENT:
            case BiometricPrompt.ERROR_HW_UNAVAILABLE:
                return "BIOMETRIC_UNAVAILABLE";
            case BiometricPrompt.ERROR_LOCKOUT:
            case BiometricPrompt.ERROR_LOCKOUT_PERMANENT:
                return "TOO_MANY_ATTEMPTS";
            default:
                return message.isEmpty() ? "AUTH_ERROR_" + errorCode : message;
        }
    }
}
