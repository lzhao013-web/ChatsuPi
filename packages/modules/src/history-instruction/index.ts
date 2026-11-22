import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const configSchema = z.object({
  text: z.string(), role: z.enum(['user', 'assistant']), position: z.enum(['start', 'end', 'depth']), depth: z.number().int().nonnegative(),
}).strict()

export const historyInstruction: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'history-instruction', name: '历史内指令', version: '1.0.0', configVersion: 1, repeatable: true, configSchema,
  defaultConfig: { text: '', role: 'user', position: 'end', depth: 4 },
  editor: { description: '以用户或助手角色在对话指定位置注入指令。', category: 'content', hints: [], variables: [], fields: [
    { key: 'text', label: '指令正文', kind: 'textarea', template: true },
    { key: 'role', label: '消息角色', kind: 'select', options: [{ value: 'user', label: '用户' }, { value: 'assistant', label: '助手' }] },
    { key: 'position', label: '注入位置', kind: 'select', options: [
      { value: 'start', label: '历史之前' }, { value: 'end', label: '历史之后' }, { value: 'depth', label: '按历史深度' },
    ] },
    { key: 'depth', label: '注入深度（仅按深度时生效）', kind: 'number', min: 0 },
  ] },
  contributeContext: ({ text, role, position, depth }) => [{
    contributionId: 'body', name: '指令正文', text, template: true,
    mode: { kind: 'history', role, position: position === 'depth' ? { kind: 'depth', depth } : position },
  }],
}
