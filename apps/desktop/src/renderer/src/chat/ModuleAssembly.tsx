import type { ContentDraft } from '@chatsupi/core/entity-content'
import { flowNodes, processingFlowSchema } from '@chatsupi/core/processing'
import { moduleFieldValues } from '@chatsupi/core/character'
import { CharacterSource, type StoreCharacter } from './CharacterSource'
import { DragHandle, OrderActions, ResourceBrowser, ResourceLink, ResourceSwitcher } from '../components/ui/settings'
import { reorderList, useListReorder } from '../components/ui/use-list-reorder'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Ellipsis, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { MacroRuntime, renderTemplate, templateReferences } from '@chatsupi/core/templates'
import type { WorldBook } from '@chatsupi/core/world-books'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { Button, IconButton } from '../components/ui/button'
import { useActionPopover } from '../components/ui/use-action-popover'
import { assemblyBindings, ModuleForm, type ModuleFieldPreview } from './ModuleForms'
import { templateFields } from './module-template-fields'

export type ModuleEntryItem = {
  moduleId: string
  name: string
  configVersion: number
  config: Record<string, unknown>
  enabled: boolean
}

function InstanceName({ name, change }: { name: string; change: (name: string) => void }) {
  const [original, setOriginal] = useState<string | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (original === null && restoreFocus.current) {
      restoreFocus.current = false
      trigger.current?.focus()
    }
  }, [original])
  if (original === null) return <button type="button" className="module-rename" ref={trigger} title="修改实例名称"
    aria-label="修改实例名称" onClick={() => setOriginal(name)}>
    <span>{name || '未命名模块'}</span><Pencil size={14} aria-hidden="true" />
  </button>
  return <input aria-label="实例名称" maxLength={120} value={name} autoFocus onFocus={event => event.target.select()}
    onChange={event => change(event.target.value)} onBlur={() => setOriginal(null)} onKeyDown={event => {
      if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
      event.preventDefault()
      if (event.key === 'Escape') change(original)
      restoreFocus.current = true
      setOriginal(null)
    }} />
}

function ModuleActions({ remove }: { remove: () => void }) {
  const { activate, triggerProps, panelProps } = useActionPopover()
  return <>
    <button type="button" {...triggerProps} className="icon-button" aria-label="模块操作" title="模块操作"><Ellipsis size={18} aria-hidden="true" /></button>
    <div {...panelProps} className="module-workbench-actions" role="group" aria-label="模块操作">
      <button type="button" className="danger-button" onClick={() => activate(remove)}><Trash2 size={15} aria-hidden="true" />移除实例</button>
    </div>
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
  global: GlobalConfiguration,
  persona?: { name: string },
) {
  const entries = items.map((item) => {
    const id = identity(item)
    const descriptor = modules.find((module) => module.moduleId === item.moduleId)
    const compatible = descriptor?.configVersion === item.configVersion ? descriptor : undefined
    return { id, item, descriptor, compatible, values: moduleFieldValues(compatible, item.config, global.characterProfiles) }
  })
  const providers = entries.flatMap(({ compatible, id, item, values }) => compatible && item.enabled && values ? [{ descriptor: compatible, id, item: { ...item, config: values } }] : [])
  const providerItems = providers.map(({ id, item }) => ({ ...item, id }))
  const personaVariables = providers.flatMap(({ descriptor }) => descriptor.variables.filter((variable) => variable.source.kind === 'persona-name').map((variable) => variable.name))
  const bindings = assemblyBindings(providerItems, modules, persona)
  const hasPreviewPersona = !!persona?.name.trim()
  // 仅用于判断缺少人设以外还有没有绑定错误，不展示假名称展开的正文。
  const checkBindings = hasPreviewPersona ? bindings : assemblyBindings(providerItems, modules, { name: '用户人设名称' })
  const rows = entries.map((entry) => {
    const { item, compatible, values } = entry
    const previews = new Map<string, ModuleFieldPreview>()
    let hasError = false, needsPersonaAtCreation = false
    if (item.enabled && compatible && values) for (const { key, text, initial } of templateFields(compatible.fields, values)) {
      try {
        const custom = !initial && compatible.hasContextEntries ? new Set<string>() : undefined
        const names = templateReferences(text, custom)
        const needsPersona = personaVariables.some((name) => names.has(name))
        const requirement = needsPersona ? initial ? 'initial-message' : 'context' : null
        if (custom?.size) {
          previews.set(key, { kind: 'session-macros', message: `在会话右上角「更多 → 自定义宏」中填写：${[...custom].join('、')}。` })
          continue
        }
        const expanded = renderTemplate(text, checkBindings, MacroRuntime.withSources(global.randomSources))
        previews.set(key, { kind: 'ready', requirement, expanded: needsPersona && !hasPreviewPersona ? null : expanded })
        if (requirement === 'initial-message') needsPersonaAtCreation = true
      } catch (error) {
        if (!(error instanceof Error)) throw error
        previews.set(key, { kind: 'error', message: error.message })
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
  catalogOpen = false,
  openCatalog,
  contentOwner, sceneMemberFields, mode = 'preset', books, manageBooks, manageVoices, manageStatusPanels, installedIds, global, storeCharacter,
}: {
  items: T[]
  identity: (item: T) => string
  modules: ModuleDescriptor[]
  global: GlobalConfiguration
  storeCharacter: StoreCharacter
  persona?: { name: string }
  change: (items: T[]) => void
  selectedId: string | null
  select: (id: string | null) => void
  catalogOpen?: boolean
  openCatalog: () => void
  sceneMemberFields?: string[]
  contentOwner?: Omit<ContentDraft, 'instances'> & { sceneTables?: ContentDraft['instances'] }
  installedIds?: string[]; mode?: 'preset' | 'entity'; books?: WorldBook[]; manageBooks?: () => void; manageVoices?: () => void; manageStatusPanels?: () => void
}) {
  const [ordering, setOrdering] = useState(false)
  const [filter, setFilter] = useState('')
  const headingId = useId()
  const addButton = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const catalogOrigin = useRef<{ selectedId: string | null } | null>(null)
  useLayoutEffect(() => {
    if (catalogOpen) {
      catalogOrigin.current = { selectedId }
      return
    }
    const origin = catalogOrigin.current
    if (!origin) return
    catalogOrigin.current = null
    if (origin.selectedId === selectedId) addButton.current?.focus({ preventScroll: true })
    else {
      heading.current?.closest('.settings-content')?.scrollTo({ top: 0 })
      heading.current?.focus({ preventScroll: true })
    }
  }, [catalogOpen, selectedId])
  const { rows, bindings } = describeModules(items, identity, modules, global, persona)
  const update = (id: string, patch: Partial<ModuleEntryItem>) => change(items.map((item) => identity(item) === id ? { ...item, ...patch } : item))
  const totals = new Map<string, number>(), occurrences = new Map<string, number>()
  for (const { name } of items) totals.set(name, (totals.get(name) ?? 0) + 1)
  const filterWords = filter.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const indexedRows = rows.map((entry, index) => {
    const occurrence = (occurrences.get(entry.item.name) ?? 0) + 1
    occurrences.set(entry.item.name, occurrence)
    const duplicate = totals.get(entry.item.name)! > 1
    const name = entry.item.name || '未命名模块'
    const label = duplicate ? `${name} #${occurrence}` : name
    return { ...entry, index, label }
  })
  const selected = indexedRows.find(({ id }) => id === selectedId)
  const visibleRows = filterWords.length
    ? indexedRows.filter(({ item, descriptor, label }) => {
      const text = `${label} ${descriptor?.name ?? item.moduleId}`.toLowerCase()
      return filterWords.every((word) => text.includes(word))
    })
    : indexedRows
  const showFilter = items.length >= 8 || filter.length > 0
  const canDragReorder = items.length > 1 && filterWords.length === 0
  const reorder = useListReorder({
    enabled: canDragReorder,
    onReorder: (from, to, placement) => {
      const next = reorderList(items, from, to, placement)
      if (next !== items) change(next)
    },
  })

  const remove = (id: string) => {
    change(items.filter((item) => identity(item) !== id))
    select(null)
    if (items.length <= 2) setOrdering(false)
  }

  const personaConditionLabel = mode === 'entity' ? '新建会话时需要用户人设' : '创建时需要用户人设'
  const emptyHint = sceneMemberFields ? '可添加公共资料、世界书、记忆本、状态面板或视觉联动。' : mode === 'entity'
    ? '可添加指令、资料或工具，空白实体仍可以直接聊天。'
    : '可添加指令、资料或工具，也可以保存空白预设。'

  const peers = indexedRows.map(({ id, label, compatible, item }) => ({ id, name: label, enabled: item.enabled, material: !!(compatible?.hasContextEntries || compatible?.resourceBinding) }))
  const { sceneTables = [], ...owner } = contentOwner ?? {}
  const fields = selected?.compatible && selected.values && <ModuleForm sceneMemberFields={sceneMemberFields} contentDraft={{ name: '', ...owner,
    instances: [...sceneTables, ...rows.map(({ item, id }) => ({ moduleId: item.moduleId, name: item.name, enabled: item.enabled, configVersion: item.configVersion, config: item.config, instanceId: id }))] }} global={global} currentId={selected.id} peers={peers} installed={installedIds?.includes(selected.id)} descriptor={selected.compatible}
    config={selected.values} change={(config) => update(selected.id, { config })} bindings={bindings} readOnly={selected.values !== selected.item.config}
    fieldPreviews={selected.previews} mode={mode} books={books} manageBooks={manageBooks} manageVoices={manageVoices} manageStatusPanels={manageStatusPanels} />

  return <section className="settings-content" aria-label="模块装配">
    <ResourceBrowser label={`已装配模块 · ${items.length}`} library="模块列表" back={selected && (() => select(null))}
      actions={<div className="settings-inline-actions">
        {selected ? <>
          {items.length > 1 && <ResourceSwitcher label="切换模块" value={selected.id} select={select}>
            {indexedRows.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </ResourceSwitcher>}
          <IconButton title="添加模块" aria-label="添加模块" ref={addButton} onClick={openCatalog}><Plus size={16} /></IconButton>
        </> : <>
          {items.length > 1 && <Button variant="quiet" disabled={filterWords.length > 0} title={filterWords.length > 0 ? '清空筛选后可调整顺序' : undefined} onClick={() => setOrdering(!ordering)}>{ordering ? '完成调序' : '调整顺序'}</Button>}
          <Button variant="secondary" ref={addButton} onClick={openCatalog}><Plus size={15} aria-hidden="true" />添加模块</Button>
        </>}
      </div>}
      tools={showFilter && <label className="ui-search module-workbench-filter">
        <Search size={14} aria-hidden="true" />
        <input type="search" aria-label="筛选已装配模块" placeholder="筛选已装配模块…" value={filter} onChange={event => { setFilter(event.target.value); if (event.target.value.trim()) setOrdering(false) }} />
      </label>}
      items={<ul className="settings-rows">{visibleRows.map(({ id, item, descriptor, compatible, values, hasError, needsPersonaAtCreation, index, label }) => {
        const statusId = `${headingId}-${id}`
        const field = compatible?.fields.find(f => f.kind === 'processor')
        const flow = field && processingFlowSchema.safeParse(item.config[field.key]).data
        const status = [!item.enabled && '已停用', flow && `${flowNodes(flow).length} 个步骤`, !compatible && (descriptor ? '配置版本不兼容' : '模块不可用'),
          !values && '引用的角色设定不存在', hasError && '模板有问题', needsPersonaAtCreation && personaConditionLabel].filter(Boolean).join(' · ')
        return <li key={id} data-testid="module-instance" className="module-workbench-row" {...reorder.rowProps(index)}>
          {canDragReorder && <DragHandle label={`按住拖动调整「${label}」的顺序`} />}
          <ResourceLink aria-label={`配置${label}`} aria-describedby={status ? statusId : undefined} title={label} onClick={() => select(id)}>
            <strong>{label}</strong>
            {status ? <small id={statusId} className={`module-workbench-status ${!compatible || !values || hasError ? 'is-error' : needsPersonaAtCreation ? 'is-warning' : ''}`}>{status}</small>
              : descriptor && descriptor.name !== item.name && <small>{descriptor.name}</small>}
          </ResourceLink>
          <label className="module-workbench-toggle" title="默认启用">
            <input className="settings-switch" type="checkbox" role="switch" aria-label={`默认启用：${label}`} checked={item.enabled}
              onChange={event => update(id, { enabled: event.target.checked })} />
          </label>
          {ordering && <div className="module-workbench-order">
            <OrderActions index={index} count={items.length} name="实例" title={label} move={offset => change(moveModule(items, index, offset))} />
          </div>}
        </li>
      })}</ul>}>
      {selected ? <section key={selected.id} aria-labelledby={headingId} className="module-workbench-config">
        <div className="module-workbench-config-header">
          <h4 id={headingId} ref={heading} tabIndex={-1} data-settings-focus aria-label={`配置：${selected.label}`}>
            <InstanceName name={selected.item.name} change={name => update(selected.id, { name })} />
          </h4>
          {!selected.item.enabled && <span className="hint">默认停用</span>}
          <ModuleActions remove={() => remove(selected.id)} />
        </div>
        <div className="module-instance-form">
          {selected.compatible?.configLibrary ? <CharacterSource descriptor={selected.compatible} config={selected.item.config} library={global.characterProfiles ?? []} mode={mode}
            store={storeCharacter} change={(config) => update(selected.id, { config })} hasError={selected.hasError}>{fields}</CharacterSource> : selected.compatible ? fields : <>
            <p className="error-box mt-3">{incompatibleModuleMessage(selected.descriptor)}</p><pre>{JSON.stringify(selected.item.config, null, 2)}</pre>
          </>}
        </div>
        {selected.compatible?.hasTools && <p className="hint mt-4">启用模块不会授予工具执行权限。实际调用时仍会检查授权。</p>}
        {!selected.compatible?.groups && selected.previews.size > 0 && <p className="hint mt-3">模板预览使用全局默认用户人设。实际展开以会话选择及覆盖为准。</p>}
      </section> : !items.length ? <div className="settings-empty-state"><h4>还没有装配模块</h4><p>{emptyHint}</p></div>
        : !visibleRows.length && <p className="hint">没有匹配的模块。<button type="button" className="text-button ml-1" onClick={() => setFilter('')}>清空筛选</button></p>}
    </ResourceBrowser>
  </section>
}
