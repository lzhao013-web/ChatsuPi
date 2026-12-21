import type { ComponentType } from 'react'
import type { ModuleSettingsProps } from './module-settings-props'
import type { ModuleGlobalSettings } from '@chatsupi/core/preset-contracts'
import { ImagePresetSettings } from './ImagePresetSettings'
import { NetworkSettings } from './NetworkSettings'
import { SpeechServiceSettings } from './SpeechServiceSettings'
import { CharacterSettings } from './CharacterSettings'
import { RandomSourceSettings } from './RandomSourceSettings'
import { PersonaSettings } from './PersonaSettings'
import { WorldBookSettings } from './WorldBookSettings'
import { StatusPanelSettings } from './StatusPanelSettings'

const editors: Record<string, ComponentType<ModuleSettingsProps>> = {
  'image-presets': ImagePresetSettings,
  'search-credentials': NetworkSettings,
  'speech-service': SpeechServiceSettings,
  'user-personas': PersonaSettings,
  'character-profiles': CharacterSettings,
  'random-sources': RandomSourceSettings,
  'world-books': WorldBookSettings,
  'status-panels': StatusPanelSettings,
}

export function ModuleSettings({ definition, ...props }: ModuleSettingsProps & { definition: ModuleGlobalSettings }) {
  const Editor = editors[definition.editor]
  return Editor ? <Editor {...props} /> : <p className="error-box" role="alert">此模块的全局设置编辑器不可用：{definition.editor}</p>
}
