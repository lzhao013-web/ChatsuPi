import type { ComponentType } from 'react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import type { ModuleGlobalSettings } from '@chatsupi/core/preset-contracts'
import { ImagePresetSettings } from './ImagePresetSettings'
import { NetworkSettings } from './NetworkSettings'
import { SpeechServiceSettings } from './SpeechServiceSettings'
import { CharacterSettings } from './CharacterSettings'
import { PersonaSettings } from './PersonaSettings'
import { WorldBookSettings } from './WorldBookSettings'
import { StatusPanelSettings } from './StatusPanelSettings'

export interface ModuleSettingsProps {
  state: ChatState; config: GlobalConfiguration; change: (config: GlobalConfiguration) => void
  save: (command: ChatCommand) => Promise<void>
  act: (action: () => Promise<void>, notice?: string) => Promise<void>
  markDirty: (dirty: boolean) => void
}

const editors: Record<string, ComponentType<ModuleSettingsProps>> = {
  'image-presets': ImagePresetSettings,
  'search-credentials': NetworkSettings,
  'speech-service': SpeechServiceSettings,
  'user-personas': PersonaSettings,
  'character-profiles': CharacterSettings,
  'world-books': WorldBookSettings,
  'status-panels': StatusPanelSettings,
}

export function ModuleSettings({ definition, ...props }: ModuleSettingsProps & { definition: ModuleGlobalSettings }) {
  const Editor = editors[definition.editor]
  return Editor ? <Editor {...props} /> : <p className="error-box" role="alert">此模块的全局设置编辑器不可用：{definition.editor}</p>
}
