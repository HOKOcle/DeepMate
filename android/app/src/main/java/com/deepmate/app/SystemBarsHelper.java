package com.deepmate.app;

import android.app.Activity;
import android.graphics.Color;
import android.os.Build;
import android.util.Log;
import android.view.Window;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

/**
 * 系统栏（状态栏 / 导航栏）明暗与透明控制。
 *
 * 背景透明由两处保证，这里只做幂等兜底：
 * - 主题 `AppTheme` 已设 `android:statusBarColor` / `android:navigationBarColor` 为 transparent，
 *   `android:windowDrawsSystemBarBackgrounds=true`，且无 `fitsSystemWindows` 设置；
 * - `MainActivity.onCreate` 调用 `EdgeToEdge.enable(this)` + `WindowCompat.setDecorFitsSystemWindows(false)`，
 *   内容延伸到系统栏下方。
 *
 * 由于 Web 深浅色主题与系统深色模式可能不一致（应用内手动切主题），
 * 需要由 Web 在主题切换时调 `Remember2Platform.setSystemBarsTheme({dark})` 动态改图标明暗：
 * - dark=true（深色背景）→ 浅色图标：isAppearanceLightStatusBars/NavigationBars = false；
 * - dark=false（浅色背景）→ 深色图标：true。
 */
final class SystemBarsHelper {

    private static final String TAG = "DeepMateBars";

    /** Android 15（API 35）起强制 edge-to-edge，setStatusBarColor / setNavigationBarColor 已废弃 */
    private static final int API_EDGE_TO_EDGE_ENFORCED = 35;

    private SystemBarsHelper() {}

    /**
     * 应用系统栏明暗；必须在主线程调用。
     *
     * @param dark 当前 Web 主题是否为深色
     * @return true 表示已应用；Activity 不可用 / API 异常时返回 false（不抛）
     */
    @SuppressWarnings("deprecation")
    static boolean apply(Activity activity, boolean dark) {
        if (activity == null || activity.isFinishing()) {
            return false;
        }
        try {
            Window window = activity.getWindow();
            if (window == null) {
                return false;
            }
            if (Build.VERSION.SDK_INT < API_EDGE_TO_EDGE_ENFORCED) {
                // 低版本再显式设一次透明：防止启动主题 / 部分 ROM 把系统栏画成色块
                window.setStatusBarColor(Color.TRANSPARENT);
                window.setNavigationBarColor(Color.TRANSPARENT);
            }
            // 幂等：保证内容仍延伸到系统栏下（EdgeToEdge 已在 onCreate 设为 false）
            WindowCompat.setDecorFitsSystemWindows(window, false);
            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, window.getDecorView());
            if (controller == null) {
                return false;
            }
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!dark);
            return true;
        } catch (RuntimeException error) {
            Log.w(TAG, "设置系统栏明暗失败", error);
            return false;
        }
    }
}
