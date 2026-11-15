import type { VariableBinding } from '@chatsupi/core/chat-contracts'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { TemplatePreview } from './TemplatePreview'

export function ModuleForm({ descriptor, config, change, bindings, enabled }: {
  descriptor: ModuleDescriptor; config: Record<string, unknown>; change: (config: Record<string, unknown>) => void; bindings: VariableBinding[]; enabled: boolean
}) {
  return <>{descriptor.fields.map((field) => {
    const value = config[field.key]
    if (field.kind === 'boolean') return <label key={field.key} className="check-label mt-3"><input type="checkbox" checked={value === true} onChange={(event) => change({ ...config, [field.key]: event.target.checked })} />{field.label}</label>
    if (field.kind === 'select') return <label key={field.key} className="mt-3">{field.label}<select value={String(value)} onChange={(event) => change({ ...config, [field.key]: event.target.value })}>{field.options.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}</select></label>
    return <div key={field.key} className="mt-3"><label>{field.label}{field.kind === 'text'
      ? <input value={String(value)} maxLength={field.maxLength} onChange={(event) => change({ ...config, [field.key]: event.target.value })} />
      : <textarea value={String(value)} maxLength={field.maxLength} onChange={(event) => change({ ...config, [field.key]: event.target.value })} />}</label>
      {field.template && <TemplatePreview text={String(value)} enabled={true} participates={enabled} bindings={bindings} />}</div>
  })}{descriptor.hints.map((hint) => <p className="hint mt-3" key={hint}>{hint}</p>)}</>
}

export function assemblyBindings(items: { id: string; moduleId: string; name: string; config: Record<string, unknown>; enabled: boolean }[], modules: ModuleDescriptor[], persona?: { name: string }): VariableBinding[] {
  return items.flatMap((item) => (modules.find((module) => module.moduleId === item.moduleId)?.variables ?? []).map((variable) => {
    const value = variable.source.kind === 'persona-name' ? persona?.name ?? '' : String(item.config[variable.source.field])
    return { name: variable.name, instanceId: item.id, moduleId: item.moduleId, label: item.name, defaultValue: value, value, overridden: false,
      active: item.enabled && (variable.source.kind !== 'persona-name' || !!persona) }
  }))
}
