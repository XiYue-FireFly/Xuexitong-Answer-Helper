# Android v1.4.5 — 章节入口与桥接生命周期修复

Android 章节学习入口已接入工具栏的更多工具，支持打开章节、扫描、开始、暂停、停止和返回设置。原生 WebView bridge 使用每个 WebView 独立的随机授权闭包，并校验活动标签、当前 URL、文档代际和授权状态。

页面执行 `pushState`、`replaceState`、`hashchange`、`popstate` 或 `pagehide` 后，旧章节会话立即失效并停止播放。重复开始请求会合并，页面销毁后不会继续分发旧命令。

版本号为 `1.4.5`，versionCode 为 `10`。安装包 **Xuexitong-Answer-Helper-android-v1.4.5.apk** 使用 Android Debug 测试签名，包名保持 **com.studypilot.android**。请对照 **SHA256SUMS.txt** 校验后安装，覆盖安装需与原包签名兼容。
