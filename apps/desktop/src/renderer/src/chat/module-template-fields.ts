import type { ModuleField } from '@chatsupi/core/preset-contracts'

export function effectiveTemplate(mode: boolean | 'initial-message' | { field: string }, config: Record<string, unknown>) {
  return typeof mode === 'object' ? config[mode.field] === true : mode
}

export function templateFields(fields: ModuleField[], config: Record<string, unknown>) {
  return fields.flatMap((field) => {
    if ((field.kind !== 'text' && field.kind !== 'textarea' && field.kind !== 'textarea-list') || !effectiveTemplate(field.template, config)) return []
    const value = config[field.key]
    const values = field.kind === 'textarea-list' ? (Array.isArray(value) ? value : []) : [value]
    return values.flatMap((text: unknown, index: number) => typeof text === 'string' && text.trim()
      ? [{ key: field.kind === 'textarea-list' ? `${field.key}:${index}` : field.key, text, initial: field.template === 'initial-message' }]
      : [])
  })
}
