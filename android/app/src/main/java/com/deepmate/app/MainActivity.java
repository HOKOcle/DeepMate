package com.deepmate.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.view.WindowCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import java.lang.ref.WeakReference;
import org.json.JSONObject;

/**
 * DeepMate 的 Android 容器（规格 §18）。
 *
 * 职责：
 * - 注册 Remember2Platform 插件（Capacitor 9：必须在 super.onCreate 之前 registerPlugin）；
 * - 边到边 + 状态栏/导航栏明暗（规格 §18.2）；
 * - 返回键：先派发 remember2:back 给 Web，Web 未处理才结束界面；
 * - 通知点击进入会话：chatId extra → WebView 事件 remember2:open-chat；
 * - onDestroy 完整销毁 WebView（about:blank / 清空 client / removeAllViews / destroy）。
 */
public class MainActivity extends BridgeActivity {

    public static final String EXTRA_CHAT_ID = "chatId";
    public static final String EXTRA_ROLE_ID = "roleId";

    private static final String TAG = "DeepMate";

    /**
     * 返回键探测脚本：dispatchEvent 返回 false 表示 Web 端调用了 preventDefault（已处理）。
     * 返回 '0' = Web 已处理；'1' = 未处理，原生结束界面。
     */
    private static final String BACK_DISPATCH_JS =
        "(function(){try{var handled=!window.dispatchEvent(new CustomEvent('remember2:back',{cancelable:true}));"
            + "return handled?'0':'1';}catch(e){return '1';}})()";

    private static WeakReference<MainActivity> instance = new WeakReference<>(null);
    private static volatile boolean resumed = false;

    private Remember2WebChromeClient webChromeClient;
    private ActivityResultLauncher<Intent> fileChooserLauncher;
    private ActivityResultLauncher<String> micPermissionLauncher;
    private String pendingChatId;
    private boolean webReady = false;
    private boolean webViewCleaned = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Capacitor 9 用法：插件必须在 super.onCreate() 之前注册
        registerPlugin(Remember2Plugin.class);
        super.onCreate(savedInstanceState);

        instance = new WeakReference<>(this);
        // 边到边（规格 §18.2）：页面用 env(safe-area-inset-*) 避让系统栏
        EdgeToEdge.enable(this);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        applySystemBarAppearance();

        registerActivityLaunchers();
        installWebChromeClient();
        installBackHandler();
        handleNotificationIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleNotificationIntent(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        resumed = true;
        dispatchWebEventInternal("remember2:app-resume", "null");
    }

    @Override
    public void onPause() {
        resumed = false;
        // 规格 §18.2：切后台停止录音（Web 层监听该事件停止采集；原生不再放行麦克风申请）
        dispatchWebEventInternal("remember2:app-pause", "null");
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (webChromeClient != null) {
            // 未返回的文件选择 / 麦克风申请先取消，避免回调悬挂
            webChromeClient.cancelPendingFileChooser();
            webChromeClient.denyPendingAudio();
        }
        cleanupWebView();
        super.onDestroy();
        MainActivity current = instance.get();
        if (current == this) {
            instance.clear();
        }
        resumed = false;
    }

    @Override
    public void onDetachedFromWindow() {
        // onDestroy 已完整销毁 WebView；这里不再调用 Capacitor 的二次销毁
        if (!webViewCleaned) {
            super.onDetachedFromWindow();
        }
    }

    /* ---------------- WebView 生命周期 ---------------- */

    private void cleanupWebView() {
        if (webViewCleaned) {
            return;
        }
        webViewCleaned = true;
        Bridge bridge = getBridge();
        WebView webView = bridge == null ? null : bridge.getWebView();
        if (webView == null) {
            webChromeClient = null;
            return;
        }
        // 先断开 client 引用，再停止页面，最后销毁，避免页面回调打到已销毁的 Activity
        try {
            webView.setWebViewClient(null);
        } catch (RuntimeException error) {
            Log.w(TAG, "clear WebViewClient failed", error);
        }
        try {
            webView.setWebChromeClient(null);
        } catch (RuntimeException error) {
            Log.w(TAG, "clear WebChromeClient failed", error);
        }
        webChromeClient = null;
        try {
            webView.loadUrl("about:blank");
        } catch (RuntimeException error) {
            Log.w(TAG, "load about:blank failed", error);
        }
        try {
            webView.removeAllViews();
        } catch (RuntimeException error) {
            Log.w(TAG, "removeAllViews failed", error);
        }
        try {
            webView.destroy();
        } catch (RuntimeException error) {
            Log.w(TAG, "destroy WebView failed", error);
        }
    }

    /* ---------------- 返回键 ---------------- */

    private void installBackHandler() {
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    dispatchBackToWeb();
                }
            }
        );
    }

    private void dispatchBackToWeb() {
        Bridge bridge = getBridge();
        WebView webView = bridge == null ? null : bridge.getWebView();
        if (webView == null) {
            finish();
            return;
        }
        try {
            webView.evaluateJavascript(
                BACK_DISPATCH_JS,
                result -> {
                    boolean handledByWeb = result != null && result.contains("0");
                    if (!handledByWeb) {
                        // 不能回退 → 退到桌面（结束当前界面），再次打开回到上次会话
                        finish();
                    }
                }
            );
        } catch (RuntimeException error) {
            Log.w(TAG, "evaluate back handler failed", error);
            finish();
        }
    }

    /* ---------------- 通知进入会话 ---------------- */

    private void handleNotificationIntent(Intent intent) {
        if (intent == null) {
            return;
        }
        String chatId = intent.getStringExtra(EXTRA_CHAT_ID);
        if (chatId == null || chatId.isEmpty()) {
            return;
        }
        intent.removeExtra(EXTRA_CHAT_ID);
        pendingChatId = chatId;
        if (webReady) {
            deliverOpenChat(chatId);
        }
    }

    private void deliverOpenChat(String chatId) {
        String js = "window.dispatchEvent(new CustomEvent('remember2:open-chat',{detail:" + JSONObject.quote(chatId) + "}))";
        runJavascript(js);
    }

    /** 由插件调用：Web 启动时取走启动通知携带的 chatId（事件可能早于监听注册而丢失） */
    public String consumePendingChatId() {
        webReady = true;
        String chatId = pendingChatId;
        pendingChatId = null;
        return chatId;
    }

    /* ---------------- 文件选择 / 麦克风（供 WebChromeClient 调用） ---------------- */

    private void registerActivityLaunchers() {
        fileChooserLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (webChromeClient == null) {
                    return;
                }
                Uri[] uris = null;
                if (result.getResultCode() == Activity.RESULT_OK) {
                    uris = Remember2WebChromeClient.parseFileChooserResult(result.getData());
                }
                // 用户取消时传 null，对应 onReceiveValue(null)
                webChromeClient.finishFileChooser(uris);
            }
        );
        micPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(),
            granted -> {
                if (webChromeClient != null) {
                    webChromeClient.onMicPermissionResult(Boolean.TRUE.equals(granted));
                }
            }
        );
    }

    private void installWebChromeClient() {
        Bridge bridge = getBridge();
        if (bridge == null || bridge.getWebView() == null) {
            Log.w(TAG, "Bridge/WebView 未就绪，跳过 WebChromeClient 安装");
            return;
        }
        webChromeClient = new Remember2WebChromeClient(this, bridge);
        bridge.getWebView().setWebChromeClient(webChromeClient);
    }

    public boolean hasRecordAudioPermission() {
        return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    public void requestRecordAudioPermission() {
        try {
            micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO);
        } catch (RuntimeException error) {
            Log.w(TAG, "申请录音权限失败", error);
            if (webChromeClient != null) {
                webChromeClient.onMicPermissionResult(false);
            }
        }
    }

    /** 拉起系统文件选择器；用户取消时由 launcher 回调 null */
    public void launchFileChooser(WebChromeClient.FileChooserParams params) {
        Intent intent = params.createIntent();
        if (params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        fileChooserLauncher.launch(intent);
    }

    /* ---------------- WebView 事件派发 ---------------- */

    private void runJavascript(String script) {
        Bridge bridge = getBridge();
        WebView webView = bridge == null ? null : bridge.getWebView();
        if (webView == null) {
            return;
        }
        webView.post(() -> {
            if (webViewCleaned) {
                return;
            }
            try {
                webView.evaluateJavascript(script, null);
            } catch (RuntimeException error) {
                Log.w(TAG, "evaluateJavascript failed", error);
            }
        });
    }

    private void dispatchWebEventInternal(String eventName, String detailJson) {
        String detail = detailJson == null || detailJson.isEmpty() ? "null" : detailJson;
        runJavascript(
            "window.dispatchEvent(new CustomEvent(" + JSONObject.quote(eventName) + ",{detail:" + detail + "}))"
        );
    }

    public static boolean isForeground() {
        return resumed;
    }

    /** 进程还在（WebView 未销毁）时，闹钟可以派发事件让 Web 层就地生成内容 */
    public static boolean hasWebView() {
        MainActivity activity = instance.get();
        return activity != null && !activity.webViewCleaned;
    }

    /** 供 AlarmReceiver / 插件从任意线程派发事件到 WebView */
    public static void dispatchWebEvent(String eventName, String detailJson) {
        MainActivity activity = instance.get();
        if (activity != null) {
            activity.dispatchWebEventInternal(eventName, detailJson);
        }
    }

    /* ---------------- 系统栏明暗 ---------------- */

    private void applySystemBarAppearance() {
        boolean night =
            (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
        // 与 Web 主题切换共用同一套逻辑（Remember2Plugin.setSystemBarsTheme）
        SystemBarsHelper.apply(this, night);
    }
}
