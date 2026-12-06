import type { ModuleDefinition } from '@chatsupi/core/modules'
import { speechConfigVersion, speechModuleConfig, speechModuleId, type SpeechModuleConfig } from '@chatsupi/core/speech'

export const characterSpeech: ModuleDefinition<SpeechModuleConfig> = {
  moduleId: speechModuleId, name: '角色语音', version: '1.1.0', configVersion: speechConfigVersion, repeatable: false,
  configSchema: speechModuleConfig, defaultConfig: { voiceId: null, primaryAliases: '', speakers: [] },
  globalSettings: { editor: 'speech-service', label: '语音合成', description: '选择语音服务，管理角色音色。', saveMode: 'global' },
  publishContent: config => [{ key: 'aliases', label: '主音色别名', kind: 'text', value: config.primaryAliases }],
  editor: {
    category: 'content', description: '用所选音色朗读角色台词。', variables: [],
    hints: ['云端音色按服务选用。本地克隆使用参考录音和逐字稿，请只导入有权克隆的声音。'],
    fields: [
      { key: 'voiceId', kind: 'speech-voice', label: '主音色' },
      { key: 'primaryAliases', kind: 'text', label: '主音色别名（可选）', maxLength: 240, template: false },
      { key: 'speakers', kind: 'speech-cast', label: '其他说话人' },
    ],
  },
}
