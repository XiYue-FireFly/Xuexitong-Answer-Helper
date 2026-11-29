# WISP RS 0.2.2 — 内嵌网页滚动识别

WebView2 子帧接入共享滚动采集器。Dock 根据活动内页和各滚动容器的位移收缩，回顶时展开，忽略微型 iframe 与小滚动块。切换内页或标签后，旧页面的滚动记录不会回放。

共享逻辑以单元测试和隔离 Electron 双端口场景验证。独立 WebView2 原生窗口运行、安装升级、真实学校站点与外站账号场景仍需对应环境验证。

Windows x64 常规包 **WISP-RS-0.2.2-windows-x64-setup.exe** 在缺少 WebView2 时联网安装运行时。离线包 **WISP-RS-0.2.2-windows-x64-offline-setup.exe** 内置运行时。对照 **SHA256SUMS.txt** 校验。WISP RS 使用独立预览身份，Electron 数据保留在原目录。
