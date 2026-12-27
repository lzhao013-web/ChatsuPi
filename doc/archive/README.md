# 历史文档归档

本目录保存旧版规格、实施计划和阶段报告，仅供追溯当时的决策、交付范围和验证结果。文中的理念、限制、待办和验收要求都按记录时点理解，不作为新任务的依据，也不需要在日常开发中预读。现行开发约定见 [AGENTS.md](../../AGENTS.md)，产品和专题说明见 [README](../../README.md#文档)。

## 旧版规格与计划

- [MVP 开发手册](mvp-development-guide.md)：第一版的目标、实施规格和验收清单，已退出当前开发规范。

- [MVP 早期开发顺序](plans/mvp-development-sequence.md)：从手册移出的阶段安排。
- [工具阶段实施计划](plans/tools-implementation-plan.md)：0.6.0 工具接入与交付顺序。
- [配置分层改造](plans/configuration-plan.md)：0.7.0 配置归属与存储改造。
- [图片外观实施记录](plans/appearance-plan.md)：初次图片外观实施、局部验证及当时的遗留问题。

## 阶段报告 · `reports/`

| 阶段 | 历史报告 |
| --- | --- |
| 工程与接入基线 | [第一轮与阶段 0](reports/phase-0-report.md) |
| 可编辑基础助手 | [第 2 步](reports/step-2-report.md) |
| 四种生成入口 | [第 3 步](reports/step-3-report.md) |
| 会话上下文编辑 | [第 4 步](reports/step-4-report.md) |
| RP、开场白与模板 | [第 5 步](reports/step-5-report.md) |
| 0.6.0 工具模块 | [工具阶段](reports/tools-report.md) |
| 0.7.0 配置分层及后续局部验证 | [配置分层](reports/configuration-report.md) |
| 0.8.0 预设与模块目录 | [预设交付](reports/presets-report.md) |

报告保留原始结论，不用后续实现改写过去的验收结果。文中的“当前”“本轮”“下一步”均按记录时点理解。旧安装包路径只表示当时产物的位置，不保证本地仍保留文件。

为避免公开私人服务信息，归档中的测试地址和模型标识已分别替换为 `<BASE_URL>` 和 `<MODEL_ID>`。这些占位符不是可直接运行的参数。真实接口复验请按[运行与验证](../guides/running-and-testing.md#真实接口验收)使用获准的服务。

旧界面原型和接口证据的原路径分别为 `doc/previews/` 和 `doc/verification/`，不随当前源码提供。查阅留存的 JSON 时，请核对记录时间与场景。重新生成的同名文件只代表新一轮验收。
