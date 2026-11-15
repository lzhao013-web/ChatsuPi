import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const configSchema = z.object({ text: z.string().max(64_000) }).strict()
export const instructions: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'instructions', name: '通用指令', version: '1.1.0', configVersion: 1, repeatable: true, configSchema,
  contributeContext: (config) => [{ contributionId: 'body', name: '指令正文', text: config.text, template: true, mode: { kind: 'system' } }],
}
