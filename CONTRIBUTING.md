# 参与 ChatsuPi

## 反馈问题或建议

先在仓库的 [Issues](https://github.com/lzhao013-web/ChatsuPi/issues) 搜索相同问题。报告错误时请写明系统、客户端版本或提交号、最短复现步骤、预期结果和实际结果。功能建议可以直接描述你想完成的任务，以及现在卡在哪一步。

请用虚构的对话和文件复现。不要附上完整聊天记录、用户数据目录、真实接口验收报告或未经检查的截图。涉及凭据泄露、越权访问或未授权操作时，请改用[安全报告流程](SECURITY.md)。

## 安装与构建

按 README 中的[源码启动步骤](README.md#从源码启动)准备开发环境。版本以 [package.json](package.json) 为准。使用 `bun install --frozen-lockfile` 安装依赖，保留 `bun.lock` 和[模型 SDK 补丁](patches/README.md)，不混用包管理器。

- **Electron 下载缓慢**：首次安装需要从 GitHub 下载 Electron。直连正常时无需设置代理。如果终端已设置 `HTTPS_PROXY` 或 `https_proxy`，可以让 Node.js 使用现有代理重试：
  - Bash 或 Zsh：运行 `NODE_USE_ENV_PROXY=1 bun install --frozen-lockfile`。
  - PowerShell：在新窗口中运行 `$env:NODE_USE_ENV_PROXY = '1'`，再运行 `bun install --frozen-lockfile`。关闭窗口后设置失效。
- **Electron 下载或校验失败**：检查网络和下载来源后重跑安装命令，不要跳过校验。
- **`better-sqlite3` 编译失败**：检查 Python、C++ 构建工具和 Electron 头文件下载，修复后运行 `bun run rebuild:native`。
- **字体缺失**：`bun run dev` 默认回退到系统字体。需要预览内置字体时，设置环境变量 `CHATSUPI_DOWNLOAD_FONTS=1` 再启动。`bun run build` 会按[字体清单](apps/desktop/build-tools/fonts.ts)下载缺失的字体并校验，失败会中止构建。`bun run package` 会把字体和相应许可一起打包。

开发和测试不需要完整的官方资源素材、私人配置或真实模型凭据。要测试全新配置，请在启动前将 `CHATSUPI_USER_DATA` 指向独立的空目录，不要指向日常聊天数据目录。

## 提交修改

1. 阅读[仓库约定](AGENTS.md)和相关[专题文档](README.md#文档)。如果要改变数据格式、授权范围或模块边界，请先在 Issue 里说明具体场景和兼容性影响。
2. 从 `main` 新建分支。一次 PR 尽量只解决一个问题。行为变化请补上对应测试和使用说明。
3. 在仓库根目录运行以下检查。它们不启动桌面窗口，也不需要真实服务凭据。

   ```sh
   bun run typecheck
   bun run lint
   bun run test
   ```

4. 涉及桌面交互、IPC 或原生 SQLite 时，按[运行与验证](doc/guides/running-and-testing.md)选择最少的相关用例，在隔离数据目录和隐藏窗口中验证。不要用真实服务代替单元测试。
5. 用 `git status --short` 和 `git diff --cached` 核对待提交内容。检查是否混入密钥、私有地址、本机用户路径、个人素材或测试报告。PR 中说明用户可见的变化、实际运行的检查和未验证的部分。

如果凭据已经提交，删除当前文件不能消除历史记录。请先撤销或轮换凭据，再按[安全报告流程](SECURITY.md)联系维护者。
