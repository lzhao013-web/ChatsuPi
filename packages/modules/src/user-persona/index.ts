import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const configSchema = z.object({ name: z.string().max(120), description: z.string().max(16_000), relationship: z.string().max(16_000) }).strict()
export const userPersona: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'user-persona', name: '用户人设', version: '1.0.0', configVersion: 1, repeatable: false, configSchema,
  contributeContext: (config) => [{ contributionId: 'body', name: '用户身份说明', template: true, mode: { kind: 'system' },
    text: ['用户称呼：{{user}}', config.description && `身份与背景：${config.description}`, config.relationship && `关系说明：${config.relationship}`].filter(Boolean).join('\n') }],
  contributeVariables: (config) => [{ name: 'user', value: config.name }],
}
