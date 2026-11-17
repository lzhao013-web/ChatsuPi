# 文档导航

## 当前功能与使用规则

- [应用背景与实体头像](appearance.md)：全局与实体外观、预设初始图片、本机导入和素材备份。
- [回复版本、执行时间线与上下文用量](chat-display.md)：底部版本切换、生成记录、思考回看、工具时间线、输入估算和接口用量。
- [聊天中的 Markdown](markdown.md)：消息排版、原文编辑、代码与表格滚动、外链和图片行为。
- [模型能力与完整内容读取](limits.md)：模型参数、手动能力覆盖、文件与网页续读、搜索和历史分页。
- [配置与存储分层](configuration-design.md)：全局资源、会话设置、Pi 目录自动识别、持久化和迁移。
- [用户预设与模块目录](presets-design.md)：预设编辑、实例化、模块参与和配置归属。

## 开发与验收目标

[MVP 开发手册](mvp-development-guide.md)同时记录当前进展和完整 MVP 的目标。输入框下方的输入估算、应用内部局部毛玻璃，以及全局背景和实体头像已经实现。按生成操作切换的预览估算、完整输入检查及其余视觉交互开发仍待完成，之后还需全套视觉验收。

根目录 `package.json` 提供 `typecheck`、`lint`、`test`、`build` 和 `test:electron` 等命令。真实接口、打包与安装验证使用独立脚本，不能由可控协议或开发版桌面测试代替。

## 历史阶段报告

以下文档记录相应阶段的交付、测试数量和产物。报告中的默认值、限制与未完成项属于当时状态，当前行为以上面的功能说明和源码为准。

- [阶段 0](phase-0-report.md)
- [第 2 步](step-2-report.md)、[第 3 步](step-3-report.md)、[第 4 步](step-4-report.md)、[第 5 步](step-5-report.md)
- [0.6.0 工具阶段](tools-report.md)
- [0.7.0 配置分层](configuration-report.md)
- [0.8.0 预设与模块目录](presets-report.md)

历史真实接口证据保存在 [verification](verification/) 中。新增功能的本地回归不代表此前安装包已经包含这些改动。
