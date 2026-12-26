import { useId, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import type { ChatCommand, Session } from '@chatsupi/core/chat-contracts'
import type { StatusPanelView, StatusValues } from '@chatsupi/core/status-panel'
import { StatusActionHistory, StatusValueEditor } from './StatusActions'
import { StatusChoices } from './StatusDock'
import { ActivityToggle, useActivityExpansion } from './ActivityToggle'
import { StatusPanelContent } from './StatusPanel'
import type { PanelSnapshot } from './useSessionPanels'

const format = (value: StatusValues[string] | undefined) => value === undefined ? '未记录' : Array.isArray(value) ? value.join('、') || '—' : String(value) || '—'

type StatusProps = { panel: StatusPanelView; session: Session; send: (command: ChatCommand) => void }

function StatusEditToggle({ panel, session, send }: StatusProps) {
  const [open, setOpen] = useState(false)
  if (!open) return <button type="button" className="text-button" onClick={() => setOpen(true)}>编辑当前状态</button>
  return <StatusValueEditor panel={panel} close={() => setOpen(false)} save={(changes) => send({ type: 'status.edit', sessionId: session.id,
    version: session.version, memberId: panel.memberId, instanceId: panel.instanceId, groupId: panel.groupId, changes })} />
}

export function InitialStatus({ panel, session, send, locked }: StatusProps & { locked: boolean }) {
  const [open, setOpen] = useState(false)
  return <details className="context-disclosure context-initial-status" onToggle={event => {
    if (event.target === event.currentTarget) setOpen(event.currentTarget.open)
  }}>
    <summary>初始状态 · {panel.label}</summary>
    {open && <><StatusPanelContent design={panel.design} sources={panel.content} resources={panel.resources} values={panel.values} name={panel.name} />
      {!!panel.design.fields.length && !locked && <StatusEditToggle {...{ panel, session, send }} />}</>}
  </details>
}

function changes({ panel, turn }: PanelSnapshot) {
  return panel.design.fields.flatMap(({ id, label }) => {
    const before = turn.base[id], after = turn.values[id]
    return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ id, label, before, after }]
  })
}

export function StatusReply({ snapshots, nested = false, direct = false }: { snapshots: PanelSnapshot[]; nested?: boolean; direct?: boolean }) {
  const id = useId()
  const [expanded, expand] = useActivityExpansion(direct)
  const [selection, select] = useState('changes')
  const selected = snapshots.find(item => item.panel.instanceId === selection)
  const items = snapshots.map(item => ({ ...item, diff: changes(item) }))
  const count = items.reduce((n, item) => n + item.diff.length, 0)
  return <div className={nested ? 'execution-step' : 'status-reply-panel reading-disclosure'}>
    <div className="status-dock-nav">
      {!direct && <ActivityToggle variant={nested ? 'step' : 'activity'} expanded={expanded} controls={id} toggle={() => expand(!expanded)}>
        <span>状态变化</span>{!nested && count > 0 && <span className="activity-status">{count} 项</span>}
      </ActivityToggle>}
      {expanded && <StatusChoices label="查看本轮记录" selected={selected?.panel.instanceId ?? 'changes'} select={select}
        items={[{ id: 'changes', label: nested && count ? `变化明细 · ${count} 项` : '变化明细' }, ...items.map(({ panel }) => ({ id: panel.instanceId, label: `${panel.label}快照` }))]} />}
    </div>
    <div id={id} hidden={!expanded} className={selected ? 'status-reply-body' : 'thinking-text'} tabIndex={expanded ? 0 : undefined}>
      {expanded && (selected ? <StatusPanelContent key={selected.panel.instanceId} design={selected.panel.design} sources={selected.turn.content}
        resources={selected.turn.resources} values={selected.turn.values} name={selected.panel.name} historical />
        : items.map(({ panel, turn, diff }) => <section key={panel.instanceId} className="status-snapshot">
          {items.length > 1 && <h4>{panel.label}</h4>}
          {!!turn.actions?.length && <section className="status-action-log" aria-label="面板动作记录">
            <h4>面板动作记录</h4>
            <StatusActionHistory design={panel.design} records={turn.actions} />
          </section>}
          {diff.length ? <dl className="status-change-list">{diff.map(({ id, label, before, after }) => <div key={id}>
            <dt>{label}</dt>{' '}
            <dd>{format(before)} <ArrowRight size={14} aria-hidden="true" /><span className="sr-only">改为</span> {format(after)}</dd>
          </div>)}</dl> : <p>{turn.state === 'applied' ? '本轮没有状态变化。' : '本轮没有已应用的状态变化。'}</p>}
          {turn.previousIssues?.map((issue, index) => <p key={index}>第 {index + 1} 次结算未完成：{issue}</p>)}
          {turn.issue && <p>{turn.issue}</p>}
          {turn.optionsIssue && <p>{turn.optionsIssue}</p>}
        </section>))}
    </div>
  </div>
}
