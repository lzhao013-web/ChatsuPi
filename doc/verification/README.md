# 接口验收数据

本目录保存 `scripts/test-live*.mjs` 显式验收脚本输出的 JSON，不是当前功能说明。保留此路径以兼容脚本，旧阶段报告位于[归档目录](../archive/README.md)。

| 文件 | 对应验收入口 |
| --- | --- |
| live-probe.json | `bun run test:live` |
| live-assistant.json | `bun run test:live-chat` |
| live-generation.json | `bun run test:live-generation` |
| live-context.json | `bun run test:live-context` |
| live-rp.json | `bun run test:live-rp` |
| live-tools.json | `bun run test:live-tools` |
| live-presets.json | `bun run test:live-presets` |

脚本可能覆盖同名文件。结果只证明记录时使用的接口、模型和场景，不代表其他平台、模型或当前源码已经验收。历史报告引用这些文件时，应同时核对时间和内容。

复验须显式提供获准的接口、模型和必要测试凭据。缺少搜索 Key 时，协议测试或跳过记录不能替代 Tavily、Exa 真实搜索验收。不要将凭据或真实用户内容写入证据文件。
