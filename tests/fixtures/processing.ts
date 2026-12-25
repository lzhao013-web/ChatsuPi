import { randomUUID } from 'node:crypto'
import type { EntityFile } from '@chatsupi/core/exchange'
import type { ProcessingFlow, ProcessingStep } from '@chatsupi/core/processing'

export function testFlow(): ProcessingFlow {
  const brief = randomUUID(), review = randomUUID()
  const base: ProcessingStep = {
    instruction: '', model: null, privateText: '', triggers: ['send', 'generate', 'regenerate', 'continue', 'retry'],
    condition: null, user: true, history: 0, modules: [], raw: false, draft: false, fields: [], outputs: [],
  }
  return {
    before: [{ id: brief, name: '编前提要', enabled: true, step: {
      ...base, instruction: '生成编前提要和核对项。', history: 6,
      fields: [{ source: { $instance: review }, key: '待确认', previous: true }],
      outputs: [{ key: '编前提要', type: 'text', to: 'system', retain: false }, { key: '核对项', type: 'list', to: 'field', retain: false }],
    } }],
    after: [{ id: review, name: '校对台', enabled: true, step: {
      ...base, instruction: '逐项对照用户素材、核对项与模型原答。判断是否需修订。', history: 4, raw: true,
      fields: [{ source: { $instance: brief }, key: '核对项', previous: false }],
      outputs: [
        { key: '需修订', type: 'boolean', to: 'field', retain: false },
        { key: '修改意见', type: 'text', to: 'field', retain: false },
        { key: '校对札记', type: 'text', to: 'display', retain: false },
        { key: '待确认', type: 'list', to: 'field', retain: true },
      ],
    } }, { id: randomUUID(), name: '定稿', enabled: true, step: {
      ...base, instruction: '按修改意见定稿。', draft: true,
      condition: { source: { $instance: review }, key: '需修订', previous: false },
      fields: [{ source: { $instance: review }, key: '修改意见', previous: false }],
      outputs: [{ key: '定稿', type: 'text', to: 'draft', retain: false }],
    } }],
  }
}

export function processingFile(): EntityFile {
  return { format: 'chatsupi.entity', version: 1, content: {
    name: '流程测试', replyDisplayMode: 'compact', images: {}, modules: [
      { templateId: randomUUID(), moduleId: 'context-text', configVersion: 1, name: '回答规则', enabled: true,
        config: { text: '根据输入写通知。', template: false, role: 'system', position: 'end', depth: 0 } },
      { templateId: randomUUID(), moduleId: 'processing-flow', configVersion: 1, name: '处理流程', enabled: true, config: { flow: testFlow() } },
    ],
  } }
}
