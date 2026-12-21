import { useId, useState } from 'react'
import { AlertTriangle, Ban, BookOpen, Info } from 'lucide-react'
import type { Entity, Session } from '@chatsupi/core/chat-contracts'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import type { WorldBook } from '@chatsupi/core/world-books'
import { WorldBookPicker } from './WorldBookPicker'
import { moduleOwner, type moduleSources } from './settings-targets'
import './world-books.css'

export function enabledWorldBookBinding(entity: Entity | null | undefined, modules: ModuleDescriptor[], moduleIssues: Record<string, string>) {
  const bindings = (entity?.instances ?? []).flatMap(instance => {
    if (!instance.enabled || moduleIssues[instance.instanceId]) return []
    const descriptor = modules.find(module => module.moduleId === instance.moduleId && module.configVersion === instance.configVersion)
    const binding = descriptor?.resourceBinding
    return binding ? [{ instanceId: instance.instanceId, moduleId: instance.moduleId, defaults: instance.config[binding.field] as string[] }] : []
  })
  return bindings.length ? { ...bindings[0], bindings } : undefined
}

type WorldBookBinding = NonNullable<ReturnType<typeof enabledWorldBookBinding>>
type BookMode = 'default' | 'custom' | 'none'
const modeFor = (saved: string[] | null): BookMode => saved === null ? 'default' : saved.length ? 'custom' : 'none'

export function useWorldBookSelection(session: Session, group?: WorldBookBinding) {
  const [chosen, choose] = useState<string>()
  const [draft, setDraft] = useState<{ memberId: string; instanceId: string; mode: BookMode; ids: string[]; include: boolean }>()
  const selected = draft?.instanceId ?? chosen
  const binding = draft && draft.memberId !== session.entityId ? undefined
    : group?.bindings.find(b => b.instanceId === selected) ?? (draft ? undefined : group)
  const saved = binding ? session.context.resourceSelections?.[binding.instanceId] ?? null : null
  const included = !!binding && session.context.includedInstances.includes(binding.instanceId)
  const mode = draft?.mode ?? modeFor(saved), ids = draft?.ids ?? saved ?? []
  const resourceIds = mode === 'default' ? null : mode === 'none' ? [] : ids
  const dirty = !!draft && (!binding || draft.include || mode !== modeFor(saved) || JSON.stringify(resourceIds) !== JSON.stringify(saved))
  const canSave = !!binding && (mode !== 'custom' || ids.length > 0)
  const update = (changes: Partial<Pick<NonNullable<typeof draft>, 'mode' | 'ids' | 'include'>>) => {
    if (binding) setDraft({ memberId: session.entityId, instanceId: binding.instanceId, mode, ids, include: !!draft?.include, ...changes })
  }
  const changeMode = (next: BookMode) => update({ mode: next, ...(mode === 'default' && next === 'custom' && { ids: binding?.defaults ?? [] }) })
  const reset = () => { choose(binding?.instanceId); setDraft(undefined) }
  return { selection: binding && { instanceId: binding.instanceId, resourceIds }, mode, ids, setIds: (ids: string[]) => update({ ids }),
    changeMode, include: (include: boolean) => update({ include }), included, dirty, canSave, reset,
    select: (id: string) => { setDraft(undefined); choose(id) }, binding, member: session.scene?.names[session.entityId] }
}

export function WorldBookSelectionFields({ binding: group, books, selection, sources }: {
  binding: WorldBookBinding; books: WorldBook[]; selection: ReturnType<typeof useWorldBookSelection>; sources: ReturnType<typeof moduleSources>
}) {
  const binding = selection.binding ?? group
  const owner = moduleOwner(sources.get(binding.instanceId))
  const shared = owner === '场景'
  const modeLabelId = useId()
  const modeOptions: { value: BookMode; label: string }[] = [
    { value: 'default', label: `跟随${owner}默认` },
    { value: 'custom', label: '自定义' },
    { value: 'none', label: '本会话不使用' },
  ]
  const byId = new Map(books.map((book, index) => [book.id, { book, index }]))
  const names = new Map<string, number>()
  for (const book of books) names.set(book.name, (names.get(book.name) ?? 0) + 1)

  return <div className="wb-selection-fields">
    {selection.member && <>
      {group.bindings.length > 1 && <label>选书来源<select value={binding.instanceId} disabled={selection.dirty} onChange={e => selection.select(e.target.value)}>
        {group.bindings.map(b => <option key={b.instanceId} value={b.instanceId}>{moduleOwner(sources.get(b.instanceId)) === '场景' ? '场景' : '成员'}世界书</option>)}
      </select></label>}
      <p className="hint">只调整「{selection.member}」在本会话中使用的{shared ? '场景' : '成员'}世界书。</p>
    </>}
    <div className="wb-mode-field">
      <span className="wb-field-label" id={modeLabelId}>选书方式</span>
      <div className="ui-segments is-equal wb-mode-switch" role="radiogroup" aria-labelledby={modeLabelId} onKeyDown={(event) => {
        if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return
        const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')]
        const index = radios.indexOf(event.target as HTMLButtonElement)
        if (index < 0 || !radios.length) return
        event.preventDefault()
        const offset = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
        const next = radios[(index + offset + radios.length) % radios.length]
        next.focus()
        selection.changeMode(next.dataset.mode as BookMode)
      }}>
        {modeOptions.map((option) => {
          const active = selection.mode === option.value
          const disabled = option.value === 'custom' && !books.length && selection.mode !== 'custom'
          return <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            data-mode={option.value}
            tabIndex={active ? 0 : -1}
            disabled={disabled}
            className={active ? 'is-active' : undefined}
            onClick={() => selection.changeMode(option.value)}
          >{option.label}</button>
        })}
      </div>
    </div>

    {selection.mode === 'default' && <div className="wb-default-card">
      <div className="wb-default-head">
        <span>{owner}默认世界书</span>
        <span className="ui-pill is-mono">{binding.defaults.length ? `${binding.defaults.length} 本` : '未绑定'}</span>
      </div>
      {binding.defaults.length === 0
        ? <p className="wb-inline-empty">当前{owner}尚未绑定默认世界书。可在{owner}设置中配置，或切换到「自定义」。</p>
        : <ul className="wb-default-list">
          {binding.defaults.map((id) => {
            const found = byId.get(id)
            const duplicate = found && (names.get(found.book.name) ?? 0) > 1 ? `库中第 ${found.index + 1} 本` : null
            const title = found ? found.book.name : `已缺失的世界书（${id.slice(0, 8)}）`
            return <li key={id} className={`wb-default-item ${found ? '' : 'is-missing'}`}>
              {found ? <BookOpen size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />}
              <span className="wb-default-item-name" title={title}>{title}</span>
              {duplicate && <span className="ui-pill is-muted">{duplicate}</span>}
              {found ? <span className="ui-pill is-mono">{found.book.entries.length} 条</span> : <span className="ui-pill is-danger">已缺失</span>}
            </li>
          })}
        </ul>}
    </div>}

    {selection.mode === 'custom' && <>
      <WorldBookPicker label="本会话使用" books={books} ids={selection.ids} change={selection.setIds} />
      {books.length > 0 && selection.ids.length === 0 && <p className="wb-inline-hint">
        <Info size={13} aria-hidden="true" />
        <span>请至少选择一本世界书，或切换到「本会话不使用」。</span>
      </p>}
    </>}

    {selection.mode === 'none' && <div className="wb-none-card">
      <Ban size={15} aria-hidden="true" />
      <div>
        <strong>{selection.member ? '当前成员不使用这个来源的世界书' : '本会话不注入世界书'}</strong>
        <p>仅对当前会话生效，不影响{owner}默认配置与其他会话。</p>
      </div>
    </div>}

    {!selection.included && <div className="wb-info-note" role="note">
      <Info size={14} aria-hidden="true" />
      <label className="check-label"><input type="checkbox" checked={selection.dirty} onChange={event => event.target.checked ? selection.include(true) : selection.reset()} />保存选书时会将世界书模块纳入此会话。</label>
    </div>}
  </div>
}
