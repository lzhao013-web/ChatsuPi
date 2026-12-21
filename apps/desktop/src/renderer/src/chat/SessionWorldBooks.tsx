import { useId, useState } from 'react'
import { AlertTriangle, ArrowUpRight, Ban, BookOpen, Info } from 'lucide-react'
import type { ChatCommand, Entity, Session } from '@chatsupi/core/chat-contracts'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import type { WorldBook, WorldBookActivity, WorldBookPreview } from '@chatsupi/core/world-books'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { SettingsSection } from '../components/ui/settings'
import { WorldBookPicker } from './WorldBookPicker'
import { WorldBookActivitySection } from './WorldBookActivity'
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
const modeOptions: { value: BookMode; label: string }[] = [
  { value: 'default', label: '跟随实体默认' },
  { value: 'custom', label: '自定义' },
  { value: 'none', label: '本会话不使用' },
]

export function useWorldBookSelection(session: Session, group: WorldBookBinding | undefined, save: (command: ChatCommand) => Promise<void>) {
  const [chosen, choose] = useState<string>()
  const binding = group?.bindings.find(b => b.instanceId === chosen) ?? group
  const shared = (id: string) => !!session.scene?.options?.instances?.some(i => i.instanceId === id)
  const saved = binding ? session.context.resourceSelections?.[binding.instanceId] ?? null : null
  const [mode, setMode] = useState(() => modeFor(saved))
  const [ids, setIds] = useState<string[]>(() => saved ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const included = binding !== undefined && session.context.includedInstances.includes(binding.instanceId)
  const selection = mode === 'default' ? null : mode === 'none' ? [] : ids
  const dirty = binding !== undefined && (mode !== modeFor(saved) || JSON.stringify(selection) !== JSON.stringify(saved))
  const canSave = !!binding && !busy && (dirty || !included) && (mode !== 'custom' || ids.length > 0)
  const changeMode = (next: BookMode) => {
    if (mode === 'default' && next === 'custom') setIds([...(binding?.defaults ?? [])])
    setMode(next)
    setError('')
  }
  const submit = async () => {
    if (!binding || !canSave) return false
    setBusy(true); setError('')
    try {
      await save({ type: 'module.select-resources', sessionId: session.id, version: session.version, instanceId: binding.instanceId, resourceIds: selection })
      return true
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存世界书失败'); return false }
    finally { setBusy(false) }
  }
  const select = (id: string) => {
    const saved = session.context.resourceSelections?.[id] ?? null
    choose(id); setMode(modeFor(saved)); setIds(saved ?? []); setError('')
  }
  return { mode, ids, setIds, changeMode, included, dirty, canSave, busy, error, submit, select, binding, shared, member: session.scene?.names[session.entityId] }

}

export function WorldBookSelectionFields({ binding: group, books, selection, showModeLabel = true }: {
  binding: WorldBookBinding; books: WorldBook[]; selection: ReturnType<typeof useWorldBookSelection>; showModeLabel?: boolean
}) {
  const binding = selection.binding ?? group
  const shared = selection.shared(binding.instanceId)
  const modeLabelId = useId()
  const byId = new Map(books.map((book, index) => [book.id, { book, index }]))
  const names = new Map<string, number>()
  for (const book of books) names.set(book.name, (names.get(book.name) ?? 0) + 1)

  return <div className="wb-selection-fields">
    {selection.member && <>
      {group.bindings.length > 1 && <label>选书来源<select value={binding.instanceId} disabled={selection.dirty || selection.busy} onChange={e => selection.select(e.target.value)}>
        {group.bindings.map(b => <option key={b.instanceId} value={b.instanceId}>{selection.shared(b.instanceId) ? '场景' : '成员'}世界书</option>)}
      </select></label>}
      <p className="hint">只调整「{selection.member}」在本会话中使用的{shared ? '场景' : '成员'}世界书。</p>
    </>}
    <div className="wb-mode-field">
      {showModeLabel && <span className="wb-field-label" id={modeLabelId}>选书方式</span>}
      <div className="ui-segments is-equal wb-mode-switch" role="radiogroup" aria-label={showModeLabel ? undefined : '选书方式'} aria-labelledby={showModeLabel ? modeLabelId : undefined} onKeyDown={(event) => {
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
          >{shared && option.value === 'default' ? '跟随场景默认' : option.label}</button>
        })}
      </div>
    </div>

    {selection.mode === 'default' && <div className="wb-default-card">
      <div className="wb-default-head">
        <span>{shared ? '场景' : '实体'}默认世界书</span>
        <span className="ui-pill is-mono">{binding.defaults.length ? `${binding.defaults.length} 本` : '未绑定'}</span>
      </div>
      {binding.defaults.length === 0
        ? <p className="wb-inline-empty">{shared ? '当前场景尚未绑定默认世界书。可在场景设置中配置，或切换到「自定义」。' : '当前实体尚未绑定默认世界书。可在实体设置中配置，或切换到「自定义」。'}</p>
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
        <p>仅作用于当前会话的下一次生成，不影响实体默认配置与其他会话。</p>
      </div>
    </div>}

    {!selection.included && <div className="wb-info-note" role="note">
      <Info size={14} aria-hidden="true" />
      <span>保存选书时会将世界书模块纳入此会话。</span>
    </div>}
    {selection.error && <p role="alert" className="error-box">{selection.error}</p>}
  </div>
}

export function WorldBookQuickSwitch({ session, binding, books, nextActivity, activeBooks, includesDraft, save, close, openLibrary }: {
  session: Session; binding: WorldBookBinding; books: WorldBook[]; nextActivity: WorldBookPreview | null
  activeBooks?: WorldBookActivity[]; includesDraft: boolean; save: (command: ChatCommand) => Promise<void>; close: () => void
  openLibrary?: () => void
}) {
  const selection = useWorldBookSelection(session, binding, save)
  const { discard, confirmDialog } = useConfirm()
  const leave = async (action: () => void, description: string) => {
    if (!selection.busy && (!selection.dirty || await discard(description))) action()
  }
  const cancel = () => void leave(close, '关闭后不会保留本次选书修改。')

  return <><Dialog title="切换世界书" className="world-book-switch-dialog" onClose={cancel} footer={<div className="wb-dialog-footer">
    {openLibrary && <button type="button" className="text-button settings-manage-link wb-manage-link" disabled={selection.busy} onClick={() => void leave(openLibrary, '前往世界书库后不会保留本次选书修改。')}>
      管理世界书库<ArrowUpRight size={13} aria-hidden="true" />
    </button>}
    <div className="app-dialog-actions">
      <Button type="button" variant="secondary" disabled={selection.busy} onClick={cancel}>取消</Button>
      <Button type="button" disabled={!selection.canSave} onClick={() => void selection.submit().then((saved) => { if (saved) close() })}>
        {selection.busy ? '正在保存…' : '保存选书'}
      </Button>
    </div>
  </div>}>
    <div className="wb-switch-stack">
      <div className="wb-activity-stack">
        {activeBooks && <WorldBookActivitySection title="本次生成使用" activity={{ ok: true, books: activeBooks }} live />}
        <WorldBookActivitySection title="下一次预计使用" activity={nextActivity} includesDraft={includesDraft} stale={selection.dirty} />
      </div>
      <SettingsSection title="本会话选书" action={selection.dirty
        ? <span className="ui-pill is-warning ml-auto">未保存修改</span>
        : !selection.included && <span className="ui-pill is-muted ml-auto">尚未纳入会话</span>}>
        <fieldset aria-label="会话世界书" disabled={selection.busy}>
          <WorldBookSelectionFields binding={binding} books={books} selection={selection} showModeLabel={false} />
        </fieldset>
      </SettingsSection>
    </div>
  </Dialog>{confirmDialog}</>
}
