import { useContext, useState } from 'react'
import { PracticeContext, PracticeControls } from './PracticeControls'
import { courseDisplay } from './practice-guide'
import { formatStatusValue as format } from './StatusActionList'
import { statusActionEvent, statusContextText, statusRangeIssue, statusValueIssue, validStatusValue,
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
  let issue: string | null = null
  for (const field of fields) {
    if (!Object.hasOwn(draft, field.id)) continue
    const value = statusControlValue(field, draft[field.id])
    next[field.id] = value
    issue ??= statusValueIssue(field, value)
  }
  issue ??= statusRangeIssue(fields, next)
  const changes = fields.flatMap(({ id }) => JSON.stringify(next[id]) === JSON.stringify(values[id]) ? [] : [{ field: id, value: next[id] }])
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
  const state = (panel.current ?? panel.previousTurn)?.state
  const blocked = state === 'pending' || state === 'failed'
  const runId = panel.current?.runId
  const replyActions = runId && panel.replyActions?.length ? panel.replyActions : undefined
  const perform = (action: StatusAction, declaredBy?: string) => {
    setError('')
    void operations.action(panel, action, declaredBy).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '面板动作未应用'))
  }
  const practice = useContext(PracticeContext)
  const lastAction = panel.actions?.at(-1)
  return <StatusPanelContent design={practice ? courseDisplay(panel.design) : panel.design} sources={panel.content} resources={panel.resources} values={panel.values} name={panel.name} controls={{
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
