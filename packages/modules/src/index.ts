export { sessionSettingActions, type SettingsAccess, type SettingsEdit, type SettingsRead, type SettingsScope } from './settings-tools'
import { configurationTools, type ConfigurationActions } from './configuration-tools'
export { configurationToolDescriptor } from './configuration-tools'
export { capabilityModule, moduleTemplate } from './configuration-changes'
import { sceneMemberManagement } from './scene-member-tools'
import type { ModuleRegistry } from '@chatsupi/core/modules'
import { illustration, type DrawTool } from './illustration'
import { memory } from './memory'
import { dataTable } from './data-table'
import { statusPanel } from './status-panel'
import { dice } from './dice'
export { dice }
import { visualLink } from './visual-link'
import { characterSpeech, type SynthesizeSpeech } from './character-speech'
import { contextText } from './context-text'
export { contextText, instructionText, referenceText, migrateContextText } from './context-text'
import { outputCarrier } from './output-carrier'
import { processingModule } from './processing'
import { regexProcessing } from './regex'
import { character } from './character'
import { userPersona } from './user-persona'
import { fileTools } from './file-tools'
import { commandLine } from './command-line'
import { webTools } from './web-tools'
import { worldBooks } from './world-books'
export { worldBooks, importSillyTavernWorldBook } from './world-books'
export { importSillyTavernPreset } from './sillytavern-preset'
export { character, userPersona, fileTools, webTools }
export { webToolDescriptor } from './web-tools'
export { publicDownload, publicUrl, type DownloadInput, type DownloadOutput, type HttpDownload } from './web-tools/http'

export function registerBuiltinModules(registry: ModuleRegistry, search: { readKey: (provider: 'tavily' | 'exa') => string; hasKey: (provider: 'tavily' | 'exa') => boolean }, draw?: DrawTool, configuration?: ConfigurationActions, synthesizeSpeech?: SynthesizeSpeech): void {
  if (configuration) {
    registry.register(configurationTools(configuration))
    registry.register(sceneMemberManagement(configuration))
  }
  registry.register(contextText)
  registry.register(memory)
  registry.register(dataTable)
  registry.register(dice)
  registry.register(statusPanel)
  registry.register(visualLink)
  registry.register(worldBooks)
  registry.register(character)
  registry.register(characterSpeech(synthesizeSpeech))
  registry.register(userPersona)
  registry.register(fileTools)
  registry.register(commandLine)
  registry.register(webTools(search.readKey, search.hasKey))
  if (draw) registry.register(illustration(draw))
  registry.register(outputCarrier)
  registry.register(regexProcessing)
  registry.register(processingModule)
}
