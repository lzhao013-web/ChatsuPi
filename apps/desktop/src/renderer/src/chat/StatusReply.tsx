import { useId, useState } from 'react'
import { ArrowRight, ChevronRight } from 'lucide-react'
import type { ChatCommand, Session } from '@chatsupi/core/chat-contracts'
import { validStatusValue, type StatusPanelView, type StatusTurnView, type StatusValues } from '@chatsupi/core/status-panel'
import { Button } from '../components/ui/button'
import { StatusPanelContent, StatusValueControl, statusControlValue } from './StatusPanel'

const format = (value: StatusValues[string]) => Array.isArray(value) ? value.join('、') || '—' : String(value) || '—'

export type StatusReplyView = { section: 'panel' | 'changes'; expanded: boolean }
type StatusProps = { panel: StatusPanelView; session: Session; send: (command: ChatCommand) => void }

function StatusValueEditor({ panel, session, send }: StatusProps) {
  const [draft, setDraft] = useState<StatusValues | null>(null)
  const { values, design: { fields } } = panel
  if (!draft) return <button type="button" className="text-button" onClick={() => setDraft(values)}>编辑当前状态</button>
  const changes = fields.flatMap((field) => {
    const next = statusControlValue(field, draft[field.id] ?? values[field.id])
    return JSON.stringify(next) === JSON.stringify(values[field.id]) ? [] : [{ field: field.id, value: next }]
  })
  const invalid = changes.some(({ field, value }) => !validStatusValue(fields.find(({ id }) => id === field)!, value))
  return <>
    <div className="status-control-grid">
      {fields.map((field) => <StatusValueControl key={field.id} field={field} value={draft[field.id] ?? values[field.id]} change={(value) => setDraft({ ...draft, [field.id]: value })} />)}
    </div>
    {invalid && <p className="error-box" role="alert">请检查数值范围、列表项数或文字长度。</p>}
    <div className="status-current-actions">
      <Button type="button" disabled={invalid || !changes.length} onClick={() => { send({ type: 'status.edit', sessionId: session.id, version: session.version, instanceId: panel.instanceId, groupId: panel.groupId, changes }); setDraft(null) }}>保存状态</Button>
      <Button type="button" variant="secondary" onClick={() => setDraft(null)}>取消</Button>
    </div>
  </>
}

export function InitialStatus({ panel, session, send, locked }: StatusProps & { locked: boolean }) {
  const [open, setOpen] = useState(false)
  return <details className="context-disclosure context-initial-status" onToggle={event => {
    if (event.target === event.currentTarget) setOpen(event.currentTarget.open)
  }}>
    <summary>初始状态 · {panel.name}</summary>
    {open && <><StatusPanelContent design={panel.design} values={panel.values} name={panel.name} />
      {!locked && <StatusValueEditor {...{ panel, session, send }} />}</>}
  </details>
}

export function StatusReply({ panel, turn, session, send, locked, currentView }: StatusProps & {
  turn: StatusTurnView; locked: boolean; currentView?: { view: StatusReplyView; change: (view: StatusReplyView) => void }
}) {
  const id = useId()
  const [historyView, setHistoryView] = useState<StatusReplyView>({ section: 'panel', expanded: false })
  const current = !!currentView
  const view = currentView?.view ?? historyView
  const changeView = currentView?.change ?? setHistoryView
  const values = current ? panel.values : turn.values
  const diff = panel.design.fields.flatMap(({ id, label }) => {
    const before = turn.base[id], after = values[id]
    return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ id, label, before, after }]
  })
  const target = { sessionId: session.id, version: session.version }
  const actionable = current && !locked && turn.state !== 'pending'
  const sections: { key: StatusReplyView['section']; label: string }[] = [
    { key: 'panel', label: `状态栏 · ${panel.name}` }, { key: 'changes', label: `状态变化${turn.state === 'applied' || diff.length ? ` · ${diff.length} 项` : ''}` },
  ]
  const section = view.section
  const arrowLabel = view.expanded ? '收起状态栏与变化' : '展开状态栏与变化'
  return <div className="status-reply-panel reading-disclosure">
    <div className="status-reply-switch">
      <button type="button" className="status-reply-arrow" aria-label={arrowLabel} title={arrowLabel} aria-expanded={view.expanded}
        aria-controls={`${id}-${section}`} onClick={() => changeView({ ...view, expanded: !view.expanded })}>
        <ChevronRight size={12} className={view.expanded ? 'is-expanded' : undefined} aria-hidden="true" />
      </button>
      <div className="status-reply-tabs" role="tablist" aria-label="状态栏与变化" onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        const next = event.key === 'Home' ? 'panel' : event.key === 'End' ? 'changes' : section === 'panel' ? 'changes' : 'panel'
        event.preventDefault()
        changeView({ ...view, section: next })
        event.currentTarget.querySelector<HTMLButtonElement>(`[data-status-tab="${next}"]`)?.focus()
      }}>
        {sections.map(({ key, label }) => <button key={key} type="button" role="tab" id={`${id}-${key}-tab`} data-status-tab={key}
          aria-controls={`${id}-${key}`} aria-selected={section === key} tabIndex={section === key ? 0 : -1}
          title={label} onClick={() => changeView({ ...view, section: key })}><span>{label}</span></button>)}
      </div>
    </div>
    {turn.state === 'pending' && <div className="status-current-actions"><span role="status" className="hint">正在结算状态</span>{current && !locked && <Button type="button" variant="secondary" onClick={() => send({ type: 'stop', sessionId: session.id, runId: turn.runId })}>停止结算</Button>}</div>}
    {turn.state === 'failed' && <>
      <p className="warning-box status-current-notice" role={current ? 'alert' : undefined}>状态未结算：{turn.issue}</p>
      {actionable && <div className="status-current-actions">
        {turn.retryable && <Button type="button" variant="secondary" onClick={() => send({ type: 'status.retry', ...target, runId: turn.runId })}>只重试结算</Button>}
        <Button type="button" variant="secondary" onClick={() => send({ type: 'status.skip', ...target, runId: turn.runId })}>跳过，保留原状态</Button>
      </div>}
    </>}
    {turn.state === 'skipped' && <p className="hint status-current-notice">已跳过本轮结算</p>}
    <div id={`${id}-changes`} role="tabpanel" aria-labelledby={`${id}-changes-tab`} tabIndex={0} hidden={!view.expanded || section !== 'changes'} className="thinking-text">
      {diff.length ? <dl className="status-change-list">{diff.map(({ id, label, before, after }) => <div key={id}>
        <dt>{label}</dt>{' '}
        <dd>{format(before)} <ArrowRight size={12} aria-hidden="true" /><span className="sr-only">改为</span> {format(after)}</dd>
      </div>)}</dl> : <p>{turn.state === 'applied' ? '本轮没有状态变化。' : '本轮没有已应用的状态变化。'}</p>}
    </div>
    <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-panel-tab`} className="status-reply-body" hidden={!view.expanded || section !== 'panel'}>
      {(!panel.design.css || (view.expanded && section === 'panel')) && <StatusPanelContent design={panel.design} values={values} name={panel.name} />}
      {actionable && turn.state !== 'failed' && <StatusValueEditor {...{ panel, session, send }} />}
    </div>
  </div>
}
