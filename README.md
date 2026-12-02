# ChatsuPi

基于 Electron 的本地桌面 AI 聊天客户端。

ChatsuPi 不把“日常助手”和“角色扮演（RP）”拆成两套模式。所有对话对象在应用里都叫**实体（Entity）**，底层共用同一套上下文编译和工具执行机制。你可以给一个实体装上角色设定和开场白拿来跑 1v1 RP，也可以给它挂上项目文档和本地文件工具当助手用，或者把这两类模块混在一起装。

## 功能概览

- **模块化装配**：你可以在实体设置里添加、移除或组合模块，决定这个实体能做什么。比如给助手加两份「上下文文本」：一份写回答规则，一份放项目资料，两份可以分别启停和排序。需要查阅本地文件时，装上文件工具即可。要让助手新建或修改文档，可分别开启这两项能力。“基础助手”和“1v1 RP”只是起点，不限制后续组合。
- **直接编辑上下文**：可以改写消息、调整请求角色，或只把消息从模型输入中排除，仍在界面上保留。对于可注入的内容，可以选择系统区或历史位置，也可以只覆盖当前会话的模块内容。修改保存后持续生效，发送前无需预览确认。
- **实体、角色与预设分享**：在实体的「⋯」菜单导出实体 JSON，再从「新建实体 → 从文件导入」创建独立副本。实体文件包含模块配置和实体图片，不包含聊天记录。角色设定和预设也可单独分享。见[导出与导入](doc/reference/presets-design.md#导出与导入-chatsupi-原生-json)。
- **角色设定库**：在实体或预设里直接写角色，也可以存入库供其他实体选用。选用共享设定后跟随库更新，需要独立改写时可复制到本地。见[角色设定库与本地设定](doc/configuration-design.md#角色设定库与本地设定)。
- **三层配置**：全局管理连接、模型配置与用户人设等共享资源。实体保存默认模块配置与头像。会话选择实际使用的资源、工作目录和模块参与状态，并保存自己的上下文覆盖。
- **流式对话与回复版本**：支持流式生成与停止，可以重新生成或续写末尾回复，也可以切换已保存的版本。上下文预览用来检查下一次请求的输入。历史请求、公开思考和工具执行记录按需查看，不随消息编辑而改写。
- **资料与工具**：可导入 SillyTavern 世界书和聊天补全预设，组合模板宏与正则处理，也可以按需装配文件工具、网页工具和命令行。模型能看到某个工具，不代表已获准执行。

## 快速开始

环境要求：**Node.js 24.19.0 及以上的 24.x 版本**、**Bun 1.4.2**。以根目录 [package.json](package.json) 为准。

```sh
bun install --frozen-lockfile
bun run dev
```

依赖通过 `bun.lock` 锁定，请勿混用 npm、pnpm 或 yarn（`postinstall` 会针对 Electron 内置的 Node ABI 重新编译 `better-sqlite3`）。

首次运行 `bun run dev` 或 `bun run build` 时，需要联网从官方来源获取 MiSans、霞鹜文楷和 JetBrains Mono。构建脚本按[字体清单](apps/desktop/build-tools/fonts.ts)校验版本，并在后续运行时复用本地文件。CI 可缓存 `apps/desktop/src/renderer/public/fonts/` 下的字体，以清单版本作为缓存键。`bun run package` 会将字体与各自的许可证一起打包，安装后的应用不需要下载字体。

首次启动后：

1. 在 **全局设置 → 应用 → 模型配置** 中配置连接和模型。使用 API 接口时填入所需的 API Key；使用 ChatGPT 订阅时，选择「ChatGPT 订阅」并[在浏览器中授权](doc/configuration-design.md#使用-chatgpt-订阅)。如果要跑 RP，可以在 **模块 → 用户人设** 里先建好人设。
2. 点击 **新建实体**，从空白、实体文件或预设创建，在实体设置里挂载需要的模块。
3. 进入会话选好模型即可开始聊天。输入框留空时点击 **生成回复**，会直接根据当前上下文让模型继续往下说。

配置与数据默认保存在系统标准目录（遵循 XDG 规范），API Key 和 ChatGPT 登录凭据通过 Electron `safeStorage` 加密存储，其余配置和聊天记录以 JSON / SQLite 保存在本地。备份与迁移说明见 [配置与存储分层](doc/configuration-design.md#3-持久化与迁移)。

## 常用命令

```sh
bun run typecheck       # 类型检查
bun run lint            # 代码规范检查
bun run test            # 单元测试与协议测试
bun run test:electron   # 构建并运行后台 Electron 桌面测试
bun run package         # 打包当前平台桌面应用
```

自动化桌面测试默认在隐藏窗口中运行，不会抢占焦点。完整的测试分层、真实接口联调与安装包验证见 [运行与验证](doc/guides/running-and-testing.md)。

## 平台与许可证

项目面向 Windows、macOS 和 Linux。已有 **Windows x64** 的桌面运行、打包与安装记录，相关安装包未签名。macOS 和 Linux 的实机状态需分别验证，不能由 Windows 记录或路径测试推定。验证方法见[运行与验证](doc/guides/running-and-testing.md)。

许可证为 [AGPL-3.0-only](LICENSE)。

## 文档

### 开发入口

从本页和 [AGENTS.md](AGENTS.md) 开始。下列文档按任务查阅。

- [设计原则](doc/design-principles.md)：交互原则、模块边界、上下文编译和生成链路。
- [配置与存储分层](doc/configuration-design.md)：全局、实体、会话与运行快照的数据归属，以及持久化、迁移与备份说明。

### 功能与开发指南

- [状态面板](doc/guides/status-panel.md)：用 AI 设计和预览布局，按回复版本维护会话状态。
- [记忆本](doc/guides/memory.md)：手动或通过模型工具保存会话进度与跨会话约定，控制常驻注入和按需读取。
- [世界书](doc/guides/world-books.md)：导入 SillyTavern 世界书、为实体绑定多本书、按会话切换与查看命中。

- [对话插画](doc/guides/illustrations.md)：选择本机 ComfyUI、内置云供应商或 OpenAI Images 兼容服务，手动绘图或向角色开放生图工具。
- [角色语音](doc/guides/character-speech.md)：使用本地参考录音、云端预置音色或私有音色，手动或自动为对话台词配音。
- [应用背景与实体头像](doc/guides/appearance.md)：本机图片导入、素材存储位置与备份。
- [回复版本、执行时间线与上下文用量](doc/guides/chat-display.md)：末尾回复版本切换、思考过程、工具时间线与 Token 用量展示。
- [聊天中的 Markdown](doc/guides/markdown.md)：消息排版、原文编辑、链接与图片处理规则。
- [模板宏](doc/guides/macros.md)：在会话右上角调整 `{{正文字数}}` 等自定义宏，以及名称、注释、骰子、随机选择、会话变量和嵌套参数。
- [正则处理](doc/guides/regex.md)：分别转换模型回复的显示和下次输入，支持捕获组、深度限制及酒馆规则导入。
- [工具正文传输（实验）](doc/guides/output-carrier.md)：通过临时函数参数交付正文、检查实际请求与还原记录。
- [新建与修改文本文件](doc/guides/limits.md#让助手新建或修改文本文件)：在聊天里核对文件路径、正文或差异，批准后写入会话工作目录。
- [在聊天里运行本机命令](doc/guides/limits.md#在聊天里运行本机命令)：让助手运行测试并解释输出，可批准一次或允许本轮命令。
- [模型能力与完整内容读取](doc/guides/limits.md)：模型能力覆盖、大文件与网页分段续读、搜索及历史分页。
- [运行预算与超时](doc/guides/run-budget.md)：模型请求与工具调用次数上限、超时控制及配置字段。
- [运行与验证](doc/guides/running-and-testing.md)：日常开发检查、后台自动化测试、真实接口联调与打包安装验证。

### 实现参考

- [用户预设与模块目录](doc/reference/presets-design.md)：预设生命周期、模板实例化与模块表单契约。
- [模型 SDK 超时补丁](patches/README.md)：对锁定依赖默认超时的调整说明与维护注意事项。

### 历史归档

- [历史归档](doc/archive/README.md)：旧版手册、实施计划与阶段报告，仅供追溯。
