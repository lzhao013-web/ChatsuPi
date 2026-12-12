import type { ImageContent } from '@earendil-works/pi-ai'
import type { SelectTokenCounter } from '../context/token-count'
import type { ChatEvent } from '../contracts/chat'
import type { ModelSettings, ProviderSettings } from '../contracts/model'
import type { ModuleRegistry } from '../modules/registry'
import type { GlobalPreset, ModuleTemplate } from '../contracts/presets'
import type { ExecuteInput } from '../pi/execute'
import type { GlobalConnection } from '../contracts/configuration'
import type { SearchProvider } from '../contracts/tools'
import type { ConfigFiles } from '../storage/config-files'

export type PrepareModel = (settings: ModelSettings, connection: GlobalConnection, sessionId: string) => Pick<ExecuteInput, 'model' | 'streamFn' | 'options' | 'onFailure' | 'diagnosticKey'>

export interface ChatDependencies {
  registry: ModuleRegistry; presets: GlobalPreset[]; guideModules: () => ModuleTemplate[]; configs: ConfigFiles
  catalog: { id: string; name: string }[]; prepare: PrepareModel
  validateModel: (settings: ModelSettings) => void
  reportedImageInput?: (connectionId: string, modelId: string) => boolean | null | undefined
  readMessageImage: (id: string) => ImageContent
  restoreEntityImages: (images: Record<string, string>) => void
  fetchImage?: (url: string, signal?: AbortSignal, onProgress?: (loaded: number, total: number | null) => void) => Promise<string>
  selectTokenCounter?: SelectTokenCounter
  credentials: { has: (provider: ProviderSettings, connectionId: string) => boolean; save: (provider: ProviderSettings, key: string, connectionId: string) => void }
  searchCredentials: { has: (provider: SearchProvider) => boolean; save: (provider: SearchProvider, key: string) => void }
  emit: (event: ChatEvent) => void; onFatal: () => void
}
