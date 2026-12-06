import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { actionStartsReply, evaluateStatusAction, statusActionEffect, statusActionEvent, statusActionSlots, statusContextText, statusFieldAllowsModelAction, statusModelActions, statusNumberMax, statusRangeIssue, validStatusValue,
  type PanelActionEffect, type StatusAction, type StatusActionRecord, type StatusChanges, type StatusPanel, type StatusPanelView, type StatusValue, type StatusValues } from '@chatsupi/core/status-panel'
import { Button } from '../components/ui/button'
import { StatusPanelContent, StatusValueControl, statusControlValue, type StatusPanelButtons } from './StatusPanel'

const format = (value: StatusValue) => (Array.isArray(value) ? value.join('、') : String(value)) || '—'

export const panelActionNames = { 'chat.send': '发送文字', 'chat.draft': '预填草稿', 'chat.generate': '直接生成回复', 'status.change': '提议修改字段' }

export function StatusActionList({ design, values, locked, perform, actions = design.actions ?? [], compact = false, preview = false, fromReply = false }: {
  design: StatusPanel; values: StatusValues; locked: boolean; actions?: StatusAction[]; compact?: boolean; preview?: boolean; fromReply?: boolean
  perform: (action: StatusAction, changes: StatusActionRecord['changes']) => void
}) {
  const id = useId()
  const group = useRef<HTMLDivElement>(null)
  const lastButton = useRef<HTMLButtonElement | null>(null)
  const items = actions.map(action => ({ action, result: evaluateStatusAction(design.fields, values, action, fromReply) }))
  const ready = items.filter(({ result }) => result.ok)
  const unavailable = compact ? items.filter(({ result }) => !result.ok) : []
  useLayoutEffect(() => {
    if (!lastButton.current || lastButton.current.isConnected) return
    // 执行后若按钮进入不可用组，键盘焦点仍留在本栏。
    const doc = lastButton.current.ownerDocument
    if (doc.activeElement === doc.body) group.current?.focus({ preventScroll: true })
    lastButton.current = null
  })
  if (!items.length) return null
  const button = ({ action, result }: (typeof items)[number]) => {
    const note = `${id}-${action.id}`
    const effect = statusActionEffect(action)
    const generates = actionStartsReply(effect)
    const reply = generates ? preview ? '正式会话中会生成回复，试用不调用模型' : '执行后生成回复' : undefined
    const changes = result.ok && effect.kind === 'status.change'
      ? result.changes.map(({ field, before, value }) => `${design.fields.find(item => item.id === field)?.label ?? field}：${format(before)} → ${format(value)}`).join('、') : ''
    const summary = result.ok && (effect.kind === 'chat.send' ? `发送：${effect.text}` : effect.kind === 'chat.draft' ? `预填：${effect.text}`
      : fromReply ? changes || panelActionNames[effect.kind] : '')
    const description = [result.ok ? '' : note, reply ? `${note}-reply` : '', summary ? `${note}-effect` : ''].filter(Boolean).join(' ')
    return <div key={action.id}>
      <button className="status-action-button" type="button" data-action={action.id} data-action-source={fromReply ? 'reply' : 'fixed'}
        data-action-kind={effect.kind} data-generate-reply={generates || undefined}
        title={[reply, changes].filter(Boolean).join('\n') || undefined} aria-disabled={locked || !result.ok} aria-describedby={description || undefined}
        data-highlight={compact && result.ok && ready.length === 1 || undefined} onClick={(event) => {
          if (locked || !result.ok) return
          if (compact && event.currentTarget.ownerDocument.activeElement === event.currentTarget) lastButton.current = event.currentTarget
          perform(action, result.changes)
        }}>{reply && <Sparkles size={12} aria-hidden="true" />}{action.label}</button>
      {reply && <span id={`${note}-reply`} className="sr-only">{reply}</span>}
      {summary && <small id={`${note}-effect`} className="status-action-effect">{summary}</small>}
      {!result.ok && <small id={note} className="hint">{result.reason}</small>}
    </div>
  }
  return <div className="status-action-group" ref={group} tabIndex={compact ? -1 : undefined} role="group" aria-label={fromReply ? '本轮按钮' : '面板动作'}>
    <div className="status-action-list" data-compact={compact || undefined}>
      {(compact ? ready : items).map(button)}
      {compact && !ready.length && <span className="status-actions-empty">暂无可用动作</span>}
    </div>
    {!!unavailable.length && <details className="status-unavailable-actions" data-kind="unavailable-actions">
      <summary>暂不可用<span>{unavailable.length}</span></summary>
      <div className="status-action-list" data-compact="true">{unavailable.map(button)}</div>
    </details>}
  </div>
}

export function statusReplyActionTrial(design: StatusPanel, values: StatusValues, locked = false): StatusPanelButtons | undefined {
  const allowed = statusModelActions(design)
  const examples: StatusAction[] = [
    { id: 'check_detail', label: '查看详情', effect: { kind: 'chat.send', text: '请介绍这项内容的细节。' } },
    { id: 'draft_suggestion', label: '起草回复', effect: { kind: 'chat.draft', text: '我已看过这项内容，想再确认一下细节。' } },
    { id: 'direct_reply', label: '继续说明', effect: { kind: 'chat.generate' } },
  ]
  if (allowed.includes('status.change')) {
    const field = design.fields.find(statusFieldAllowsModelAction)
    if (field) {
      const current = values[field.id]
      const change: Extract<PanelActionEffect, { kind: 'status.change' }>['changes'][number] = {
        field: field.id,
        value: field.kind === 'number' ? current === field.min ? statusNumberMax(field, values) : field.min
          : field.kind === 'choice' ? field.choices.find(choice => choice !== current)!
          : field.kind === 'text' ? current ? '' : '示例备注' : Array.isArray(current) && current.length ? [] : ['示例事项'],
      }
      examples.push({ id: 'change_preview', label: `调整${field.label}`, effect: { kind: 'status.change', changes: [change] } })
    }
  }
  const available = examples.filter(action => allowed.includes(statusActionEffect(action).kind))
  if (!available.length) return undefined
  const ids = statusActionSlots(design.layout).filter(slot => slot.source === 'reply').flatMap(slot => slot.ids ?? []).slice(0, 4)
  const placed = ids.map((id, index) => available.find(action => action.id === id) ?? { ...available[index % available.length], id, label: `示例 · ${id}` })
  const actions = [...placed, ...available.filter(action => !ids.includes(action.id))].slice(0, 4)
  return { actions, render: items => <StatusReplyActionTrial design={design} values={values} actions={items} locked={locked} /> }
}

function StatusReplyActionTrial({ design, values, actions, locked }: { design: StatusPanel; values: StatusValues; actions: StatusAction[]; locked: boolean }) {
  const [picked, setPicked] = useState('')
  return <>
    <StatusActionList design={design} values={values} actions={actions} locked={locked} fromReply preview perform={({ label }) => setPicked(label)} />
    <p className="hint" role="status">{picked ? `试用点击：${picked}。未执行。` : '预览按钮仅用于试点。'}</p>
  </>
}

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
    <StatusPanelContent design={design} sources={content} resources={resources} name={name} values={values} controls={design.actions?.length || statusModelActions(design).length ? {
      reply: statusReplyActionTrial(design, values),
      fixed: design.actions && { actions: design.actions, render: actions => <StatusActionList design={design} values={values} actions={actions} locked={false} preview perform={(action, changes) => {
        setValues({ ...values, ...Object.fromEntries(changes.map(({ field, value }) => [field, value])) })
        setTrial([...trial, { id: crypto.randomUUID(), label: action.label, event: statusActionEvent(action), changes }])
      }} /> },
    } : undefined} />
    {!!trial.length && <div className="status-action-log" aria-live="polite"><StatusActionHistory design={design} records={trial.slice(-5).reverse()} /></div>}
    <details><summary>调整试用数据</summary><div className="status-control-grid">
      {design.fields.map((field) => <StatusValueControl key={field.id} field={field} value={values[field.id]} preview change={(raw) => {
        const value = statusControlValue(field, raw)
        if (validStatusValue(field, value)) { setValues({ ...values, [field.id]: value }); setTrial([]) }
      }} />)}
    </div></details>
    {issue && <p className="hint" role="status">{issue}</p>}
    <details><summary>查看试用状态如何进入对话</summary><pre tabIndex={0}>{statusContextText(design, values, trial)}</pre></details>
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
  const lastAction = panel.actions?.at(-1)
  return <StatusPanelContent design={panel.design} sources={panel.content} resources={panel.resources} values={panel.values} name={panel.name} controls={{
    fixed: !editing && panel.design.actions ? { actions: panel.design.actions,
      render: (actions, placed) => <StatusActionList design={panel.design} values={panel.values} actions={actions} locked={locked || blocked} compact={!placed} perform={(action) => perform(action)} />,
    } : undefined,
    reply: !editing && replyActions ? { actions: replyActions, render: (actions, placed) => <>
      {!placed && <strong>本轮按钮</strong>}
      <StatusActionList design={panel.design} values={panel.values} actions={actions} locked={locked || blocked} fromReply perform={(action) => perform(action, runId)} />
    </> } : undefined,
    notice: !editing && error && <p className="error-box status-operation-error" role="alert">{error}</p>,
    details: <>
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

export const initialStatusId = 'initial-status-panel'
export const currentStatusId = (instanceId: string) => `current-status-${instanceId}`

export function StartingStatusPanel({ panels, selectedId, select, locked, operations }: {
  panels: { panel: StatusPanelView; owner: string | null }[]; selectedId?: string; select: (id: string) => void
  locked: boolean; operations: StatusPanelOperations
}) {
  const { panel, owner } = panels.find(({ panel }) => panel.instanceId === selectedId) ?? panels[0]
  return <section id={initialStatusId} tabIndex={-1} aria-label="初始状态面板" className="status-start-panel">
    <div className="status-start-header">
      <h3 className={panel.design.css && !owner ? 'sr-only' : undefined}>{owner ? `${owner} · ${panel.name}` : panel.name}</h3>
      {panels.length > 1 && <label>查看成员<select value={panel.instanceId} onChange={(event) => select(event.target.value)}>
        {panels.map(({ panel, owner }) => <option key={panel.instanceId} value={panel.instanceId}>{owner} · {panel.name}</option>)}
      </select></label>}
    </div>
    <CurrentStatusContent key={`${panel.instanceId}:${panel.groupId}`} panel={panel} locked={locked} operations={operations} />
  </section>
}
