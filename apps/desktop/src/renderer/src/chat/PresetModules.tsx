import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Ellipsis, Plus, Trash2 } from 'lucide-react'
import { renderTemplate, templateReferences } from '@chatsupi/core/templates'
import type { ModuleDescriptor, ModuleTemplate } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { incompatibleModuleMessage, ModuleOrderActions, moveModule } from './ModuleAssembly'
import { assemblyBindings, ModuleForm, ModuleItemForm, type PresetFieldPreview } from './ModuleForms'

function describeModules(items: ModuleTemplate[], modules: ModuleDescriptor[], persona?: { name: string }) {
  const entries = items.map((item) => {
    const descriptor = modules.find((module) => module.moduleId === item.moduleId)
    return { item, descriptor, compatible: descriptor?.configVersion === item.configVersion ? descriptor : undefined }
  })
  const providers = entries.flatMap(({ compatible, item }) => compatible && item.enabled ? [{ descriptor: compatible, item }] : [])
  const providerItems = providers.map(({ item }) => ({ ...item, id: item.templateId }))
  const personaVariables = providers.flatMap(({ descriptor }) => descriptor.variables.filter((variable) => variable.source.kind === 'persona-name').map((variable) => variable.name))
  const bindings = assemblyBindings(providerItems, modules, persona)
  const hasPreviewPersona = !!persona?.name.trim()
  // 仅用于判断缺少人设以外还有没有绑定错误，不展示假名称展开的正文。
  const checkBindings = hasPreviewPersona ? bindings : assemblyBindings(providerItems, modules, { name: '用户人设名称' })
  const rows = entries.map((entry) => {
    const { item, compatible } = entry
    const previews = new Map<string, PresetFieldPreview>()
    let hasError = false, needsPersonaAtCreation = false
    if (item.enabled && compatible) for (const field of compatible.fields) {
      if (field.kind !== 'text' && field.kind !== 'textarea' || !field.template) continue
      const text = item.config[field.key]
      if (typeof text !== 'string' || !text.trim()) continue
      try {
        const names = templateReferences(text)
        const needsPersona = personaVariables.some((name) => names.has(name))
        const requirement = needsPersona ? field.template === 'initial-message' ? 'initial-message' : 'context' : null
        const expanded = renderTemplate(text, checkBindings)
        previews.set(field.key, { kind: 'ready', requirement, expanded: needsPersona && !hasPreviewPersona ? null : expanded })
        if (requirement === 'initial-message') needsPersonaAtCreation = true
      } catch (error) {
        if (!(error instanceof Error)) throw error
        previews.set(field.key, { kind: 'error', message: error.message })
        hasError = true
      }
    }
    return { ...entry, previews, hasError, needsPersonaAtCreation }
  })
  return { rows, bindings }
}

export function PresetModules({ items, modules, persona, change, selectedId, select, openCatalog }: {
  items: ModuleTemplate[]; modules: ModuleDescriptor[]; persona?: { name: string }; change: (items: ModuleTemplate[]) => void
  selectedId: string | null; select: (id: string | null) => void; openCatalog: (trigger: HTMLButtonElement) => void
}) {
  const [ordering, setOrdering] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null), configHeading = useRef<HTMLHeadingElement>(null)
  const lastSelectedId = useRef(selectedId)
  const panelId = useId(), headingId = useId(), actionsId = useId()
  const { rows, bindings } = describeModules(items, modules, persona)
  const selected = rows.find(({ item }) => item.templateId === selectedId)
  const update = (patch: Partial<ModuleTemplate>) => change(items.map((item) => item.templateId === selectedId ? { ...item, ...patch } : item))
  const totals = new Map<string, number>(), occurrences = new Map<string, number>()
  for (const { name } of items) totals.set(name, (totals.get(name) ?? 0) + 1)

  useLayoutEffect(() => {
    if (lastSelectedId.current === selectedId) return
    lastSelectedId.current = selectedId
    if (selectedId) configHeading.current?.focus()
    else addButton.current?.focus()
  }, [selectedId])

  const remove = (id: string) => {
    const index = items.findIndex((item) => item.templateId === id)
    const next = items[index + 1] ?? items[index - 1]
    change(items.filter((item) => item.templateId !== id))
    select(next?.templateId ?? null)
    if (items.length <= 2) setOrdering(false)
  }
  return <section className="preset-modules" aria-label="模块装配">
    <div className="preset-module-toolbar">
      <h3>已装配模块 <span>{items.length}</span></h3>
      <div>
        {items.length > 1 && <Button type="button" className="secondary-button preset-quiet-button" onClick={() => setOrdering(!ordering)}>{ordering ? '完成调序' : '调整顺序'}</Button>}
        <Button type="button" ref={addButton} className="secondary-button" onClick={(event) => openCatalog(event.currentTarget)}>
          <Plus size={15} aria-hidden="true" />添加模块
        </Button>
      </div>
    </div>
    {items.length === 0 ? <div className="preset-module-empty">
      <p>还没有装配模块</p>
      <p className="hint">可添加指令、资料或工具，也可以保存空白预设。</p>
    </div> : <div className="preset-module-workspace">
      <nav className="preset-module-sidebar" aria-label="已装配模块">
        <ul className="preset-module-list">
          {rows.map(({ item, descriptor, compatible, hasError, needsPersonaAtCreation }, index) => {
            const statusId = `${panelId}-${item.templateId}`
            const occurrence = (occurrences.get(item.name) ?? 0) + 1
            occurrences.set(item.name, occurrence)
            const duplicate = totals.get(item.name)! > 1
            const label = duplicate ? `${item.name} #${occurrence}` : item.name
            const status = [!item.enabled && '已停用', !compatible && (descriptor ? '配置版本不兼容' : '模块不可用'),
              hasError && '模板有问题', needsPersonaAtCreation && '创建时需要用户人设'].filter(Boolean).join(' · ')
            return <li key={item.templateId} data-testid="module-instance" className="preset-module-row">
              <button type="button" className="preset-module-select" aria-current={selectedId === item.templateId ? 'true' : undefined} aria-controls={panelId}
                aria-label={`配置${label}`} aria-describedby={status ? statusId : undefined} title={label} onClick={() => {
                  if (selectedId === item.templateId) configHeading.current?.focus()
                  else select(item.templateId)
                }}>
                <span className="preset-module-label"><strong>{item.name}</strong>{duplicate && <small>#{occurrence}</small>}</span>
                {status && <span id={statusId} className={`preset-module-status ${!compatible || hasError ? 'is-error' : needsPersonaAtCreation ? 'is-warning' : ''}`}>{status}</span>}
              </button>
              {ordering && <div className="preset-module-order">
                <ModuleOrderActions index={index} count={items.length} name={label} move={(offset) => change(moveModule(items, index, offset))} />
              </div>}
            </li>
          })}
        </ul>
      </nav>
      {selected && <section key={selected.item.templateId} id={panelId} aria-labelledby={headingId} className="preset-module-config">
        <div className="preset-module-config-header">
          <h4 id={headingId} tabIndex={-1} ref={configHeading}>配置：{selected.item.name}</h4>
          <button type="button" className="icon-button" aria-label="模块操作" title="模块操作" popoverTarget={actionsId}><Ellipsis size={18} aria-hidden="true" /></button>
          <div id={actionsId} className="preset-module-actions" popover="auto" onToggle={(event) => {
            if (event.newState === 'open') event.currentTarget.querySelector('button')?.focus()
          }}>
            <button type="button" className="danger-button" onClick={() => remove(selected.item.templateId)}><Trash2 size={15} aria-hidden="true" />移除实例</button>
          </div>
        </div>
        <ModuleItemForm item={selected.item} change={update}>
          {selected.compatible ? <ModuleForm descriptor={selected.compatible} config={selected.item.config} change={(config) => update({ config })} bindings={bindings} enabled={selected.item.enabled} presetPreviews={selected.previews} /> : <>
            <p className="error-box mt-3">{incompatibleModuleMessage(selected.descriptor)}</p><pre>{JSON.stringify(selected.item.config, null, 2)}</pre>
          </>}
        </ModuleItemForm>
        {selected.previews.size > 0 && <p className="hint mt-3">模板预览使用全局默认用户人设。实际展开以会话选择及覆盖为准。</p>}
      </section>}
    </div>}
  </section>
}

