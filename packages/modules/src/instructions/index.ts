import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const configSchema = z.object({ text: z.string() }).strict()
export const instructions: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'instructions', name: '通用指令', version: '1.1.0', configVersion: 1, repeatable: true, configSchema,
  defaultConfig: { text: '' }, editor: { description: '设定回答规则，可装配多份。', category: 'content', hints: [], variables: [],
    fields: [{ key: 'text', label: '指令正文', kind: 'textarea', template: true }] },
  contributeContext: (config) => [{ contributionId: 'body', name: '指令正文', text: config.text, template: true, mode: { kind: 'system' } }],
}
