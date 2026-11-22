import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'
import { regexRulesSchema } from '@chatsupi/core/regex-contracts'

const configSchema = z.object({ rules: regexRulesSchema }).strict()
export const regexProcessing: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'regex-processing', name: '正则处理', version: '1.0.0', configVersion: 1, repeatable: true,
  configSchema, defaultConfig: { rules: [] },
  editor: { description: '对模型回复按顺序执行正则替换，分别控制显示和下次发送，不改写原文。', category: 'content', variables: [],
    fields: [{ key: 'rules', label: '正则规则', kind: 'regex-rules' }], hints: [
      '只处理模型生成的会话正文，不处理用户消息、开场白、手动消息、思考或工具记录。编辑和切换版本后从当前原文重新计算。',
      '显示处理不改变模型输入。上下文处理在下一次编译时执行，错误会阻止发送。显示错误会保留原文并显示提示。',
      '深度 0 是最新一条会话消息，每往前一条加 1，包含用户消息和被排除的消息。发送草稿也计入深度。空白深度表示不限制。',
      '表达式和替换文字均按字面使用，不执行宏、JavaScript 或 HTML。支持捕获组替换。单批处理限时 100 毫秒，超限不采用部分结果。',
    ] },
  contributeContext: () => [], contributeRegexRules: (config) => config.rules,
}
