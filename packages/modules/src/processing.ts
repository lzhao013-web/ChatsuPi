import type { ModuleDefinition } from '@chatsupi/core/modules'
import { contentRefKey, contentValueSchema } from '@chatsupi/core/entity-content'
import { configSchemaFor, type ProcessingStage, type ProcessingStep } from '@chatsupi/core/processing'

export function processingModule(stage: ProcessingStage): ModuleDefinition<{ step: ProcessingStep }> {
  const before = stage === 'before'
  return { moduleId: before ? 'before-generation' : 'after-response', name: before ? '发送前处理' : '应答后处理', version: '1.0.0', configVersion: 1, repeatable: true,
    defaultConfig: { step: { instruction: before ? '根据输入整理本轮需要遵守的要求，不补写事实。' : '提炼正文的要点，不引入新事实。',
      privateText: '', model: null, triggers: ['send', 'generate', 'regenerate', 'continue', 'retry'], condition: null,
      user: true, history: 4, modules: [], raw: !before, draft: false, fields: [], outputs: [{ key: before ? '要求' : '要点', type: 'text', to: before ? 'system' : 'display', retain: false }] } },
    shareBindings: { step: 'processor' },
    configSchema: configSchemaFor(stage), editor: { description: before ? '选择材料，用模型整理、替换本轮输入，或只向后续步骤传递字段。' : '核对、修订应答，或为这个回复版本生成附文和字段。', category: 'content', variables: [], hints: [], fields: [{ key: 'step', label: '处理步骤', kind: 'processor', stage }] },
    publishContent: ({ step }, scope, instanceId) => before ? [] : step.outputs.filter(f => f.publish).map(field => {
      const meta = { key: field.key, label: field.key, kind: field.type }
      const value = scope.publicField?.(instanceId, field.key)
      const parsed = contentValueSchema.safeParse({ kind: field.type, value })
      return parsed.success ? { ...meta, ...parsed.data } : { ...meta, issue: value === undefined ? '当前回复版本尚未公开此字段' : '字段类型已改变' }
    }),
    contributeProcessor: ({ step }, { content }) => {
      if (!step.contentInputs?.length) return { stage, step }
      if (!content) throw new Error('处理步骤的公开内容须在实体作用域中读取')
      const labels = new Map(content.list().map(item => [contentRefKey(item.ref), item.label]))
      return { stage, step, sources: step.contentInputs.map(ref => ({ label: labels.get(contentRefKey(ref)) ?? ref.key, result: content.read(ref) })) }
    },
  }
}
