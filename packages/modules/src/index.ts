import type { ModuleRegistry } from '@chatsupi/core/modules'
import { instructions } from './instructions'
import { textReference } from './text-reference'
import { character } from './character'
import { userPersona } from './user-persona'
import { fileTools } from './file-tools'
import { webTools } from './web-tools'
export { instructions, textReference, character, userPersona, fileTools, webTools }

export function registerBuiltinModules(registry: ModuleRegistry, search: { readKey: (provider: 'tavily' | 'exa') => string; hasKey: (provider: 'tavily' | 'exa') => boolean }): void {
  registry.register(instructions)
  registry.register(textReference)
  registry.register(character)
  registry.register(userPersona)
  registry.register(fileTools)
  registry.register(webTools(search.readKey, search.hasKey))
}
