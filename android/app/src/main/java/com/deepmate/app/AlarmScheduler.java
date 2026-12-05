package com.deepmate.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 精确闹钟（规格 §10.4）：
 * - 用 AlarmManager.setExactAndAllowWhileIdle 按「下次该说话的时间」反算，不轮询；
 * - 不使用前台服务、不做常驻进程；
 * - PendingIntent 指向 AlarmReceiver，发出后由它决定是否通知（未到阈值立即结束）；
 * - 闹钟 spec 存 SharedPreferences，重启后由 BootReceiver 重新排（AlarmManager 重启丢失）。
 */
final class AlarmScheduler {

    private static final String TAG = "DeepMateAlarm";
    /** 固定 requestCode：同一时间只保留一个主动开口闹钟 */
    private static final int ALARM_REQUEST_CODE = 41001;
    private static final String ACTION_EXACT_ALARM = "com.deepmate.app.action.EXACT_ALARM";
    private static final String PREFS_NAME = "deepmate_alarm";
    private static final String PREF_KEY_SPEC = "spec";

    private AlarmScheduler() {}

    /** Android 12+ 精确闹钟需要用户在系统设置里允许；11 及以下默认可用 */
    static boolean canScheduleExactAlarms(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return true;
        }
        AlarmManager manager = context.getSystemService(AlarmManager.class);
        return manager != null && manager.canScheduleExactAlarms();
    }

    /**
     * 排一个精确闹钟，并把 spec 存盘供重启后重排。
     *
     * @param atMillis 触发时间（epoch millis）
     * @param specJson 传给 AlarmReceiver 的 JSON（chatId / roleId / title / body / notBefore 等）
     * @param preferExact 是否使用精确闹钟；无权时退化为 setAndAllowWhileIdle（近似）
     * @return 是否已排上（无权时仍会排近似闹钟并返回 true，同时调用方应提示 needsPermission）
     */
    static boolean schedule(Context context, long atMillis, String specJson, boolean preferExact) {
        AlarmManager manager = context.getSystemService(AlarmManager.class);
        if (manager == null) {
            return false;
        }
        storeSpec(context, specJson);
        PendingIntent pendingIntent = buildPendingIntent(context, specJson);
        long triggerAt = Math.max(atMillis, System.currentTimeMillis() + 1000L);
        try {
            if (preferExact && canScheduleExactAlarms(context)) {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pendingIntent);
            } else {
                // 没有精确闹钟权限时的兜底：至少不轮询、不常驻，系统可能推迟到维护窗口
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pendingIntent);
            }
            return true;
        } catch (SecurityException error) {
            Log.e(TAG, "排精确闹钟失败：没有 SCHEDULE_EXACT_ALARM 权限", error);
            try {
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pendingIntent);
                return true;
            } catch (RuntimeException fallbackError) {
                Log.e(TAG, "排兜底闹钟也失败", fallbackError);
                return false;
            }
        } catch (RuntimeException error) {
            Log.e(TAG, "排闹钟失败", error);
            return false;
        }
    }

    static void cancel(Context context) {
        clearSpec(context);
        PendingIntent pendingIntent = buildPendingIntent(context, null);
        AlarmManager manager = context.getSystemService(AlarmManager.class);
        if (manager != null) {
            manager.cancel(pendingIntent);
        }
        pendingIntent.cancel();
    }

    /** 重启 / 应用升级后重排上次保存的闹钟 */
    static void rescheduleFromStorage(Context context) {
        String spec = loadSpec(context);
        if (spec == null || spec.isEmpty()) {
            return;
        }
        try {
            JSONObject json = new JSONObject(spec);
            long at = json.optLong("at", 0L);
            long notBefore = json.optLong("notBefore", 0L);
            long target = Math.max(at, notBefore);
            if (target <= System.currentTimeMillis()) {
                // 已经过期：交给打开 App 时的兜底补发，不在这里补通知
                clearSpec(context);
                return;
            }
            schedule(context, target, spec, true);
        } catch (JSONException error) {
            Log.e(TAG, "保存的闹钟 spec 不是合法 JSON，丢弃", error);
            clearSpec(context);
        }
    }

    /** 打开电池优化白名单设置（规格 §10.4） */
    static void openBatteryOptimizationSettings(Context context) {
        try {
            Intent direct = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            direct.setData(Uri.parse("package:" + context.getPackageName()));
            direct.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(direct);
            return;
        } catch (RuntimeException ignored) {
            // 部分 ROM 不接 direct intent，或未声明 REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
        }
        try {
            Intent list = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            list.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(list);
        } catch (RuntimeException error) {
            Log.e(TAG, "无法打开电池优化设置", error);
        }
    }

    /** 打开本应用的精确闹钟权限页（Android 12+） */
    static void openExactAlarmSettings(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
            intent.setData(Uri.parse("package:" + context.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
        } catch (RuntimeException error) {
            Log.e(TAG, "无法打开精确闹钟权限页", error);
        }
    }

    private static PendingIntent buildPendingIntent(Context context, String specJson) {
        Intent intent = new Intent(context, AlarmReceiver.class);
        intent.setAction(ACTION_EXACT_ALARM);
        if (specJson != null) {
            intent.putExtra(AlarmReceiver.EXTRA_SPEC, specJson);
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getBroadcast(context, ALARM_REQUEST_CODE, intent, flags);
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static void storeSpec(Context context, String specJson) {
        prefs(context).edit().putString(PREF_KEY_SPEC, specJson).apply();
    }

    static String loadSpec(Context context) {
        return prefs(context).getString(PREF_KEY_SPEC, null);
    }

    /** 闹钟已触发：清掉存盘 spec，避免 BootReceiver 重排已过期闹钟 */
    static void markFired(Context context) {
        clearSpec(context);
    }

    private static void clearSpec(Context context) {
        prefs(context).edit().remove(PREF_KEY_SPEC).apply();
    }
}
