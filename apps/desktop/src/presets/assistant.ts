import { randomUUID } from 'node:crypto'
import type { AppPreset } from '@chatsupi/core/modules'

export const assistantPreset: AppPreset = {
  id: 'assistant', name: '基础助手',
  createInstances: () => [
    { instanceId: randomUUID(), moduleId: 'instructions', name: '回答规则', configVersion: 1, config: { text: '准确回答问题，必要时给出示例。' }, enabled: true },
    { instanceId: randomUUID(), moduleId: 'text-reference', name: '项目约定', configVersion: 1, config: { text: '' }, enabled: true },
  ],
}
