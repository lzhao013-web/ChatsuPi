# ChatsuPi

<img align="right" src="apps/desktop/src/renderer/public/guide-welcome.svg" alt="" width="156">

**ChatsuPi 是一款本地优先的桌面 AI 聊天客户端，支持日常助手和角色扮演（RP）。**

在 ChatsuPi 里，助手和角色都叫「实体」。写推理小说时，你可以给审稿助手装上文件工具，让它对照原稿查找矛盾。再邀请故事里的侦探加入对话，听听她会怎样质疑证词。你可以决定让她看到哪段历史、下一句由谁回答。

**[下载正式版](https://github.com/lzhao013-web/ChatsuPi/releases/latest)** · [快速开始](#快速开始) · [官方资源](#官方资源) · [数据与权限](#数据与权限) · [文档](#文档) · [参与贡献](CONTRIBUTING.md)

## 功能概览

- **自由组合模块。** 从空白实体或预设开始，按需添加角色设定、世界书、记忆本、网页和文件工具。比如给助手装两份「上下文文本」，一份写审稿规则，一份放人物关系，分别启停。
- **决定模型读到什么。** 发送前可检查上下文，排除某条消息而不删除原文，或只在当前会话改写规则。长对话可以分段压缩，原文仍然保留。
- **尝试不同走向。** 切换回复版本，或从一条消息分叉出新会话。编辑对话不会改写当时的模型请求和工具记录。
- **从单聊转到多人场景。** 邀请新成员时选择对方能看到的历史。你可以点名让某位成员发言，也可以让角色轮流接话，共用一份调查记录或角色卡。
- **用图片和声音讲故事。** 向支持看图的模型发送图片，按角色表情切换立绘和背景。接入相应服务后，还可以生成插画、为台词配音。

## 快速开始

打开[最新正式版下载页](https://github.com/lzhao013-web/ChatsuPi/releases/latest)，按系统选择文件。使用正式版无需安装 Node.js 或 Bun。开发者也可以[从源码启动](#从源码启动)。

| 系统 | 下载文件（按文件名结尾选择） | 安装与启动 |
| --- | --- | --- |
| Windows x64 | `-x64-setup.exe` | 运行安装程序，按提示安装 |
| macOS · Apple Silicon（M 系列） | `-mac-arm64.dmg` 或 `-mac-arm64.zip` | 打开 DMG 或解压 ZIP，将 ChatsuPi 拖到「应用程序」 |
| macOS · Intel | `-mac-x64.dmg` 或 `-mac-x64.zip` | 打开 DMG 或解压 ZIP，将 ChatsuPi 拖到「应用程序」 |
| Linux x86_64 | `-linux-x86_64.AppImage` | 在文件属性中允许作为程序执行，再双击运行 |

Windows 安装包未签名，macOS 应用没有 Developer ID 签名或 Apple 公证，系统可能阻止打开。可用下载页的 `SHA256SUMS.txt` 核对文件。

### 第一次聊天

ChatsuPi 不附带模型或 API Key。**首次聊天前，请先接入一个模型。**

1. 选择接入方式：[ChatGPT 订阅](doc/configuration-design.md#使用-chatgpt-订阅)、API 服务商、本地模型或自定义兼容接口。使用本地模型时，请先启动 Ollama、LM Studio 或 llama.cpp 的模型服务。
2. 按提示登录或填写连接信息。只有服务明确支持免密访问时，才勾选「此接口不需要 API Key」。在 Linux 上无法保存凭据时，请[检查系统密钥环](doc/configuration-design.md#4-平台差异)。
3. 选择有权使用的模型，点「保存并继续」。
4. 点「开始聊天」创建基础助手，输入并发送第一条消息。

### 跟着操作向导练习

练习是可选的。需要教程时，在模型配置保存后点「操作练习（可选）」，或从主页打开「入门指引」。尚未接入模型时，也可以展开「接入帮助」查看离线课程。

不知道怎么设置？点「问问 AI 向导」，试着问：「我想让助手记住我的阅读偏好，但每本书单独记进度，怎么设？」[查看入门指南](doc/guides/getting-started.md)

### 从源码启动

安装 [Git](https://git-scm.com/)、[Node.js](https://nodejs.org/) 24.x（至少 24.19.0）和 [Bun](https://bun.sh/) 1.4.2，然后运行：

```sh
git clone https://github.com/lzhao013-web/ChatsuPi.git
cd ChatsuPi
bun install --frozen-lockfile
bun run dev
```

首次安装会下载 Electron 并编译 `better-sqlite3`。遇到下载或编译问题，见[安装与构建](CONTRIBUTING.md#安装与构建)。

## 官方资源

侧栏「官方资源」里有两个内置向导，还能离线浏览通用助手、绘图助手古川琉璃、夏洛特·福尔摩斯、跑团主持人和两个多人场景。

| 福尔摩斯与华生 | 新星超能事务集团 |
| --- | --- |
| ![福尔摩斯与华生场景封面](examples/official/covers/holmes-watson.webp) | ![新星超能事务集团场景封面](examples/official/covers/nova.webp) |
| 从贝克街的日常聊起，或选一桩案件，和侦探一起核对证词。 | 在 30 天内经营一家英雄公司，招募伙伴、分派委托、准备资质复审。 |

目录和封面随客户端提供。点「刷新目录」，选择资源，再点「下载并导入」。也可以[单独下载官方资源包](https://github.com/lzhao013-web/ChatsuPi/releases/tag/official-v1)。每次导入都创建独立副本，不覆盖已有对话。[各资源的玩法与配置](doc/guides/getting-started.md#选择官方资源)

## 数据与权限

- **本地保存。** 聊天记录和普通配置以 SQLite 和 JSON 保存在本机，不使用凭据加密机制。应用使用 Electron `safeStorage` 加密保存 API Key 和 ChatGPT 登录凭据。[数据目录](doc/configuration-design.md#2-xdg-目录) · [备份与迁移](doc/configuration-design.md#3-持久化与迁移)
- **联网与费用。** 使用远程模型时，参与请求的消息、图片和工具结果会发送给对应服务。默认还会额外请求模型[生成会话标题](doc/guides/chat-display.md#会话标题)。[按需下载分词词表](doc/guides/chat-display.md#区分输入估算与接口用量)只请求词表，不发送对话。两项都可在「全局设置 → 应用 → 聊天」关闭。
- **工具授权。** 选择工作目录不等于批准读取。命令行按当前系统用户的权限执行，可以访问工作目录之外的文件。停止生成不会撤销已执行的操作。[了解授权范围与撤销方式](doc/guides/limits.md#批准和撤销工具调用)
- **分享前检查内容。** 导出实体和场景不包含普通聊天记录，但会带上已保存的初始会话、角色设定、图片和选用的资源。[查看导出范围](doc/reference/presets-design.md#导出与导入-chatsupi-原生-json)

## 文档

| 主题 | 指南 |
| --- | --- |
| 入门与设置 | [第一次使用](doc/guides/getting-started.md) · [AI 向导](doc/guides/configuration-tools.md) · [预设与分享](doc/reference/presets-design.md) · [导入 SillyTavern 预设](doc/reference/presets-design.md#导入酒馆聊天补全预设) |
| 对话与场景 | [回复版本和上下文](doc/guides/chat-display.md) · [多人场景](doc/guides/scenes.md) · [记忆本](doc/guides/memory.md) · [数据表](doc/guides/data-tables.md) · [世界书](doc/guides/world-books.md) · [状态面板](doc/guides/status-panel.md) |
| 外观与媒体 | [阅读布局](doc/guides/appearance.md) · [视觉联动](doc/guides/visual-link.md) · [插画](doc/guides/illustrations.md) · [角色语音](doc/guides/character-speech.md) · [Markdown](doc/guides/markdown.md) |
| 内容处理 | [模板宏](doc/guides/macros.md) · [随机源](doc/guides/macros.md#从随机源抽取联想词或带权选项) · [正则处理](doc/guides/regex.md) · [处理流程](doc/guides/processing.md) · [工具正文传输](doc/guides/output-carrier.md) |
| 工具与费用控制 | [模型能力与授权](doc/guides/limits.md) · [文件读写](doc/guides/limits.md#让助手新建或修改文本文件) · [本机命令](doc/guides/limits.md#在聊天里运行本机命令) · [运行预算与超时](doc/guides/run-budget.md) |
| 开发与维护 | [设计原则](doc/design-principles.md) · [配置与存储](doc/configuration-design.md) · [回复生命周期](doc/reply-lifecycle-design.md) · [运行与验证](doc/guides/running-and-testing.md) · [SDK 补丁](patches/README.md) · [历史归档](doc/archive/README.md) |

## 平台与许可证

各平台的打包流程、Actions 测试包下载方式和自动验证范围见[运行与验证](doc/guides/running-and-testing.md#github-actions-打包)。

ChatsuPi 的代码和自制素材统一采用 [GNU Affero General Public License v3.0](LICENSE)（`AGPL-3.0-only`，仅第 3 版）。自制素材包括应用图标、界面插画、内置向导和[官方资源](examples/official/README.md#许可证)中的角色、场景、封面及配图。对于 AI 生成的图片，本项目仅在有权许可的范围内适用该协议。

第三方依赖和[字体](apps/desktop/src/renderer/public/fonts/)保留各自的许可证。你自己的聊天记录、导入的素材和创作内容不会因为使用 ChatsuPi 而自动适用本协议。

欢迎[反馈问题或参与开发](CONTRIBUTING.md)。发现安全问题请先看[安全报告说明](SECURITY.md)，不要在公开 Issue 中粘贴凭据或私人对话。
