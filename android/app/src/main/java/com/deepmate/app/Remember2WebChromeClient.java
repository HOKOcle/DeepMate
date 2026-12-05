package com.deepmate.app;

import android.content.ActivityNotFoundException;
import android.net.Uri;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.ArrayList;
import java.util.List;

/**
 * WebView 的 WebChromeClient（规格 §18.2 / §10.4）：
 * - onPermissionRequest：麦克风放行。切到后台时拒绝；回前台后 Web 层再次 getUserMedia 会重新走这里放行。
 * - onShowFileChooser：保存 ValueCallback，交给 MainActivity 拉起系统文件选择器；
 *   用户取消时回调 onReceiveValue(null)，避免 <input type="file"> 永久悬挂。
 *
 * 其它能力（JS 弹窗、console 日志、视频全屏等）保留 Capacitor 默认实现。
 */
public class Remember2WebChromeClient extends BridgeWebChromeClient {

    private final MainActivity activity;
    private ValueCallback<Uri[]> pendingFileChooser;
    private PermissionRequest pendingAudioPermission;

    public Remember2WebChromeClient(MainActivity activity, Bridge bridge) {
        super(bridge);
        this.activity = activity;
    }

    @Override
    public void onPermissionRequest(final PermissionRequest request) {
        // 后台不允许申请任何 Web 权限（规格 §18.2：切后台停止录音）
        if (!MainActivity.isForeground()) {
            request.deny();
            return;
        }
        boolean wantsAudio = false;
        for (String resource : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                wantsAudio = true;
                break;
            }
        }
        if (!wantsAudio) {
            super.onPermissionRequest(request);
            return;
        }
        if (activity.hasRecordAudioPermission()) {
            // Manifest 已声明 RECORD_AUDIO 且运行时已授权：直接放行麦克风
            request.grant(request.getResources());
            return;
        }
        // 首次使用：申请 RECORD_AUDIO，结果回来后放行/拒绝
        pendingAudioPermission = request;
        activity.requestRecordAudioPermission();
    }

    public void onMicPermissionResult(boolean granted) {
        PermissionRequest request = pendingAudioPermission;
        pendingAudioPermission = null;
        if (request == null) {
            return;
        }
        if (granted) {
            request.grant(request.getResources());
        } else {
            request.deny();
        }
    }

    public void denyPendingAudio() {
        PermissionRequest request = pendingAudioPermission;
        pendingAudioPermission = null;
        if (request != null) {
            request.deny();
        }
    }

    @Override
    public boolean onShowFileChooser(
        WebView webView,
        ValueCallback<Uri[]> filePathCallback,
        FileChooserParams fileChooserParams
    ) {
        // 上一次选择器还没返回就再次打开：先按取消处理，避免旧 ValueCallback 悬挂
        finishFileChooser(null);
        pendingFileChooser = filePathCallback;
        try {
            activity.launchFileChooser(fileChooserParams);
        } catch (ActivityNotFoundException | SecurityException error) {
            finishFileChooser(null);
        }
        return true;
    }

    /** 用选择结果结束挂起的 ValueCallback；用户取消传 null（规格 §18.2） */
    public void finishFileChooser(Uri[] uris) {
        ValueCallback<Uri[]> callback = pendingFileChooser;
        pendingFileChooser = null;
        if (callback != null) {
            callback.onReceiveValue(uris);
        }
    }

    public void cancelPendingFileChooser() {
        finishFileChooser(null);
    }

    /** 解析 ActivityResult：多选走 ClipData，单选走 getData() */
    static Uri[] parseFileChooserResult(android.content.Intent data) {
        if (data == null) {
            return null;
        }
        if (data.getClipData() != null) {
            int count = data.getClipData().getItemCount();
            List<Uri> uris = new ArrayList<>();
            for (int index = 0; index < count; index += 1) {
                Uri uri = data.getClipData().getItemAt(index).getUri();
                if (uri != null) {
                    uris.add(uri);
                }
            }
            return uris.isEmpty() ? null : uris.toArray(new Uri[0]);
        }
        Uri uri = data.getData();
        return uri == null ? null : new Uri[] { uri };
    }
}
