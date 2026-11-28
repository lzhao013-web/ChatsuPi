import type { ModuleDefinition } from '@chatsupi/core/modules'
import { speechConfigVersion, speechModuleConfig, speechModuleId, type SpeechModuleConfig } from '@chatsupi/core/speech'

export const characterSpeech: ModuleDefinition<SpeechModuleConfig> = {
  moduleId: speechModuleId, name: '角色语音', version: '1.1.0', configVersion: speechConfigVersion, repeatable: false,
  configSchema: speechModuleConfig, defaultConfig: { voiceId: null, primaryAliases: '', speakers: [] },
  globalSettings: { editor: 'speech-service', label: '语音合成', description: '设置角色语音共用的 audio.cpp 服务。', saveMode: 'global' },
  editor: {
    category: 'content', description: '用参考音频的音色朗读台词。', variables: [],
    hints: ['只使用你有权克隆的音色。合成时，参考音频、逐字稿和本次台词将发送到全局设置中的语音服务。'],
    fields: [
      { key: 'voiceId', kind: 'speech-voice', label: '主音色' },
      { key: 'primaryAliases', kind: 'text', label: '主音色别名（可选）', maxLength: 240, template: false },
      { key: 'speakers', kind: 'speech-cast', label: '其他说话人' },
    ],
  },
}
