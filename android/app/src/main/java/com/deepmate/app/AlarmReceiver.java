package com.deepmate.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;
import org.json.JSONObject;

/**
 * 精确闹钟触发（规格 §10.4）：
 * - 唤醒不等于联网：这里只做本地判断，不发网络请求、不轮询；
 * - 未到阈值（notBefore）立即结束并重排，不做任何事；
 * - 到点且 App 不在前台：正文由 schedule 时预先写入 spec（角色那句话），直接发通知，点击进会话；
 * - App 在前台：派发 remember2:alarm 交给 Web 层就地处理，避免重复打扰。
 */
public class AlarmReceiver extends BroadcastReceiver {

    static final String EXTRA_SPEC = "spec";
    private static final String TAG = "DeepMateAlarm";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) {
            return;
        }
        String spec = intent.getStringExtra(EXTRA_SPEC);
        if (spec == null || spec.isEmpty()) {
            spec = AlarmScheduler.loadSpec(context);
        }
        if (spec == null || spec.isEmpty()) {
            return;
        }
        JSONObject json;
        try {
            json = new JSONObject(spec);
        } catch (Exception error) {
            Log.e(TAG, "闹钟 spec 不是合法 JSON，丢弃", error);
            AlarmScheduler.markFired(context);
            return;
        }

        long notBefore = json.optLong("notBefore", 0L);
        long now = System.currentTimeMillis();
        if (notBefore > now) {
            // 未到阈值：立即结束，只把闹钟重新排到 notBefore
            AlarmScheduler.schedule(context, notBefore, spec, true);
            return;
        }

        AlarmScheduler.markFired(context);

        String chatId = json.optString("chatId", "");
        String roleId = json.optString("roleId", "");
        String title = json.optString("title", "");
        String body = json.optString("body", "");

        // 进程还活着：把闹钟交给 Web 层（前台会就地出现，后台可尝试生成并弹通知）
        if (MainActivity.hasWebView()) {
            MainActivity.dispatchWebEvent("remember2:alarm", json.toString());
            return;
        }
        // 进程已被系统回收：没有预置正文（正文必须是角色说的话）就不发通知，
        // 打开 App 时由 Web 层补一条作为兜底（规格 §10.4）。
        if (body.trim().isEmpty()) {
            return;
        }
        NotificationHelper.showProactive(context, title, body, chatId, roleId);
    }
}
