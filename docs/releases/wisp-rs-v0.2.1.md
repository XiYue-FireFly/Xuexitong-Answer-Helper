# WISP RS 0.2.1 — Rust Windows 独立预览

Windows x64 预览继续使用独立身份 `com.studypilot.rust-preview`，保留 Electron 安装与数据。需要 WebView2 `140.0.3485.0` 或更新版本；正式自动更新通道尚未启用。

- 常规包 `WISP-RS-0.2.1-windows-x64-setup.exe`：复用系统 WebView2，缺失时联网安装。
- 离线包 `WISP-RS-0.2.1-windows-x64-offline-setup.exe`：内置完整 WebView2 安装器；是否提供以本页实际附件为准。
- 每份安装包附 SHA-256（`SHA256SUMS.txt`）及构建 provenance manifest。未执行本机安装、升级或断网机器运行验收，构建成功不等同于这些场景通过。

共享核心改进：R1 双主题液态玻璃及合成对比度保底；R2 减少布局与采样重复更新；R4 Dock 10 种收缩锚点与自定义拖拽。R3／R5 扩展 DeepSeek 含图等待与取消，粘性防重发并保留失败窗口／附件；R6 完整回复无答案跳过、截断未输出尾部最多续传两轮；R7 改进 JSON、选项与判断题解析，拒绝原型链 token，写回严守本题根及零提交／零重置默认激活护栏。R0 继续以不可变源码 S → 冻结 F 绑定原核心、桥接与宿主 provenance。

升级前候选 `ae223766` 已独立验证 Vitest 672/672、Rust 75/75、四份实际桥接自建 Chromium 场景 292/292；提交／重置／直接提交／请求均为 0。三项已知缺陷在已观察范围关闭，质量为 **CONDITIONAL_PASS**：94 计划用例 53 PASS、0 FAIL、18 BLOCKED、23 NOT_RUN。此次发布升版无业务逻辑变更，最终安装包构建／校验另附准备证据。

限制：普通 DOM click 携带鼠标字段但不是 MouseEvent，真实站点实例类型分支尚需验证；真实 DeepSeek／学校账号、UEditor 保存、完整 UI 工作流、原生 OS 交互／安装／升级仍有未验边界。迁移不复制站点 Cookie，Rust 与 Electron 后续数据不双向同步。AI 仅作学习参考，应用不自动最终提交作业或考试。
