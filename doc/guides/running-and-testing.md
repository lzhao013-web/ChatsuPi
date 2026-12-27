# 运行与验证

安装正式版见[快速开始](../../README.md#快速开始)。准备开发环境见[从源码启动](../../README.md#从源码启动)。实际脚本以 [package.json](../../package.json) 为准。

## 检查、构建与桌面测试

| 命令 | 用途 |
| --- | --- |
| `bun install --frozen-lockfile` | 按锁文件安装依赖，并为 Electron 重建原生模块 |
| `bun run dev` | 启动可见的桌面开发界面 |
| `bun run typecheck` / `bun run lint` | 类型和规范检查 |
| `bun run test` | 单元、协议和三平台路径规则测试 |
| `bun run test:electron` | 构建与后台桌面测试 |
| `bun run test:dev` | 开发启动与 IPC 验证 |
| `bun run build` | 生产构建 |
| `bun run package` | 按当前平台生成目标产物 |
| `bun run test:packaged` | 验证打包程序，非 Windows 显式指定 `CHATSUPI_PACKAGED_EXE` |
| `bun run test:installed` | Windows NSIS 临时安装、后台测试和卸载，其他平台明确拒绝此脚本 |

自动化默认隐藏窗口和离屏截图，不抢焦点。普通 `bun run dev` 仍打开界面。可见调试须先得到使用者同意。安装测试检测到既有 ChatsuPi 安装时停止，避免覆盖用户安装。

测试通过 `CHATSUPI_USER_DATA` 指定独立根目录，下面再分 `config`、`data`、`state` 和 `cache`，避免接触真实数据。数据库与原生模块测试须使用匹配的 Electron 环境，不把开发 Node.js 的 ABI 验证当作 Electron 验证。

## GitHub Actions 打包

推送到 `main` 或向 `main` 提交 PR 时只运行 [CI](../../.github/workflows/ci.yml)。要下载测试包，打开仓库的 **Actions → Package → Run workflow**，选择分支并运行。通过检查后，四台运行器分别打包并验证。登录 GitHub 后可在该次运行的 **Artifacts** 下载对应平台的文件，保留 14 天。手动运行不会创建 Release。

| 平台 | 产物 | 自动验证范围 |
| --- | --- | --- |
| Windows x64 | NSIS 安装包 `.exe` | 临时安装、启动、重启恢复会话和卸载 |
| macOS Apple Silicon、Intel | 每种架构各一份 `.dmg` 和 `.zip` | 校验磁盘映像，解压 ZIP 并检查应用签名、启动和重启恢复会话 |
| Linux x86_64 | `.AppImage` | 解包后在虚拟显示器中启动和重启恢复会话，不测试 FUSE 挂载 |

Windows 安装包未签名。macOS 只有本地签名，没有 Developer ID 签名或 Apple 公证，系统可能阻止打开。Linux 下载后需给 AppImage 添加执行权限。解压测试包后可用同目录的 `SHA256SUMS.txt` 核对文件。

### 准备客户端 Release 草稿

1. 核对根目录和 `apps/desktop/package.json` 的版本一致，`bun.lock` 已同步。先手动打包，在目标平台确认安装和升级行为。
2. 在要发布的提交上创建并推送 `v主版本.次版本.修订号` 标签，例如 `v0.8.0`。[Package](../../.github/workflows/package.yml) 只接受与客户端版本一致的新版本标签。官方资源的 `official-v1` 不触发客户端打包。
3. 四项打包验证都通过后，工作流核对六个文件的 SHA-256，创建含安装包和 `SHA256SUMS.txt` 的草稿。已有同名 Release 或草稿不会被覆盖。维护者在 **Releases** 核对附件、补充更新说明后手动发布。

打包验证只运行 [主页测试](../../tests/home.electron.spec.ts)中的「工作空间按实际访问续聊」用例。要在本地复查 Windows 安装包，可运行 `bun run test:installed tests/home.electron.spec.ts -g '工作空间按实际访问续聊'`。`test:packaged` 也接受相同的筛选参数。两条命令不带参数时都会运行整套桌面测试。

## 查看模型请求失败原因

从终端运行 `bun run dev`，重现错误后，在终端搜索 `[ChatsuPi 模型请求失败]`。这是 Electron 主进程的标准错误输出，不在聊天窗口或浏览器开发者工具中。每行包含接入方式、模型 ID、失败类型、已发起的模型请求次数，以及 SDK 提供的错误详情（如有）。

日志隐藏当前连接的 API Key 和常见鉴权字段，且不主动打印请求正文或完整响应。供应商可能在错误详情中复述输入，分享日志前请先检查。诊断只输出到终端，不写入聊天历史，也不会补记已失败的旧请求。

## 真实接口验收

真实接口测试必须显式指定获准的地址与模型，例如：

```sh
bun run test:live-chat <BASE_URL> <MODEL_ID> --allow-http --no-auth
bun run test:live-presets <BASE_URL> <MODEL_ID> --allow-http --no-auth
bun run test:live-rp <BASE_URL> <MODEL_ID> --allow-http --no-auth
bun run test:live-tools <BASE_URL> <MODEL_ID> --allow-http --no-auth
bun run test:live-guide <BASE_URL> <MODEL_ID> --allow-http --no-auth
```

`--allow-http` 或 `--no-auth` 仅在符合实际接口条件时使用。有鉴权时用 `CHATSUPI_SMOKE_API_KEY` 提供测试 Key，不写入命令行。

`test:live-guide` 用独立的向导单聊测试答疑、推荐、诊断、追加规则、单聊要求和面板预览。每题最多 6 次模型请求、10 次工具调用。脚本只批准题目指定的合成目标和工具，检查工具选择、追加方式、最终保存范围，以及面板草稿的数值范围、初值和宽窄预览结果。

对比两个版本时，使用同一模型和脚本分别运行，核对 `doc/verification/live-guide-*.json` 中的工具调用、额外读取、首个请求字符数和各次输入 Token。输入 Token 包括缓存读写，`null` 表示没有用量数据。首个请求反映初始上下文开销，整题用量还取决于调用轮数。阅读回答时，核对建议是否可行、诊断是否准确、溢出结论是否与 `preview.surfaces` 一致。检查失败时，结合 `error` 和 `savedAsExpected` 区分操作未完成和配置已保存但回答失败。

搜索验收另需 `CHATSUPI_TAVILY_TEST_KEY`、`CHATSUPI_EXA_TEST_KEY` 和 `--search`。未提供时明确记为未验证，不能用模拟服务替代真实搜索验收。测试只使用合成内容和临时目录，不读取其他应用的凭据。

脚本按需创建 `doc/verification/` 并写入本次报告。该目录由 Git 忽略。报告可能包含真实服务地址、本机路径、请求和回复内容，不要强制提交或直接上传到 Issue。需要分享时请用合成数据复现，只摘录已脱敏的必要片段。

同名文件可能被后续验收覆盖。引用证据时核对记录时间、接口、模型和场景。

## 结果的适用范围

单元或可控协议测试、源码构建后的桌面测试、打包程序和安装后的验证是不同层次，不能相互替代。Windows 的路径规则测试与打包目标也不能证明 macOS/Linux 已通过实机验收。

验收范围由本次改动和发布目标决定。协议或上下文改动核对实际请求字段，不能只看逻辑预览。模块与工具改动检查组合、授权、取消与历史记录中受影响的路径。涉及持久化格式时，用已有版本的数据验证迁移和恢复。发布时针对目标平台验证打包产物，并按平台检查安装、数据库与凭据功能。

[历史归档](../archive/README.md)只保存当时的报告。没有重新执行对应检查，就不能用旧结果判断当前版本已经通过或仍有同一问题。
