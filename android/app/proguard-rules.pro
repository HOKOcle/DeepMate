# 本工程 App 侧 ProGuard/R8 规则（规格 §18 / §17）。
#
# Capacitor 自带的 consumer 规则（capacitor-android/proguard-rules.pro）已保留：
#   - @CapacitorPlugin 插件类、@PluginMethod / @ActivityCallback / @PermissionCallback 方法；
#   - 所有 Plugin 子类及其成员。
# 这里再补上本工程的原生类：MainActivity 由 Manifest 引用，插件 / 广播 / 通知辅助类由它引用，
# 但反射入口按包整体保留最稳。
-keep class com.deepmate.app.** { *; }
-keepclassmembers class * extends com.getcapacitor.BridgeWebChromeClient { *; }

# WebView 若开启 JS 注入（本工程未注入），保留必要入口；留作说明。
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# 保留行号信息，便于排查 release 崩溃；发布包可用 -renamesourcefileattribute 隐藏源码文件名。
-keepattributes SourceFile,LineNumberTable
#-renamesourcefileattribute SourceFile
