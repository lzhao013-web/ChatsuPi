import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const configSchema = z.object({ text: z.string().max(64_000) }).strict()
export const textReference: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'text-reference', name: '文本资料', version: '1.0.0', configVersion: 1, repeatable: true, configSchema,
  defaultConfig: { text: '' }, editor: { description: '提供参考资料，默认作为普通文本注入历史。', category: 'content', hints: [], variables: [],
    fields: [{ key: 'text', label: '资料正文', kind: 'textarea', maxLength: 64_000, template: false }] },
  contributeContext: (config) => [{ contributionId: 'body', name: '资料正文', text: config.text, template: false, mode: { kind: 'history', position: 'start', role: 'user' } }],
}
