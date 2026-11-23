import { contextText, instructionText, referenceText } from '@chatsupi/modules'
import type { GlobalPreset } from '@chatsupi/core/preset-contracts'

export const assistantPreset: GlobalPreset = {
  id: 'assistant', name: '基础助手', description: '一份回答规则和一份参考资料，可继续增删模块。', revision: 1,
  modules: [
    { templateId: '9ba9be3c-3010-4c00-8500-000000000001', moduleId: contextText.moduleId, name: '回答规则', configVersion: 1, config: { ...instructionText, text: '准确回答问题，必要时给出示例。' }, enabled: true },
    { templateId: '9ba9be3c-3010-4c00-8500-000000000002', moduleId: contextText.moduleId, name: '项目约定', configVersion: 1, config: { ...referenceText }, enabled: true },
  ],
}
