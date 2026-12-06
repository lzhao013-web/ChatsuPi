import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const configSchema = z.object({ relationship: z.string() }).strict()
export const userPersona: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'user-persona', name: '用户人设', version: '2.0.0', configVersion: 2, repeatable: false, configSchema,
  globalSettings: { editor: 'user-personas', label: '用户人设', description: '管理可供所有会话选择的人设，以及新会话的默认选择。', saveMode: 'global' },
  defaultConfig: { relationship: '' }, editor: { description: '使用会话选择的全局用户人设。', category: 'content',
    hints: ['人设库在“全局设置 → 模块 → 用户人设”中维护，由会话选择。此处只配置实体关系说明。'],
    variables: [{ name: 'user', source: { kind: 'persona-name' } }],
    fields: [{ key: 'relationship', label: '此实体的关系说明', kind: 'textarea', template: true }] },
  publishContent: () => [{ key: 'name', label: '用户称呼', kind: 'text', variable: 'user' }, { key: 'body', label: '用户身份说明', kind: 'text', contribution: 'body' }],
  contributeContext: (config, scope) => [{ contributionId: 'body', name: '用户身份说明', template: true, mode: { kind: 'system' },
    text: scope.userPersona ? ['用户称呼：{{user}}', scope.userPersona.description && `身份与背景：${scope.userPersona.description}`, config.relationship && `关系说明：${config.relationship}`].filter(Boolean).join('\n') : '' }],
  contributeVariables: (_config, scope) => scope.userPersona ? [{ name: 'user', value: scope.userPersona.name }] : [],
}
