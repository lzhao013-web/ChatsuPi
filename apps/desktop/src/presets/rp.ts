import { contextText, instructionText, referenceText } from '@chatsupi/modules'
import type { GlobalPreset } from '@chatsupi/core/preset-contracts'

export const rpPreset: GlobalPreset = {
  id: 'rp', name: '1v1 RP', description: '角色、人设、表达规则和背景，带一次性开场白。创建首个会话前请选择用户人设。', revision: 1,
  modules: [
    { templateId: '9ba9be3c-3010-4c00-8500-000000000003', moduleId: 'character', name: '角色设定', configVersion: 1, enabled: true,
      config: { name: '林', description: '一位细心的旅行者。', personality: '寡言、友善。', background: '', opening: '{{char}}抬起头：“{{user}}，你来了。”' } },
    { templateId: '9ba9be3c-3010-4c00-8500-000000000004', moduleId: 'user-persona', name: '用户人设', configVersion: 2, enabled: true,
      config: { relationship: '与 {{char}} 一起旅行。' } },
    { templateId: '9ba9be3c-3010-4c00-8500-000000000005', moduleId: contextText.moduleId, name: '表达规则', configVersion: 1, enabled: true,
      config: { ...instructionText, text: '以 {{char}} 的身份与 {{user}} 进行一对一对话。使用简洁口语，可以描写动作。每次只回答一次。' } },
    { templateId: '9ba9be3c-3010-4c00-8500-000000000006', moduleId: contextText.moduleId, name: '对话背景', configVersion: 1, enabled: true, config: { ...referenceText } },
  ],
}
