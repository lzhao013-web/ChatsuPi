import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Ellipsis, Plus, Search, Trash2 } from 'lucide-react'
import { renderTemplate, templateReferences } from '@chatsupi/core/templates'
import type { WorldBook } from '@chatsupi/core/world-books'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { assemblyBindings, ModuleForm, ModuleItemForm, type ModuleFieldPreview } from './ModuleForms'

export type ModuleEntryItem = {
  moduleId: string
  name: string
  configVersion: number
  config: Record<string, unknown>
  enabled: boolean
}

export function ModuleOrderActions({ index, count, name, move }: {
  index: number; count: number; name: string; move: (offset: number) => void
}) {
  return <>
    <button type="button" className="icon-button" aria-label="上移实例" title={`上移${name}`} disabled={index === 0} onClick={() => move(-1)}><ArrowUp size={16} aria-hidden="true" /></button>
    <button type="button" className="icon-button" aria-label="下移实例" title={`下移${name}`} disabled={index === count - 1} onClick={() => move(1)}><ArrowDown size={16} aria-hidden="true" /></button>
  </>
}

export function moveModule<T>(items: T[], index: number, offset: number): T[] {
  const next = [...items]
  ;[next[index], next[index + offset]] = [next[index + offset], next[index]]
  return next
}

export function incompatibleModuleMessage(descriptor?: ModuleDescriptor): string {
  return `${descriptor ? '模块配置版本不兼容' : '模块不可用'}，原始配置已保留，请修正或移除此条目后保存。`
}

function describeModules<T extends ModuleEntryItem>(
  items: T[],
  identity: (item: T) => string,
  modules: ModuleDescriptor[],
  persona?: { name: string },
) {
  const entries = items.map((item) => {
    const id = identity(item)
    const descriptor = modules.find((module) => module.moduleId === item.moduleId)
    return { id, item, descriptor, compatible: descriptor?.configVersion === item.configVersion ? descriptor : undefined }
  })
  const providers = entries.flatMap(({ compatible, id, item }) => compatible && item.enabled ? [{ descriptor: compatible, id, item }] : [])
  const providerItems = providers.map(({ id, item }) => ({ ...item, id }))
  const personaVariables = providers.flatMap(({ descriptor }) => descriptor.variables.filter((variable) => variable.source.kind === 'persona-name').map((variable) => variable.name))
  const bindings = assemblyBindings(providerItems, modules, persona)
  const hasPreviewPersona = !!persona?.name.trim()
  // 仅用于判断缺少人设以外还有没有绑定错误，不展示假名称展开的正文。
  const checkBindings = hasPreviewPersona ? bindings : assemblyBindings(providerItems, modules, { name: '用户人设名称' })
  const rows = entries.map((entry) => {
    const { item, compatible } = entry
    const previews = new Map<string, ModuleFieldPreview>()
    let hasError = false, needsPersonaAtCreation = false
    if (item.enabled && compatible) for (const field of compatible.fields) {
      if (field.kind === 'textarea-list' && field.template) {
        const list = Array.isArray(item.config[field.key]) ? item.config[field.key] as unknown[] : []
        list.forEach((raw, index) => {
          if (typeof raw !== 'string' || !raw.trim()) return
          const previewKey = `${field.key}:${index}`
          try {
            const names = templateReferences(raw)
            const needsPersona = personaVariables.some((name) => names.has(name))
            const requirement = needsPersona ? field.template === 'initial-message' ? 'initial-message' : 'context' : null
            const expanded = renderTemplate(raw, checkBindings)
            previews.set(previewKey, { kind: 'ready', requirement, expanded: needsPersona && !hasPreviewPersona ? null : expanded })
            if (requirement === 'initial-message') needsPersonaAtCreation = true
          } catch (error) {
            if (!(error instanceof Error)) throw error
            previews.set(previewKey, { kind: 'error', message: error.message })
            hasError = true
          }
        })
        continue
      }
      if ((field.kind !== 'text' && field.kind !== 'textarea') || !field.template) continue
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

export function ModuleAssembly<T extends ModuleEntryItem>({
  items,
  identity,
  modules,
  persona,
  change,
  selectedId,
  select,
  openCatalog,
  mode = 'preset', books, manageBooks,
}: {
  items: T[]
  identity: (item: T) => string
  modules: ModuleDescriptor[]
  persona?: { name: string }
  change: (items: T[]) => void
  selectedId: string | null
  select: (id: string | null) => void
  openCatalog: (trigger: HTMLButtonElement) => void
  mode?: 'preset' | 'entity'; books?: WorldBook[]; manageBooks?: () => void
}) {
  const [ordering, setOrdering] = useState(false)
  const [filter, setFilter] = useState('')
  const addButton = useRef<HTMLButtonElement>(null), configHeading = useRef<HTMLHeadingElement>(null)
  const lastSelectedId = useRef(selectedId)
  const panelId = useId(), headingId = useId(), actionsId = useId()
  const { rows, bindings } = describeModules(items, identity, modules, persona)
  const selected = rows.find(({ id }) => id === selectedId)
  const update = (patch: Partial<ModuleEntryItem>) => change(items.map((item) => identity(item) === selectedId ? { ...item, ...patch } : item))
  const totals = new Map<string, number>(), occurrences = new Map<string, number>()
  for (const { name } of items) totals.set(name, (totals.get(name) ?? 0) + 1)
  const filterWords = filter.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const indexedRows = rows.map((entry, index) => {
    const occurrence = (occurrences.get(entry.item.name) ?? 0) + 1
    occurrences.set(entry.item.name, occurrence)
    const duplicate = totals.get(entry.item.name)! > 1
    const label = duplicate ? `${entry.item.name} #${occurrence}` : entry.item.name
    return { ...entry, index, occurrence, duplicate, label }
  })
  const visibleRows = filterWords.length
    ? indexedRows.filter(({ item, descriptor, label }) => {
      const text = `${label} ${descriptor?.name ?? item.moduleId}`.toLowerCase()
      return filterWords.every((word) => text.includes(word))
    })
    : indexedRows
  const showFilter = items.length >= 8 || filter.length > 0

  useLayoutEffect(() => {
    if (lastSelectedId.current === selectedId) return
    lastSelectedId.current = selectedId
    if (selectedId) configHeading.current?.focus()
    else addButton.current?.focus()
  }, [selectedId])

  const remove = (id: string) => {
    const index = items.findIndex((item) => identity(item) === id)
    const next = items[index + 1] ?? items[index - 1]
    change(items.filter((item) => identity(item) !== id))
    select(next ? identity(next) : null)
    if (items.length <= 2) setOrdering(false)
  }

  const personaConditionLabel = mode === 'entity' ? '新建会话时需要用户人设' : '创建时需要用户人设'
  const emptyHint = mode === 'entity'
    ? '可添加指令、资料或工具，空白实体仍可以直接聊天。'
    : '可添加指令、资料或工具，也可以保存空白预设。'

  return <section className="module-workbench" aria-label="模块装配">
    <div className="module-workbench-toolbar">
      <h3>已装配模块 <span>{items.length}</span></h3>
      <div>
        {items.length > 1 && <Button type="button" variant="quiet" disabled={filterWords.length > 0} title={filterWords.length > 0 ? '清空筛选后可调整顺序' : undefined} onClick={() => setOrdering(!ordering)}>{ordering ? '完成调序' : '调整顺序'}</Button>}
        <Button type="button" ref={addButton} variant="secondary" onClick={(event) => openCatalog(event.currentTarget)}>
          <Plus size={15} aria-hidden="true" />添加模块
        </Button>
      </div>
    </div>
    {items.length === 0 ? <div className="module-workbench-empty">
      <p>还没有装配模块</p>
      <p className="hint">{emptyHint}</p>
    </div> : <div className="module-workbench-workspace">
      <nav className="module-workbench-sidebar" aria-label="已装配模块">
        {showFilter && <label className="compact-search module-workbench-filter">
          <Search size={14} aria-hidden="true" />
          <input type="search" aria-label="筛选已装配模块" placeholder="筛选已装配模块…" value={filter} onChange={(event) => { setFilter(event.target.value); if (event.target.value.trim()) setOrdering(false) }} />
        </label>}
        {visibleRows.length === 0 ? <p className="hint px-2 py-3">没有匹配的模块。<button type="button" className="text-button ml-1" onClick={() => setFilter('')}>清空筛选</button></p> : <ul className="module-workbench-list">
          {visibleRows.map(({ id, item, descriptor, compatible, hasError, needsPersonaAtCreation, index, occurrence, duplicate, label }) => {
            const statusId = `${panelId}-${id}`
            const status = [!item.enabled && '已停用', !compatible && (descriptor ? '配置版本不兼容' : '模块不可用'),
              hasError && '模板有问题', needsPersonaAtCreation && personaConditionLabel].filter(Boolean).join(' · ')
            return <li key={id} data-testid="module-instance" className="module-workbench-row">
              <button type="button" className="module-workbench-select" aria-current={selectedId === id ? 'true' : undefined} aria-controls={panelId}
                aria-label={`配置${label}`} aria-describedby={status ? statusId : undefined} title={label} onClick={() => {
                  if (selectedId === id) configHeading.current?.focus()
                  else select(id)
                }}>
                <span className="module-workbench-label"><strong>{item.name}</strong>{duplicate && <small>#{occurrence}</small>}</span>
                {status && <span id={statusId} className={`module-workbench-status ${!compatible || hasError ? 'is-error' : needsPersonaAtCreation ? 'is-warning' : ''}`}>{status}</span>}
              </button>
              {ordering && <div className="module-workbench-order">
                <ModuleOrderActions index={index} count={items.length} name={label} move={(offset) => change(moveModule(items, index, offset))} />
              </div>}
            </li>
          })}
        </ul>}
      </nav>
      {selected && <section key={selected.id} id={panelId} aria-labelledby={headingId} className="module-workbench-config">
        <div className="module-workbench-config-header">
          <h4 id={headingId} tabIndex={-1} ref={configHeading}>配置：{selected.item.name}</h4>
          <button type="button" className="icon-button" aria-label="模块操作" title="模块操作" popoverTarget={actionsId}><Ellipsis size={18} aria-hidden="true" /></button>
          <div id={actionsId} className="module-workbench-actions" popover="auto" onToggle={(event) => {
            if (event.newState === 'open') event.currentTarget.querySelector('button')?.focus()
          }}>
            <button type="button" className="danger-button" onClick={() => remove(selected.id)}><Trash2 size={15} aria-hidden="true" />移除实例</button>
          </div>
        </div>
        <ModuleItemForm item={selected.item} change={update}>
          {selected.compatible ? <ModuleForm descriptor={selected.compatible} config={selected.item.config} change={(config) => update({ config })} bindings={bindings} enabled={selected.item.enabled} fieldPreviews={selected.previews} mode={mode} books={books} manageBooks={manageBooks} /> : <>
            <p className="error-box mt-3">{incompatibleModuleMessage(selected.descriptor)}</p><pre>{JSON.stringify(selected.item.config, null, 2)}</pre>
          </>}
        </ModuleItemForm>
        {selected.previews.size > 0 && <p className="hint mt-3">模板预览使用全局默认用户人设。实际展开以会话选择及覆盖为准。</p>}
      </section>}
    </div>}
  </section>
}
