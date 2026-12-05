package com.deepmate.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 开机 / 应用升级后重排精确闹钟（规格 §10.4：AlarmManager 在重启后全部丢失）。
 * 只重排已经存在的那一个主动开口闹钟，不做其它后台工作。
 */
public class BootReceiver extends BroadcastReceiver {

    private static final String ACTION_QUICKBOOT_POWERON = "android.intent.action.QUICKBOOT_POWERON";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) {
            return;
        }
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
            || ACTION_QUICKBOOT_POWERON.equals(action)
            || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            AlarmScheduler.rescheduleFromStorage(context);
        }
    }
}
