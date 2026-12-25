import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'

export interface ModuleSettingsProps {
  createDrawingPreset?: boolean
  state: ChatState; config: GlobalConfiguration; change: (config: GlobalConfiguration) => void
  save: (command: ChatCommand) => Promise<void>
  act: (action: () => Promise<void>, notice?: string) => Promise<void>
  markDirty: (dirty: boolean) => void
}
