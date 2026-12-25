import { capabilityModule, contextText, instructionText, moduleTemplate, referenceText } from '@chatsupi/modules'

export function instruction(name: string, text: string) {
  return moduleTemplate(contextText, name, { ...instructionText, text })
}

export function reference(name: string) {
  return moduleTemplate(contextText, name, { ...referenceText })
}

export function notebook(scope: 'entity_memory' | 'session_memory', name: string, guidance: string) {
  const book = capabilityModule(scope)
  return { ...book, name, config: { ...structuredClone(book.config), guidance } }
}
