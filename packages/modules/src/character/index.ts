import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const configSchema = z.object({
  name: z.string().max(120), description: z.string().max(16_000), personality: z.string().max(16_000),
  background: z.string().max(16_000), opening: z.string().max(16_000),
}).strict()
export const character: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'character', name: '角色设定', version: '1.0.0', configVersion: 1, repeatable: false, configSchema,
  contributeContext: (config) => [{ contributionId: 'body', name: '角色指令', template: true, mode: { kind: 'system' },
    text: ['角色名称：{{char}}', config.description && `身份与人设：${config.description}`, config.personality && `性格：${config.personality}`, config.background && `角色背景：${config.background}`].filter(Boolean).join('\n') }],
  contributeVariables: (config) => [{ name: 'char', value: config.name }],
  contributeInitialMessages: (config) => [{ initialMessageId: 'opening', role: 'assistant', text: config.opening, template: true }],
}
