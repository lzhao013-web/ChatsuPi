# 历史文档归档

这里保存已结束的实施计划、旧开发顺序和阶段报告，供追溯当时的决策、交付范围和验证结果。报告中的入口、默认值、容量限制、版本和未完成项只代表记录时的状态。当前产品范围与规则从[文档导航](../../README.md#文档)进入。

## 旧计划 · `plans/`

- [MVP 早期开发顺序](plans/mvp-development-sequence.md)：从 MVP 手册移出的历史阶段安排，不是当前待办清单。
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

接口证据仍位于 [verification](../verification/README.md)，相同文件名可能被显式验收脚本更新。引用时须核对记录时间与场景，不把现有文件当成每个历史阶段的不可变副本。没有重新执行对应测试，就不能把历史结果当作当前版本的验证结论。
