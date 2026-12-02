# 运行与验证

开发环境与首次启动见根目录 [README](../../README.md#快速开始)。实际脚本以 [package.json](../../package.json) 为准。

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
```

`--allow-http` 或 `--no-auth` 仅在符合实际接口条件时使用。有鉴权时用 `CHATSUPI_SMOKE_API_KEY` 提供测试 Key，不写入命令行。

搜索验收另需 `CHATSUPI_TAVILY_TEST_KEY`、`CHATSUPI_EXA_TEST_KEY` 和 `--search`。未提供时明确记为未验证，不能用模拟服务替代真实搜索验收。测试只使用合成内容和临时目录，不读取其他应用的凭据。

脚本按需创建 `doc/verification/` 并写入本次报告。同名文件可能被后续验收覆盖。引用证据时核对记录时间、接口、模型和场景。

## 结果的适用范围

单元或可控协议测试、源码构建后的桌面测试、打包程序和安装后的验证是不同层次，不能相互替代。Windows 的路径规则测试与打包目标也不能证明 macOS/Linux 已通过实机验收。

验收范围由本次改动和发布目标决定。协议或上下文改动核对实际请求字段，不能只看逻辑预览。模块与工具改动检查组合、授权、取消与历史记录中受影响的路径。涉及持久化格式时，用已有版本的数据验证迁移和恢复。发布时针对目标平台验证打包产物，并按平台检查安装、数据库与凭据功能。

[历史归档](../archive/README.md)只保存当时的报告。没有重新执行对应检查，就不能用旧结果判断当前版本已经通过或仍有同一问题。
