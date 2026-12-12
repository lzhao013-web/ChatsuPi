# 模型 SDK 补丁

## ChatGPT 订阅的请求代理

`@earendil-works/pi-ai@1.10.0` 的 ChatGPT 登录和凭据刷新原本直接调用全局 `fetch`。补丁让登录时的 `LoginOptions.fetch` 和刷新时的 `OAuthAuth.refresh` 第三个参数传到令牌请求。未传入时仍使用全局 `fetch`。补丁不改变授权回调、令牌解析和刷新锁。

桌面端使用当前连接的网络设置换取登录令牌。每次运行用同一个 `fetch` 刷新凭据和请求模型，禁止跟随重定向。升级 Pi 时，检查 SDK 是否已支持这两个入口，并验证延迟加载的 OAuth 实现仍会转发网络参数：

```sh
bun run build
bun run playwright test tests/chatgpt-subscription.electron.spec.ts
```

## 模型请求的可选超时

ChatsuPi 使用 pi-ai 的 OpenAI 兼容和 Anthropic 流式接口。两个底层 SDK 在未传超时时默认使用 600,000 毫秒，原版传入 `0` 则会立即触发定时器。仅删除应用中的 60 秒常量不能关闭默认超时。

请求超时补丁锁定以下版本：

- `openai@7.59.0`：`fetchWithTimeout` 在 `ms === 0` 时不创建 HTTP 超时定时器。
- `@anthropic-ai/sdk@0.129.0`：同样处理 `ms === 0`，并在该值下省略 `X-Stainless-Timeout` 请求头。

补丁同步修改 TypeScript 源码及 ESM、CommonJS 产物。非零时限、调用方的取消信号、响应解析和重试行为不变。补丁只服务于应用当前使用的流式接口，不定义其他 SDK 接口的无超时语义。

`executeOnce` 显式传入 `timeoutMs: 0`。用户设置的单次请求超时由执行器管理，覆盖等待响应及流式读取，在每轮结束时清理。未配置时不创建该定时器。手动停止、总运行预算和网络错误仍正常生效。

`package.json` 的 `patchedDependencies` 和 `bun.lock` 记录补丁，`bun install --frozen-lockfile` 会应用它们。升级任一 SDK 时必须重新检查这两条 HTTP 请求路径，并运行：

```sh
bun run test -- packages/core/src/pi/timeouts.test.ts
bun run build
```

协议测试使用真实 pi-ai 和 SDK，替换 HTTP 边界并使用虚拟时钟。它验证默认等待可超过 10 分钟、配置超时会中止等待和流式读取、手动取消仍生效。不代表真实远端服务或网络能够无限等待。
