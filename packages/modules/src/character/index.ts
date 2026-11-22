import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const configSchema = z.object({
  name: z.string().max(120), description: z.string(), personality: z.string(),
  background: z.string(), opening: z.string(),
  alternateOpenings: z.array(z.string()).max(20).optional(),
}).strict()
export const character: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'character', name: '角色设定', version: '1.0.0', configVersion: 1, repeatable: false, configSchema,
  defaultConfig: { name: '林', description: '', personality: '', background: '', opening: '', alternateOpenings: [] },
  editor: { description: '提供角色指令、角色名称和可选开场白。', category: 'content',
    hints: ['开场白仅在新建会话时写入，不请求模型。留空则不插入，修改模板不会改写已有消息。配置多个开场白时，可在新会话发送前切换。'],
    variables: [{ name: 'char', source: { kind: 'config', field: 'name' } }], fields: [
      { key: 'name', label: '角色名称', kind: 'text', maxLength: 120, template: false },
      { key: 'description', label: '身份与人设', kind: 'textarea', template: true },
      { key: 'personality', label: '性格', kind: 'textarea', template: true },
      { key: 'background', label: '角色背景', kind: 'textarea', template: true },
      { key: 'opening', label: '开场白（可留空）', kind: 'textarea', template: 'initial-message' },
      { key: 'alternateOpenings', label: '备选开场白（可选）', kind: 'textarea-list', itemLabel: '备选开场白', addLabel: '添加备选开场白', maxItems: 20, template: 'initial-message' },
    ] },
  contributeContext: (config) => [{ contributionId: 'body', name: '角色指令', characterDefinition: true, template: true, mode: { kind: 'system' },
    text: ['角色名称：{{char}}', config.description && `身份与人设：${config.description}`, config.personality && `性格：${config.personality}`, config.background && `角色背景：${config.background}`].filter(Boolean).join('\n') }],
  contributeVariables: (config) => [{ name: 'char', value: config.name }],
  contributeInitialMessages: (config) => {
    const alternatives = [config.opening, ...(config.alternateOpenings ?? [])]
      .map((text, index) => ({ id: index === 0 ? 'opening' : `alt-${index}`, text, template: true }))
      .filter((item) => item.text.trim().length > 0)
    if (alternatives.length <= 1) {
      return [{ initialMessageId: 'opening', role: 'assistant', text: alternatives[0]?.text ?? config.opening, template: true }]
    }
    return [{ initialMessageId: 'opening', role: 'assistant', text: alternatives[0].text, template: true, alternatives }]
  },
}
