import { useContext, useState } from 'react'
import { PracticeContext, PracticeControls } from './PracticeControls'
import { formatStatusValue as format } from './StatusActionList'
import { statusActionEvent, statusContextText, statusRangeIssue, validStatusValue,
  type StatusAction, type StatusActionRecord, type StatusChanges, type StatusPanel, type StatusPanelView, type StatusValues } from '@chatsupi/core/status-panel'
import { Button } from '../components/ui/button'
import { StatusPanelContent, StatusValueControl, statusControlValue } from './StatusPanel'

export function StatusActionHistory({ design, records }: { design: StatusPanel; records: StatusActionRecord[] }) {
  return <ul className="status-action-history">
    {records.map(({ id, label, changes }) => <li key={id}><strong>{label}</strong>
      {!!changes.length && <span>{changes.map(({ field, before, value }) => `${design.fields.find(({ id }) => id === field)?.label ?? field}：${format(before)} → ${format(value)}`).join('、')}</span>}
    </li>)}
  </ul>
}

export function StatusAssemblyTrial({ design, values: initial, name, content, resources }: { resources?: import('@chatsupi/core/entity-content').DisplayResource[]; content?: import('@chatsupi/core/entity-content').ContentSnapshot; design: StatusPanel; values: StatusValues; name: string }) {
  const [values, setValues] = useState(initial)
  const [trial, setTrial] = useState<StatusActionRecord[]>([])
  const issue = statusRangeIssue(design.fields, values)
  return <section aria-label="试用待装配面板" className="status-assembly-trial">
    <p className="hint">按钮和试用数值只影响此预览。应用时只保存面板定义和实体基准值。</p>
    <StatusPanelContent design={design} sources={content} resources={resources} name={name} values={values} controls={{
      preview: true, locked: false, perform: (action, changes) => {
        setValues({ ...values, ...Object.fromEntries(changes.map(({ field, value }) => [field, value])) })
        setTrial([...trial, { id: crypto.randomUUID(), label: action.label, event: statusActionEvent(action), changes }])
      },
    }} />
    {!!trial.length && <div className="status-action-log" aria-live="polite"><StatusActionHistory design={design} records={trial.slice(-5).reverse()} /></div>}
    <details className="chat-sub-disclosure"><summary>调整试用数据</summary><div className="status-control-grid">
      {design.fields.map((field) => <StatusValueControl key={field.id} field={field} value={values[field.id]} preview change={(raw) => {
        const value = statusControlValue(field, raw)
        if (validStatusValue(field, value)) { setValues({ ...values, [field.id]: value }); setTrial([]) }
      }} />)}
    </div></details>
    {issue && <p className="hint" role="status">{issue}</p>}
    <details className="chat-sub-disclosure"><summary>查看试用状态如何进入对话</summary><pre tabIndex={0}>{statusContextText(design, values, trial)}</pre></details>
    <Button type="button" variant="secondary" onClick={() => { setValues(initial); setTrial([]) }}>重置试用</Button>
  </section>
}

export function StatusValueEditor({ panel, save, close, locked = false }: {
  panel: StatusPanelView; save: (changes: StatusChanges) => void | Promise<void>; close: () => void; locked?: boolean
}) {
  const [draft, setDraft] = useState<StatusValues>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const { values, design: { fields } } = panel
  const next = { ...values }
  const invalid = fields.some((field) => {
    if (!Object.hasOwn(draft, field.id)) return false
    const value = statusControlValue(field, draft[field.id])
    next[field.id] = value
    return !validStatusValue(field, value)
  })
  const changes = fields.flatMap(({ id }) => JSON.stringify(next[id]) === JSON.stringify(values[id]) ? [] : [{ field: id, value: next[id] }])
  const issue = invalid ? '请检查数值范围、列表项数或文字长度。' : statusRangeIssue(fields, next)
  const submit = async () => {
    setSaving(true); setError('')
    try { await save(changes); close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '状态未保存') }
    finally { setSaving(false) }
  }
  return <>
    <div className="status-control-grid">
      {fields.map((field) => <StatusValueControl key={field.id} field={field} value={draft[field.id] ?? values[field.id]}
        change={(value) => setDraft((pending) => ({ ...pending, [field.id]: value }))} />)}
    </div>
    {(error || issue) && <p className="error-box" role="alert">{error || issue}</p>}
    <div className="status-editor-buttons">
      <button type="button" disabled={saving || locked || !!issue || !changes.length} onClick={() => void submit()}>保存状态</button>
      <button type="button" disabled={saving} onClick={close}>取消</button>
    </div>
  </>
}

export interface StatusPanelOperations {
  action: (panel: StatusPanelView, action: StatusAction, runId?: string) => Promise<void>
  edit: (panel: StatusPanelView, changes: StatusChanges) => Promise<void>
}

export function CurrentStatusContent({ panel, locked, operations }: {
  panel: StatusPanelView; locked: boolean; operations: StatusPanelOperations
}) {
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const blocked = panel.current?.state === 'pending' || panel.current?.state === 'failed'
  const runId = panel.current?.runId
  const replyActions = runId && panel.replyActions?.length ? panel.replyActions : undefined
  const perform = (action: StatusAction, declaredBy?: string) => {
    setError('')
    void operations.action(panel, action, declaredBy).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '面板动作未应用'))
  }
  const practice = useContext(PracticeContext)
  const lastAction = panel.actions?.at(-1)
  return <StatusPanelContent design={panel.design} sources={panel.content} resources={panel.resources} values={panel.values} name={panel.name} controls={{
    locked: locked || blocked, editing, replyActions,
    perform: (action, _changes, fromReply) => perform(action, fromReply ? runId : undefined),
    practice: practice && <PracticeControls key={practice.state.session.id} practice={practice} panel={panel} locked={locked || blocked} perform={perform} />,
    notice: !editing && error && <p className="error-box status-operation-error" role="alert">{error}</p>,
    details: !practice && <>
      {editing && !blocked && <StatusValueEditor panel={panel} locked={locked}
        save={(changes) => operations.edit(panel, changes)} close={() => setEditing(false)} />}
      {(!blocked && !editing && !!panel.design.fields.length || lastAction) && <div className="status-card-utilities">
        {lastAction && <details className="status-action-log">
          <summary>最近动作 · {lastAction.label}</summary>
          <StatusActionHistory design={panel.design} records={panel.actions!.slice(-5).reverse()} />
        </details>}
        {!blocked && !editing && !!panel.design.fields.length && <button type="button" className="status-edit-trigger" disabled={locked} onClick={() => { setError(''); setEditing(true) }}>编辑当前状态</button>}
      </div>}
      <p className="sr-only" role="status">{lastAction ? `最近已执行：${lastAction.label}` : ''}</p>
    </>,
  }} />
}

export const panelKey = (panel: StatusPanelView) => panel.memberId ? `${panel.instanceId}:${panel.memberId}` : panel.instanceId
export const initialStatusId = 'initial-status-panel'
export const currentStatusId = (instanceId: string) => `current-status-${instanceId}`

export function StartingStatusPanel({ panels, selectedId, select, locked, operations }: {
  panels: { panel: StatusPanelView; owner: string | null }[]; selectedId?: string; select: (id: string) => void
  locked: boolean; operations: StatusPanelOperations
}) {
  const { panel, owner } = panels.find(({ panel }) => panelKey(panel) === selectedId) ?? panels[0]
  return <section id={initialStatusId} tabIndex={-1} aria-label="初始状态面板" className="status-start-panel">
    <div className="status-start-header">
      <h3 className={panel.design.css && !owner ? 'sr-only' : undefined}>{owner ? `${owner} · ${panel.name}` : panel.name}</h3>
      {panels.length > 1 && <label>查看成员<select value={panelKey(panel)} onChange={(event) => select(event.target.value)}>
        {panels.map(({ panel, owner }) => <option key={panelKey(panel)} value={panelKey(panel)}>{owner} · {panel.name}</option>)}
      </select></label>}
    </div>
    <CurrentStatusContent key={`${panelKey(panel)}:${panel.groupId}`} panel={panel} locked={locked} operations={operations} />
  </section>
}
