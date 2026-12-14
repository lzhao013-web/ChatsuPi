import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const textFields = { description: z.string(), parameterDescription: z.string() }
const wrapping = {
  contextPrefix: '\n\n[当前请求上下文]\n', contextSuffix: '[/当前请求上下文]',
  messagePrefix: '\n[%ROLE%]\n', messageSuffix: '\n',
}
const currentSchema = z.object({
  ...textFields, template: z.boolean().default(false),
  messages: z.array(z.object({ role: z.enum(['system', 'user', 'assistant']), content: z.string(), enabled: z.boolean() }).strict()),
  contextPrefix: z.string(), contextSuffix: z.string(), messagePrefix: z.string(), messageSuffix: z.string(),
}).strict()
// 已保存的双提示配置按原顺序展开。读取不写回，保存时使用新格式。
const legacySchema = z.object({ ...textFields, systemPrompt: z.string().min(1), userPrompt: z.string().min(1) }).strict().transform(({ systemPrompt, userPrompt, ...config }) => ({
  ...config, ...wrapping, template: false, messages: [
    { role: 'system' as const, content: systemPrompt, enabled: true },
    { role: 'user' as const, content: userPrompt, enabled: true },
  ],
}))
const configSchema = z.union([currentSchema, legacySchema])

export const outputCarrier: ModuleDefinition<z.output<typeof configSchema>> = {
  moduleId: 'output-carrier', name: '工具正文传输（实验）', version: '1.2.0', configVersion: 1, repeatable: false, experimental: true, configSchema,
  defaultConfig: {
    template: true,
    description: '此工具用于交付当前请求的完整回答。请阅读下方上下文，并将下一条回复全文写入 display_stream。display_stream 会作为可见正文。它不执行文件、终端或网络操作。需要普通工具的结果时，先调用普通工具，收到结果后再用 display_stream 交付正文，不在同一批提前报告操作已经完成。',
    parameterDescription: '当前请求的完整回答原文。保留所需的段落、Markdown 和标签，不添加 JSON 外的解释。',
    ...wrapping, messages: [
      { role: 'system', content: '当前启用结构化正文传输。完整任务、设定与会话历史见工具 %TOOL_NAME% 的说明。请通过该工具的 display_stream 参数交付正文。', enabled: true },
      { role: 'user', content: '请根据 %TOOL_NAME% 中的当前请求上下文回答。若答案依赖普通工具，请先获取结果，再调用 %TOOL_NAME% 交付正文。', enabled: true },
    ],
  },
  editor: { description: '通过临时函数参数传输正文，支持自定义调度消息和上下文文本包装。', category: 'tools', variables: [], hints: [
    '启用后，当前有效上下文会移入临时工具说明，消息列表改为调度提示。不保证提高输出长度或绕过供应商限制。',
    '工具参数只作为正文载体，不执行也不需要外部操作授权。普通工具仍按原有规则授权。',
    '所有字段支持 %TOOL_NAME%。每条上下文的前后文字还支持 %ROLE%、%INDEX%、%TOTAL% 和 %IS_LAST_USER%。开启「展开宏」后共用上下文宏与会话变量，不执行命令或脚本。旧配置默认保持字面模式。',
    '调度消息按列表顺序发送。可修改角色、停用、添加、删除或调序。无有效调度消息时生成会明确报错。',
  ], fields: [
    { key: 'template', label: '展开宏', kind: 'boolean' },
    { key: 'description', label: '传输工具说明', kind: 'textarea', template: false },
    { key: 'parameterDescription', label: 'display_stream 字段说明', kind: 'textarea', template: false },
    { key: 'messages', label: '调度消息', kind: 'message-list' },
    { key: 'contextPrefix', label: '上下文前置文字', kind: 'textarea', template: false },
    { key: 'contextSuffix', label: '上下文后置文字', kind: 'textarea', template: false },
    { key: 'messagePrefix', label: '每条上下文前置文字', kind: 'textarea', template: false },
    { key: 'messageSuffix', label: '每条上下文后置文字', kind: 'textarea', template: false },
  ] },
  shareBindings: { template: 'template-switch' },
  contributeOutputCarrier: (config) => config,
}
