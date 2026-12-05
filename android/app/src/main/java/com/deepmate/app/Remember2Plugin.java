package com.deepmate.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.database.Cursor;
import android.provider.MediaStore;
import android.provider.DocumentsContract;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import android.webkit.MimeTypeMap;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.GeneralSecurityException;
import java.util.Locale;
import javax.crypto.BadPaddingException;
import org.json.JSONObject;

/**
 * DeepMate 原生能力插件（规格 §18.2 / §10.4 / §10.5 / §17）。
 *
 * Web 端调用入口在 src/services/platform/index.ts，插件名固定为 Remember2Platform
 * （lead 的桥与 keyVault 都按这个名字取；改名需同步改 Web 层，见 android/README.md）。
 *
 * 约定：
 * - 取消/失败不抛到 Web：pick* / saveFile 取消时 resolve 空对象，前端返回 null；
 * - 权限缺失用 reject(code) 明确报错码，前端降级处理，不崩溃；
 * - 大文件统一 base64 回传，单次上限 32MB（更推荐使用导出包写 SAF，避免内存翻倍）；
 * - 身份验证失败 / 取消只 resolve {authenticated:false}，不 reject（设计决策 2026-12-05）。
 */
@CapacitorPlugin(
    name = "Remember2Platform",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }),
        @Permission(alias = "camera", strings = { Manifest.permission.CAMERA }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class Remember2Plugin extends Plugin {

    private static final String TAG = "DeepMatePlatform";
    private static final int MAX_INLINE_BYTES = 32 * 1024 * 1024;
    private static final String[] ALARM_STRING_KEYS = { "chatId", "roleId", "title", "body", "kind" };

    private File lastCameraFile;
    private String pendingSaveBase64;

    /** 系统锁屏身份验证（Android 设置页门禁，设计决策 2026-12-05） */
    private final DeviceAuthHelper deviceAuth = new DeviceAuthHelper();
    private PluginCall pendingAuthCall;

    /* ================= 应用信息 ================= */

    @PluginMethod
    public void getPlatformInfo(PluginCall call) {
        JSObject result = new JSObject();
        result.put("platform", "android");
        result.put("appId", getContext().getPackageName());
        result.put("sdkVersion", Build.VERSION.SDK_INT);
        result.put("keystoreAvailable", KeystoreHelper.isAvailable());
        // 设备是否已设锁屏：Web 设置页据此决定「先设置锁屏」还是「允许不加密兜底」
        result.put("deviceSecure", DeviceAuthHelper.isDeviceSecure(getContext()));
        result.put("exactAlarmAllowed", AlarmScheduler.canScheduleExactAlarms(getContext()));
        result.put("notificationsEnabled", NotificationHelper.notificationsEnabled(getContext()));
        result.put("webViewVersion", webViewVersion());
        call.resolve(result);
    }

    private String webViewVersion() {
        try {
            PackageManager manager = getContext().getPackageManager();
            if (manager == null) {
                return "";
            }
            android.content.pm.PackageInfo info =
                manager.getPackageInfo("com.google.android.webview", 0);
            return info == null ? "" : info.versionName;
        } catch (Exception error) {
            return "";
        }
    }

    /* ================= 通知 ================= */

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (!NotificationHelper.canPostNotifications(getContext())) {
            if (getPermissionState("notifications") == PermissionState.DENIED) {
                resolveGranted(call, false);
                return;
            }
            requestPermissionForAlias("notifications", call, "notificationPermissionCallback");
            return;
        }
        resolveGranted(call, NotificationHelper.notificationsEnabled(getContext()));
    }

    @PermissionCallback
    private void notificationPermissionCallback(PluginCall call) {
        resolveGranted(
            call,
            NotificationHelper.canPostNotifications(getContext())
                && NotificationHelper.notificationsEnabled(getContext())
        );
    }

    @PluginMethod
    public void showNotification(PluginCall call) {
        String title = call.getString("title", "DeepMate");
        String body = call.getString("body", "");
        String chatId = call.getString("chatId", "");
        String roleId = call.getString("roleId", "");
        if (body == null || body.trim().isEmpty()) {
            // 规格 §10.2/§10.5：正文必须是角色说的话，空内容宁可不发
            call.reject("通知正文为空", "EMPTY_BODY");
            return;
        }
        boolean shown = NotificationHelper.showProactive(getContext(), title, body, chatId, roleId);
        JSObject result = new JSObject();
        result.put("shown", shown);
        call.resolve(result);
    }

    @PluginMethod
    public void clearNotifications(PluginCall call) {
        NotificationHelper.clear(getContext());
        call.resolve();
    }

    /* ================= 精确闹钟 ================= */

    @PluginMethod
    public void setExactAlarm(PluginCall call) {
        Long at = call.getLong("at");
        if (at == null || at <= 0) {
            call.reject("缺少有效的 at（epoch 毫秒）", "INVALID_ARGUMENT");
            return;
        }
        JSONObject spec = new JSONObject();
        try {
            spec.put("at", at.longValue());
            Long notBefore = call.getLong("notBefore");
            if (notBefore != null && notBefore > 0) {
                spec.put("notBefore", notBefore.longValue());
            }
            for (String key : ALARM_STRING_KEYS) {
                String value = call.getString(key);
                if (value != null && !value.isEmpty()) {
                    spec.put(key, value);
                }
            }
            Long dedupeUntil = call.getLong("dedupeUntil");
            if (dedupeUntil != null && dedupeUntil > 0) {
                spec.put("dedupeUntil", dedupeUntil.longValue());
            }
        } catch (Exception error) {
            call.reject("闹钟参数序列化失败：" + error.getMessage(), "INVALID_ARGUMENT", error);
            return;
        }

        boolean exact = AlarmScheduler.canScheduleExactAlarms(getContext());
        boolean scheduled = AlarmScheduler.schedule(getContext(), at.longValue(), spec.toString(), true);
        JSObject result = new JSObject();
        result.put("scheduled", scheduled);
        result.put("exact", exact);
        // Android 12+ 没有精确闹钟权限时提示 UI 去系统设置里打开（规格 §10.4）
        result.put("needsPermission", Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !exact);
        call.resolve(result);
    }

    @PluginMethod
    public void cancelExactAlarm(PluginCall call) {
        AlarmScheduler.cancel(getContext());
        call.resolve();
    }

    @PluginMethod
    public void requestExactAlarmPermission(PluginCall call) {
        AlarmScheduler.openExactAlarmSettings(getContext());
        JSObject result = new JSObject();
        result.put("opened", true);
        call.resolve(result);
    }

    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        AlarmScheduler.openBatteryOptimizationSettings(getContext());
        call.resolve();
    }

    /* ================= 存储位置 ================= */

    @PluginMethod
    public void storageLocation(PluginCall call) {
        File dir = storageDir(getContext());
        JSObject result = new JSObject();
        result.put("path", dir.getAbsolutePath());
        // 外部私有目录（/storage/emulated/0/Android/data/<包名>/files/DeepMate）：
        // 不需要额外权限，系统文件管理器里可见，用户可以直接复制/查看导出文件。
        result.put("exists", dir.exists());
        result.put("external", isExternalStorage(dir));
        call.resolve(result);
    }

    @PluginMethod
    public void openStorageFolder(PluginCall call) {
        execute(() -> {
            String packageName = getContext().getPackageName();
            String kind = call.getString("kind", "");
            String relative = "";
            if ("export".equals(kind) || "exports".equals(kind)) {
                relative = "/exports";
            } else if ("roles".equals(kind) || "cards".equals(kind) || "state".equals(kind)) {
                relative = "/roles";
            } else if ("chats".equals(kind) || "summaries".equals(kind)) {
                relative = "/chats";
            }
            String documentId = "primary:Android/data/" + packageName + "/files/DeepMate" + relative;
            boolean opened = false;
            String mode = "none";
            Uri uri = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", documentId);
            try {
                // 必须用系统 DocumentsProvider 的 authority，文件 App 才会认；
                // 不能用自己的 FileProvider URI（startActivity 成功但文件 App 不处理）。
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.addCategory(Intent.CATEGORY_DEFAULT);
                intent.setDataAndType(uri, DocumentsContract.Document.MIME_TYPE_DIR);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getContext().startActivity(intent);
                opened = true;
                mode = "documents-view";
            } catch (RuntimeException error) {
                Log.w(TAG, "文件 App 无法打开目录 URI：" + uri, error);
            }
            if (!opened) {
                // 兜底：文件夹选择器（会显示「使用此文件夹」；部分 ROM 的 Android/data 需要用户在系统界面确认授权）
                try {
                    Intent tree = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    tree.addCategory(Intent.CATEGORY_DEFAULT);
                    tree.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                            | Intent.FLAG_GRANT_READ_URI_PERMISSION
                            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        tree.putExtra(DocumentsContract.EXTRA_INITIAL_URI, uri);
                    }
                    getContext().startActivity(tree);
                    opened = true;
                    mode = "document-tree";
                } catch (RuntimeException error) {
                    Log.w(TAG, "文件夹选择器也不可用", error);
                }
            }
            JSObject result = new JSObject();
            result.put("opened", opened);
            result.put("mode", mode);
            result.put("uri", uri.toString());
            result.put("documentId", documentId);
            call.resolve(result);
        });
    }

    private boolean tryViewDirectory(Uri uri, String mimeType) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, mimeType);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getContext().startActivity(intent);
            return true;
        } catch (RuntimeException notSupported) {
            Log.w(TAG, "文件管理器不支持目录类型：" + mimeType, notSupported);
            return false;
        }
    }

    private static boolean isExternalStorage(File dir) {
        return dir.getAbsolutePath().startsWith("/storage/");
    }


    /* ================= 文件系统桥（外部私有目录 /storage/emulated/0/Android/data/<pkg>/files/DeepMate） ================= */

    /** 列出目录；path 相对存储根。 */
    @PluginMethod
    public void vfsList(PluginCall call) {
        execute(() -> {
            try {
                File dir = resolveVfs(call.getString("path", ""));
                JSObject result = new JSObject();
                JSArray entries = new JSArray();
                File[] children = dir.listFiles();
                if (children != null) {
                    for (File child : children) {
                        JSObject item = new JSObject();
                        item.put("name", child.getName());
                        item.put("kind", child.isDirectory() ? "directory" : "file");
                        entries.put(item);
                    }
                }
                result.put("entries", entries);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("vfsList 失败：" + error.getMessage(), "VFS_ERROR", error);
            }
        });
    }

    /** 读取文件：binary=true 返回 base64，否则返回 UTF-8 文本。 */
    @PluginMethod
    public void vfsRead(PluginCall call) {
        execute(() -> {
            try {
                String path = call.getString("path", "");
                File file = resolveVfs(path);
                JSObject result = new JSObject();
                if (!file.isFile()) {
                    result.put("exists", false);
                    call.resolve(result);
                    return;
                }
                byte[] bytes = Files.readAllBytes(file.toPath());
                result.put("exists", true);
                result.put("size", bytes.length);
                if (call.getBoolean("binary", false)) {
                    result.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                } else {
                    result.put("text", new String(bytes, StandardCharsets.UTF_8));
                }
                call.resolve(result);
            } catch (Exception error) {
                call.reject("vfsRead 失败：" + error.getMessage(), "VFS_ERROR", error);
            }
        });
    }

    /** 写文件：text 或 base64 二选一；append=true 追加。自动创建父目录。 */
    @PluginMethod
    public void vfsWrite(PluginCall call) {
        execute(() -> {
            try {
                String path = call.getString("path", "");
                File file = resolveVfs(path);
                File parent = file.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    throw new IOException("无法创建目录：" + parent.getAbsolutePath());
                }
                String text = call.getString("text", null);
                String base64 = call.getString("base64", null);
                byte[] bytes;
                if (base64 != null) {
                    bytes = Base64.decode(base64, Base64.NO_WRAP);
                } else if (text != null) {
                    bytes = text.getBytes(StandardCharsets.UTF_8);
                } else {
                    bytes = new byte[0];
                }
                boolean append = call.getBoolean("append", false);
                try (OutputStream output = new FileOutputStream(file, append)) {
                    output.write(bytes);
                }
                JSObject result = new JSObject();
                result.put("ok", true);
                result.put("size", file.length());
                call.resolve(result);
            } catch (Exception error) {
                call.reject("vfsWrite 失败：" + error.getMessage(), "VFS_ERROR", error);
            }
        });
    }

    /** 删除文件或目录（递归）。 */
    @PluginMethod
    public void vfsDelete(PluginCall call) {
        execute(() -> {
            try {
                File target = resolveVfs(call.getString("path", ""));
                deleteRecursively(target);
                JSObject result = new JSObject();
                result.put("ok", true);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("vfsDelete 失败：" + error.getMessage(), "VFS_ERROR", error);
            }
        });
    }

    /** 查询路径是否存在 / 大小 / 类型。 */
    @PluginMethod
    public void vfsStat(PluginCall call) {
        execute(() -> {
            try {
                File target = resolveVfs(call.getString("path", ""));
                JSObject result = new JSObject();
                result.put("exists", target.exists());
                result.put("kind", target.isDirectory() ? "directory" : target.isFile() ? "file" : "none");
                result.put("size", target.isFile() ? target.length() : 0);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("vfsStat 失败：" + error.getMessage(), "VFS_ERROR", error);
            }
        });
    }

    /** 一次性迁移：旧内部目录 files/DeepMate → 外部私有目录。仅当新目录为空时搬，校验字节数后删旧目录。 */
    @PluginMethod
    public void migrateLegacyStorage(PluginCall call) {
        execute(() -> {
            JSObject result = new JSObject();
            File oldDir = new File(getContext().getFilesDir(), "DeepMate");
            File newDir = storageDir(getContext());
            result.put("oldPath", oldDir.getAbsolutePath());
            result.put("newPath", newDir.getAbsolutePath());
            if (!oldDir.isDirectory() || oldDir.getAbsolutePath().equals(newDir.getAbsolutePath())) {
                result.put("migrated", false);
                result.put("reason", "old-missing");
                call.resolve(result);
                return;
            }
            File[] existing = newDir.listFiles();
            if (existing != null && existing.length > 0) {
                result.put("migrated", false);
                result.put("reason", "new-not-empty");
                call.resolve(result);
                return;
            }
            try {
                long[] stats = new long[2];
                copyDirectoryContents(oldDir, newDir, stats);
                long newBytes = countBytes(newDir);
                if (newBytes < stats[1]) {
                    throw new IOException("迁移校验失败：旧 " + stats[1] + " 字节，新 " + newBytes + " 字节");
                }
                deleteRecursively(oldDir);
                Log.i(TAG, "存储迁移完成：" + oldDir + " -> " + newDir + "，文件 " + stats[0] + "，字节 " + newBytes);
                result.put("migrated", true);
                result.put("files", stats[0]);
                result.put("bytes", newBytes);
                call.resolve(result);
            } catch (Exception error) {
                Log.e(TAG, "存储迁移失败，保留旧目录", error);
                result.put("migrated", false);
                result.put("reason", error.getMessage());
                call.resolve(result);
            }
        });
    }

    private File resolveVfs(String path) throws IOException {
        String clean = path == null ? "" : path.replace('\\', '/').trim();
        while (clean.startsWith("/")) {
            clean = clean.substring(1);
        }
        File root = storageDir(getContext());
        File target = root;
        for (String part : clean.split("/")) {
            if (part.isEmpty() || part.equals(".")) {
                continue;
            }
            if (part.equals("..")) {
                throw new IOException("非法路径：" + path);
            }
            target = new File(target, part);
        }
        String rootPath = root.getCanonicalPath();
        String targetPath = target.getCanonicalPath();
        if (!targetPath.equals(rootPath) && !targetPath.startsWith(rootPath + File.separator)) {
            throw new IOException("路径越界：" + path);
        }
        return target;
    }

    private static void deleteRecursively(File target) {
        if (target == null || !target.exists()) {
            return;
        }
        File[] children = target.listFiles();
        if (children != null) {
            for (File child : children) {
                deleteRecursively(child);
            }
        }
        if (!target.delete()) {
            Log.w(TAG, "删除失败：" + target.getAbsolutePath());
        }
    }

    private static void copyDirectoryContents(File source, File target, long[] stats) throws IOException {
        File[] children = source.listFiles();
        if (children == null) {
            return;
        }
        for (File child : children) {
            File destination = new File(target, child.getName());
            if (child.isDirectory()) {
                if (!destination.exists() && !destination.mkdirs()) {
                    throw new IOException("无法创建目录：" + destination);
                }
                copyDirectoryContents(child, destination, stats);
            } else {
                try (InputStream input = new FileInputStream(child); OutputStream output = new FileOutputStream(destination)) {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = input.read(buffer)) != -1) {
                        output.write(buffer, 0, read);
                    }
                }
                stats[0] += 1;
                stats[1] += child.length();
            }
        }
    }

    private static long countBytes(File dir) {
        long total = 0;
        File[] children = dir.listFiles();
        if (children != null) {
            for (File child : children) {
                total += child.isDirectory() ? countBytes(child) : child.length();
            }
        }
        return total;
    }

    private static File storageDir(Context context) {
        // 外部私有目录：/storage/emulated/0/Android/data/<pkg>/files/DeepMate
        // 不需要申请存储权限，系统文件管理器可直接查看（Web OPFS 另在 WebView 私有目录）。
        File base = context.getExternalFilesDir(null);
        if (base == null) {
            // 极少数没有外部存储的设备退回内部私有目录，保证功能可用
            base = context.getFilesDir();
        }
        File dir = new File(base, "DeepMate");
        if (!dir.exists() && !dir.mkdirs()) {
            Log.w(TAG, "创建应用存储目录失败：" + dir.getAbsolutePath());
        }
        return dir;
    }

    /* ================= 录音权限 ================= */

    @PluginMethod
    public void requestMicPermission(PluginCall call) {
        if (getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            resolveGranted(call, true);
            return;
        }
        if (getPermissionState("microphone") == PermissionState.DENIED) {
            resolveGranted(call, false);
            return;
        }
        requestPermissionForAlias("microphone", call, "micPermissionCallback");
    }

    @PermissionCallback
    private void micPermissionCallback(PluginCall call) {
        resolveGranted(
            call,
            getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        );
    }

    /* ================= 相机 ================= */

    @PluginMethod
    public void pickCamera(PluginCall call) {
        if (getContext().checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            if (getPermissionState("camera") == PermissionState.DENIED) {
                call.reject("相机权限被拒绝，请在系统设置中开启", "CAMERA_DENIED");
                return;
            }
            requestPermissionForAlias("camera", call, "cameraPermissionCallback");
            return;
        }
        launchCamera(call);
    }

    @PermissionCallback
    private void cameraPermissionCallback(PluginCall call) {
        if (getContext().checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            launchCamera(call);
        } else {
            call.reject("相机权限被拒绝，请在系统设置中开启", "CAMERA_DENIED");
        }
    }

    private void launchCamera(PluginCall call) {
        try {
            File dir = new File(getContext().getCacheDir(), "camera");
            if (!dir.exists() && !dir.mkdirs()) {
                throw new IOException("无法创建相机缓存目录");
            }
            File file = File.createTempFile("deepmate-", ".jpg", dir);
            lastCameraFile = file;
            Uri outputUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                file
            );
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            // Android 11+ 必须用 FileProvider 的 content:// URI（规格 §18.2）
            intent.putExtra(MediaStore.EXTRA_OUTPUT, outputUri);
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(call, intent, "cameraResult");
        } catch (Exception error) {
            deleteQuietly(lastCameraFile);
            lastCameraFile = null;
            call.reject("无法拉起相机：" + error.getMessage(), "CAMERA_UNAVAILABLE", error);
        }
    }

    @ActivityCallback
    private void cameraResult(PluginCall call, ActivityResult result) {
        File file = lastCameraFile;
        lastCameraFile = null;
        if (call == null) {
            deleteQuietly(file);
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK) {
            deleteQuietly(file);
            resolveCancelled(call);
            return;
        }
        Uri dataUri = result.getData() == null ? null : result.getData().getData();
        boolean hasFile = file != null && file.exists() && file.length() > 0;
        if (!hasFile && dataUri == null) {
            deleteQuietly(file);
            resolveCancelled(call);
            return;
        }
        final File captured = file;
        final Uri fallbackUri = dataUri;
        execute(() -> {
            try {
                byte[] bytes;
                String name;
                String mimeType;
                if (hasFile) {
                    bytes = readFileBytes(captured);
                    name = "photo-" + System.currentTimeMillis() + ".jpg";
                    mimeType = "image/jpeg";
                } else {
                    bytes = readUriBytes(fallbackUri);
                    name = displayName(fallbackUri);
                    mimeType = mimeTypeOf(fallbackUri, name);
                }
                deleteQuietly(captured);
                ViewableImage viewable = makeViewable(bytes, name, mimeType);
                resolveBytes(call, viewable.bytes, viewable.name, viewable.mimeType);
            } catch (FileTooLargeException tooLarge) {
                deleteQuietly(captured);
                call.reject("照片超过 32MB 上限", "FILE_TOO_LARGE");
            } catch (Exception error) {
                deleteQuietly(captured);
                call.reject("读取相机照片失败：" + error.getMessage(), "READ_FAILED", error);
            }
        });
    }

    /* ================= 相册 ================= */

    @PluginMethod
    public void pickGallery(PluginCall call) {
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            // Android 13+：系统照片选择器，不需要读存储权限
            intent = new Intent(MediaStore.ACTION_PICK_IMAGES);
        } else {
            intent = new Intent(Intent.ACTION_PICK, MediaStore.Images.Media.EXTERNAL_CONTENT_URI);
            intent.setType("image/*");
        }
        try {
            startActivityForResult(call, intent, "galleryResult");
        } catch (ActivityNotFoundException error) {
            call.reject("系统没有可用的相册应用", "GALLERY_UNAVAILABLE", error);
        }
    }

    @ActivityCallback
    private void galleryResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            resolveCancelled(call);
            return;
        }
        returnContentUri(call, uri);
    }

    /* ================= 文件 ================= */

    @PluginMethod
    public void pickDocument(PluginCall call) {
        // 规格 §18.2：ACTION_OPEN_DOCUMENT 而非 GET_CONTENT（前者支持持久 URI 权限）
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        try {
            startActivityForResult(call, intent, "documentResult");
        } catch (ActivityNotFoundException error) {
            call.reject("系统没有可用的文件选择器", "DOCUMENT_UNAVAILABLE", error);
        }
    }

    @ActivityCallback
    private void documentResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            resolveCancelled(call);
            return;
        }
        // 持久 URI 权限：跨会话再次读取同一文件时不至于失效
        try {
            getContext()
                .getContentResolver()
                .takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException error) {
            Log.w(TAG, "takePersistableUriPermission 失败（部分 provider 不支持）", error);
        }
        returnContentUri(call, uri);
    }

    /* ================= 保存导出包 ================= */

    @PluginMethod
    public void saveFile(PluginCall call) {
        final String fileName = call.getString("fileName", "export.zip");
        final String base64 = call.getString("base64", "");
        if (base64 == null || base64.isEmpty()) {
            call.reject("缺少文件内容", "INVALID_ARGUMENT");
            return;
        }
        execute(() -> {
            try {
                // 导出包统一放到外部私有目录的 exports/ 下，文件管理器可直接看到。
                File exports = new File(storageDir(getContext()), "exports");
                if (!exports.exists() && !exports.mkdirs()) {
                    throw new IOException("无法创建导出目录：" + exports.getAbsolutePath());
                }
                String safeName = (fileName == null || fileName.isEmpty() ? "export.zip" : fileName)
                        .replaceAll("[\\\\/:*?\"<>|]", "_");
                File file = new File(exports, safeName);
                byte[] bytes = Base64.decode(base64, Base64.NO_WRAP);
                try (OutputStream output = new FileOutputStream(file)) {
                    output.write(bytes);
                }
                Log.i(TAG, "导出文件已保存：" + file.getAbsolutePath());
                JSObject result = new JSObject();
                result.put("path", file.getAbsolutePath());
                result.put("size", file.length());
                call.resolve(result);
            } catch (Exception error) {
                Log.e(TAG, "保存导出文件失败", error);
                call.reject("保存导出文件失败：" + error.getMessage(), "SAVE_FAILED", error);
            }
        });
    }

    @ActivityCallback
    private void saveFileResult(PluginCall call, ActivityResult result) {
        String base64 = pendingSaveBase64;
        pendingSaveBase64 = null;
        if (call == null) {
            return;
        }
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null || base64 == null) {
            resolveCancelled(call);
            return;
        }
        execute(() -> {
            try {
                byte[] bytes = Base64.decode(base64, Base64.NO_WRAP);
                try (OutputStream output = getContext().getContentResolver().openOutputStream(uri, "w")) {
                    if (output == null) {
                        throw new IOException("无法打开目标文件写入流");
                    }
                    output.write(bytes);
                    output.flush();
                }
                JSObject resultData = new JSObject();
                // SAF 的 content:// URI 没有可直接展示的文件系统路径；返回 URI 与文件名
                resultData.put("path", uri.toString());
                resultData.put("name", displayName(uri));
                call.resolve(resultData);
            } catch (Exception error) {
                call.reject("写入导出文件失败：" + error.getMessage(), "WRITE_FAILED", error);
            }
        });
    }

    /* ================= Android Keystore（规格 §17） ================= */

    @PluginMethod
    public void encryptKey(PluginCall call) {
        String plaintext = call.getString("plaintext");
        if (plaintext == null || plaintext.isEmpty()) {
            call.reject("缺少 plaintext", "INVALID_ARGUMENT");
            return;
        }
        if (!KeystoreHelper.isAvailable()) {
            call.reject("Android Keystore 不可用", "KEYSTORE_UNAVAILABLE");
            return;
        }
        try {
            String cipher = KeystoreHelper.encrypt(plaintext);
            JSObject result = new JSObject();
            result.put("cipher", cipher);
            call.resolve(result);
        } catch (Exception error) {
            // 不崩溃：KEY_INVALIDATED 时前端提示重新填写 API Key
            call.reject("加密 API Key 失败：" + error.getMessage(), keystoreErrorCode(error), error);
        }
    }

    @PluginMethod
    public void decryptKey(PluginCall call) {
        String cipher = call.getString("cipher");
        if (cipher == null || cipher.isEmpty()) {
            call.reject("缺少 cipher", "INVALID_ARGUMENT");
            return;
        }
        if (!KeystoreHelper.isAvailable()) {
            call.reject("Android Keystore 不可用", "KEYSTORE_UNAVAILABLE");
            return;
        }
        try {
            String plaintext = KeystoreHelper.decrypt(cipher);
            JSObject result = new JSObject();
            result.put("plaintext", plaintext);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("解密 API Key 失败：" + error.getMessage(), keystoreErrorCode(error), error);
        }
    }

    private String keystoreErrorCode(Exception error) {
        if (error instanceof BadPaddingException) {
            return "KEY_INVALIDATED";
        }
        if (error instanceof android.security.keystore.KeyPermanentlyInvalidatedException) {
            return "KEY_INVALIDATED";
        }
        if (error instanceof GeneralSecurityException) {
            String message = error.getMessage();
            if (message != null && message.contains("重新填写")) {
                return "KEY_INVALIDATED";
            }
            return "KEY_INVALIDATED";
        }
        return "KEYSTORE_UNAVAILABLE";
    }

    /* ================= 系统锁屏身份验证（设计决策 2026-12-05） =================
     *
     * App 内不再设置 PIN；只在进入「API 设置页」前用系统身份验证拦一下：
     * - hasDeviceCredential：KeyguardManager.isDeviceSecure()，判断设备是否设了锁屏；
     * - authenticateDeviceCredential：API 30+ 走 androidx.biometric.BiometricPrompt
     *   （BIOMETRIC_WEAK | DEVICE_CREDENTIAL，允许指纹 / 锁屏密码 / 图案），
     *   API 26–29 走 KeyguardManager.createConfirmDeviceCredentialIntent 兜底；
     *   取消 / 失败 / 不支持一律 resolve {authenticated:false}，不抛异常；
     * - openSecuritySettings：设备未设锁屏时引导用户去系统设置；
     * - save/load/clearApiKeyUnencrypted：用户拒绝设置锁屏时的明文兜底（有风险提示）。
     *
     * Keystore 密钥本身不绑定用户认证（见 KeystoreHelper.setUserAuthenticationRequired(false)），
     * 所以聊天过程中解密 API Key 不会反复弹验证。
     */

    @PluginMethod
    public void hasDeviceCredential(PluginCall call) {
        JSObject result = new JSObject();
        result.put("secure", DeviceAuthHelper.isDeviceSecure(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void authenticateDeviceCredential(PluginCall call) {
        if (!DeviceAuthHelper.isDeviceSecure(getContext())) {
            resolveAuthentication(call, false, "NO_DEVICE_CREDENTIAL");
            return;
        }
        Activity activity = getActivity();
        if (!(activity instanceof FragmentActivity)) {
            resolveAuthentication(call, false, "NO_ACTIVITY");
            return;
        }
        if (pendingAuthCall != null) {
            // 已有验证在进行：新请求直接返回失败，不打断用户当前这次验证
            resolveAuthentication(call, false, "AUTH_IN_PROGRESS");
            return;
        }
        pendingAuthCall = call;
        // 验证期间可能切后台：keepAlive 保证回调不会被当成过期调用丢弃
        call.setKeepAlive(true);
        final FragmentActivity host = (FragmentActivity) activity;
        final String title = getContext().getString(R.string.device_auth_title);
        final String subtitle = getContext().getString(R.string.device_auth_subtitle);
        host.runOnUiThread(
            () -> {
                boolean shown = deviceAuth.showBiometricPrompt(
                    host,
                    title,
                    subtitle,
                    (authenticated, reason) -> resolvePendingAuth(authenticated, reason)
                );
                if (!shown) {
                    // 低版本 / 生物识别不可用：退回系统锁屏确认页
                    startKeyguardConfirmation(title, subtitle);
                }
            }
        );
    }

    /** 拉起 KeyguardManager 系统锁屏确认页（API 26–29 的主力路径，API 30+ 的兜底） */
    private void startKeyguardConfirmation(String title, String subtitle) {
        PluginCall call = pendingAuthCall;
        if (call == null) {
            return;
        }
        Intent intent = DeviceAuthHelper.createKeyguardIntent(getContext(), title, subtitle);
        if (intent == null) {
            resolvePendingAuth(false, "NO_DEVICE_CREDENTIAL");
            return;
        }
        try {
            startActivityForResult(call, intent, "deviceCredentialResult");
        } catch (RuntimeException error) {
            Log.w(TAG, "拉起系统锁屏确认页失败", error);
            resolvePendingAuth(false, "AUTH_UNAVAILABLE");
        }
    }

    @ActivityCallback
    private void deviceCredentialResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            pendingAuthCall = null;
            return;
        }
        boolean authenticated = result != null && result.getResultCode() == Activity.RESULT_OK;
        resolvePendingAuth(authenticated, authenticated ? "" : "USER_CANCELED");
    }

    @PluginMethod
    public void openSecuritySettings(PluginCall call) {
        boolean opened = DeviceAuthHelper.openSecuritySettings(getContext());
        JSObject result = new JSObject();
        result.put("opened", opened);
        call.resolve(result);
    }

    @PluginMethod
    public void saveApiKeyUnencrypted(PluginCall call) {
        String apiKey = call.getString("apiKey");
        if (apiKey == null || apiKey.trim().isEmpty()) {
            call.reject("缺少 apiKey", "INVALID_ARGUMENT");
            return;
        }
        boolean saved = UnencryptedApiKeyStore.save(getContext(), apiKey);
        JSObject result = new JSObject();
        result.put("saved", saved);
        // 明确告诉 Web：这是明文兜底，不是 Keystore 加密存储
        result.put("encrypted", false);
        call.resolve(result);
    }

    @PluginMethod
    public void loadApiKeyUnencrypted(PluginCall call) {
        String apiKey = UnencryptedApiKeyStore.load(getContext());
        JSObject result = new JSObject();
        result.put("apiKey", apiKey == null ? "" : apiKey);
        result.put("present", apiKey != null && !apiKey.isEmpty());
        result.put("encrypted", false);
        call.resolve(result);
    }

    /** 用户设置好锁屏、切回 Keystore 加密后清掉明文副本（可选清理入口） */
    @PluginMethod
    public void clearApiKeyUnencrypted(PluginCall call) {
        boolean cleared = UnencryptedApiKeyStore.clear(getContext());
        JSObject result = new JSObject();
        result.put("cleared", cleared);
        call.resolve(result);
    }

    private void resolvePendingAuth(boolean authenticated, String reason) {
        PluginCall call = pendingAuthCall;
        pendingAuthCall = null;
        if (call == null) {
            return;
        }
        deviceAuth.cancel();
        call.setKeepAlive(false);
        resolveAuthentication(call, authenticated, reason);
    }

    private void resolveAuthentication(PluginCall call, boolean authenticated, String reason) {
        JSObject result = new JSObject();
        result.put("authenticated", authenticated);
        if (reason != null && !reason.isEmpty()) {
            result.put("reason", reason);
        }
        call.resolve(result);
    }

    @Override
    protected void handleOnDestroy() {
        deviceAuth.cancel();
        resolvePendingAuth(false, "ACTIVITY_DESTROYED");
        super.handleOnDestroy();
    }

    /* ================= 系统栏明暗（Web 主题切换） =================
     *
     * Web 在应用内切换深浅色主题时调用：{ dark: boolean }
     * - dark=true：浅色图标（适配深色背景）；dark=false：深色图标；
     * - 状态栏/导航栏背景透明由主题 + EdgeToEdge 保证，这里只改图标明暗并幂等兜底；
     * - Activity 不可用 / 系统异常一律 resolve {ok:false}，不抛异常。
     */

    @PluginMethod
    public void setSystemBarsTheme(PluginCall call) {
        Boolean darkValue = call.getBoolean("dark", Boolean.FALSE);
        final boolean dark = Boolean.TRUE.equals(darkValue);
        final Activity activity = getActivity();
        if (activity == null) {
            resolveSystemBars(call, false);
            return;
        }
        call.setKeepAlive(true);
        activity.runOnUiThread(
            () -> {
                boolean ok = SystemBarsHelper.apply(activity, dark);
                call.setKeepAlive(false);
                resolveSystemBars(call, ok);
            }
        );
    }

    private void resolveSystemBars(PluginCall call, boolean ok) {
        JSObject result = new JSObject();
        result.put("ok", ok);
        call.resolve(result);
    }

    /* ================= 通知点击进会话（启动兜底） ================= */

    @PluginMethod
    public void consumePendingChatId(PluginCall call) {
        Activity activity = getActivity();
        String chatId = "";
        if (activity instanceof MainActivity) {
            String pending = ((MainActivity) activity).consumePendingChatId();
            chatId = pending == null ? "" : pending;
        }
        JSObject result = new JSObject();
        result.put("chatId", chatId);
        call.resolve(result);
    }

    /* ================= 工具方法 ================= */

    private void resolveGranted(PluginCall call, boolean granted) {
        JSObject result = new JSObject();
        result.put("granted", granted);
        call.resolve(result);
    }

    private void resolveCancelled(PluginCall call) {
        call.resolve(new JSObject());
    }

    /** content:// URI → bytes → base64（规格 §18.3：交给前端前必须变成可读数据） */
    private void returnContentUri(PluginCall call, Uri uri) {
        execute(() -> {
            try {
                String name = displayName(uri);
                String mimeType = mimeTypeOf(uri, name);
                byte[] bytes = readUriBytes(uri);
                ViewableImage viewable = makeViewable(bytes, name, mimeType);
                resolveBytes(call, viewable.bytes, viewable.name, viewable.mimeType);
            } catch (FileTooLargeException tooLarge) {
                call.reject("文件超过 32MB 上限，无法经桥传回", "FILE_TOO_LARGE");
            } catch (Exception error) {
                call.reject("读取文件失败：" + error.getMessage(), "READ_FAILED", error);
            }
        });
    }

    /**
     * WebView 不能解码 HEIC/HEIF（以及少见地 BMP/TIFF），直接放进 <img> 会显示成「已损坏」。
     * 选图/选文件时先用系统解码器转成 JPEG（最长边 2048），保证本地缩略图与大图都能打开；
     * 解码失败或系统过旧（< API 28 不支持 HEIC）时保留原文件，不阻断上传。
     */
    private ViewableImage makeViewable(byte[] bytes, String name, String mimeType) {
        String lowerName = name == null ? "" : name.toLowerCase(Locale.ROOT);
        String lowerMime = mimeType == null ? "" : mimeType.toLowerCase(Locale.ROOT);
        boolean needsConvert =
                lowerMime.equals("image/heic")
                        || lowerMime.equals("image/heif")
                        || lowerMime.equals("image/tiff")
                        || lowerMime.equals("image/bmp")
                        || lowerName.endsWith(".heic")
                        || lowerName.endsWith(".heif")
                        || lowerName.endsWith(".tif")
                        || lowerName.endsWith(".tiff")
                        || lowerName.endsWith(".bmp");
        if (!needsConvert || Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            return new ViewableImage(bytes, name, mimeType);
        }
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            int sample = 1;
            int longest = Math.max(bounds.outWidth, bounds.outHeight);
            while (longest / sample > 2048) {
                sample *= 2;
            }
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = sample;
            Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
            if (bitmap == null) {
                return new ViewableImage(bytes, name, mimeType);
            }
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.JPEG, 90, output);
            bitmap.recycle();
            String jpegName =
                    name == null || !name.contains(".")
                            ? "photo.jpg"
                            : name.substring(0, name.lastIndexOf('.')) + ".jpg";
            return new ViewableImage(output.toByteArray(), jpegName, "image/jpeg");
        } catch (Exception | OutOfMemoryError error) {
            Log.w(TAG, "转码缩略图失败，保留原文件", error);
            return new ViewableImage(bytes, name, mimeType);
        }
    }

    private static final class ViewableImage {
        final byte[] bytes;
        final String name;
        final String mimeType;

        ViewableImage(byte[] bytes, String name, String mimeType) {
            this.bytes = bytes;
            this.name = name;
            this.mimeType = mimeType;
        }
    }

    private void resolveBytes(PluginCall call, byte[] bytes, String name, String mimeType) {
        JSObject result = new JSObject();
        result.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
        result.put("name", name == null || name.isEmpty() ? "file" : name);
        result.put("mimeType", mimeType == null || mimeType.isEmpty() ? "application/octet-stream" : mimeType);
        result.put("size", bytes.length);
        call.resolve(result);
    }

    private byte[] readFileBytes(File file) throws IOException {
        try (InputStream input = new FileInputStream(file)) {
            return readAll(input);
        }
    }

    private byte[] readUriBytes(Uri uri) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        try (InputStream input = resolver.openInputStream(uri)) {
            if (input == null) {
                throw new IOException("无法打开 content URI 输入流");
            }
            return readAll(input);
        }
    }

    private byte[] readAll(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[64 * 1024];
        int total = 0;
        int read;
        while ((read = input.read(buffer)) != -1) {
            total += read;
            if (total > MAX_INLINE_BYTES) {
                throw new FileTooLargeException();
            }
            output.write(buffer, 0, read);
        }
        return output.toByteArray();
    }

    private String displayName(Uri uri) {
        if (uri == null) {
            return "file";
        }
        ContentResolver resolver = getContext().getContentResolver();
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) {
                    String name = cursor.getString(index);
                    if (name != null && !name.isEmpty()) {
                        return name;
                    }
                }
            }
        } catch (RuntimeException error) {
            Log.w(TAG, "查询文件名失败", error);
        }
        String segment = uri.getLastPathSegment();
        return segment == null || segment.isEmpty() ? "file" : segment;
    }

    private String mimeTypeOf(Uri uri, String name) {
        String type = null;
        if (uri != null) {
            try {
                type = getContext().getContentResolver().getType(uri);
            } catch (RuntimeException error) {
                Log.w(TAG, "查询 MIME 失败", error);
            }
        }
        if (type != null && !type.isEmpty()) {
            return type;
        }
        if (name != null) {
            int dot = name.lastIndexOf('.');
            if (dot >= 0 && dot < name.length() - 1) {
                String extension = name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT);
                String guessed = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
                if (guessed != null && !guessed.isEmpty()) {
                    return guessed;
                }
            }
        }
        return "application/octet-stream";
    }

    private void deleteQuietly(File file) {
        if (file == null) {
            return;
        }
        try {
            if (file.exists() && !file.delete()) {
                Log.w(TAG, "临时文件删除失败：" + file.getAbsolutePath());
            }
        } catch (RuntimeException error) {
            Log.w(TAG, "临时文件删除异常", error);
        }
    }

    /** 单次经桥传输的文件上限；超出时前端应改用分卷 / 导出路径 */
    private static final class FileTooLargeException extends IOException {
        private static final long serialVersionUID = 1L;

        FileTooLargeException() {
            super("文件超过 32MB 上限");
        }
    }
}
