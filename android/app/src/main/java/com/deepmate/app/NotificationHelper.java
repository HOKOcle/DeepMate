package com.deepmate.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

/**
 * 通知（规格 §10.5）：
 * - 单条存在：固定 tag + 固定 id，新的覆盖旧的；
 * - 正文就是角色说的那句话（由调用方传入），不写「你有新消息」；
 * - 点击进入对应会话（chatId extra → MainActivity → WebView 事件 remember2:open-chat）；
 * - 默认系统提示音，不朗读内容。
 */
final class NotificationHelper {

    static final String CHANNEL_ID = "deepmate-proactive";
    static final String NOTIFICATION_TAG = "deepmate-proactive";
    static final int NOTIFICATION_ID = 2001;
    private static final int CONTENT_INTENT_REQUEST_CODE = 41002;

    private NotificationHelper() {}

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            context.getString(R.string.notification_channel_proactive),
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription(context.getString(R.string.notification_channel_proactive_desc));
        channel.enableVibration(true);
        channel.setShowBadge(true);
        manager.createNotificationChannel(channel);
    }

    /**
     * 显示/覆盖主动消息通知。
     *
     * @return 是否成功发出（权限缺失、正文为空、系统关闭通知时返回 false，调用方不崩溃）
     */
    static boolean showProactive(Context context, String title, String body, String chatId, String roleId) {
        if (body == null || body.trim().isEmpty()) {
            return false;
        }
        if (!canPostNotifications(context) || !notificationsEnabled(context)) {
            return false;
        }
        ensureChannel(context);

        Intent intent = new Intent(context, MainActivity.class);
        intent.setAction(Intent.ACTION_MAIN);
        intent.addCategory(Intent.CATEGORY_LAUNCHER);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (chatId != null) {
            intent.putExtra(MainActivity.EXTRA_CHAT_ID, chatId);
        }
        if (roleId != null) {
            intent.putExtra(MainActivity.EXTRA_ROLE_ID, roleId);
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(context, CONTENT_INTENT_REQUEST_CODE, intent, flags);

        Notification notification = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_deepmate)
            .setContentTitle(title == null || title.isEmpty() ? context.getString(R.string.app_name) : title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            // 规格 §10.5：默认开启系统提示音，不朗读内容
            .setDefaults(NotificationCompat.DEFAULT_SOUND)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setContentIntent(contentIntent)
            .build();
        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_TAG, NOTIFICATION_ID, notification);
            return true;
        } catch (SecurityException error) {
            // Android 13+ 未授予 POST_NOTIFICATIONS；不让前端崩溃
            return false;
        }
    }

    static void clear(Context context) {
        try {
            NotificationManagerCompat.from(context).cancel(NOTIFICATION_TAG, NOTIFICATION_ID);
        } catch (RuntimeException ignored) {
            // 通知服务不可用时忽略
        }
    }

    static boolean notificationsEnabled(Context context) {
        try {
            return NotificationManagerCompat.from(context).areNotificationsEnabled();
        } catch (RuntimeException error) {
            return false;
        }
    }

    static boolean canPostNotifications(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return true;
        }
        return context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }
}
