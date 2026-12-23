import { useId, useLayoutEffect, useRef } from 'react'
import { CircleAlert } from 'lucide-react'
import { Button } from '../components/ui/button'
import { ActivityToggle } from './ActivityToggle'
import type { ChatCommand, Session } from '@chatsupi/core/chat-contracts'
import { CurrentStatusContent, panelKey } from './StatusActions'
import type { PanelChoice, useSessionPanels } from './useSessionPanels'

type Choice = { id: string; label: string; warning?: boolean }

export function StatusChoices({ label, items, selected, select }: {
  label: string; items: Choice[]; selected: string; select: (id: string) => void
}) {
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = strip.current
    const button = row?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!row || !button) return
    const left = button.offsetLeft, right = left + button.offsetWidth
    if (left < row.scrollLeft) row.scrollLeft = left
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth
  }, [selected])
  const counts = new Map<string, number>()
  return <div ref={strip} className="status-choice-strip" role="group" aria-label={label} onKeyDown={event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const index = items.findIndex(item => item.id === selected)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length
    event.preventDefault()
    select(items[next].id)
    event.currentTarget.querySelectorAll('button')[next].focus({ preventScroll: true })
  }}>
    <div className="status-reply-switch status-choices">
      {items.map(item => {
        const number = (counts.get(item.label) ?? 0) + 1
        counts.set(item.label, number)
        const title = number === 1 ? item.label : `${item.label} #${number}`
        return <button type="button" key={item.id} title={title} aria-pressed={selected === item.id}
          tabIndex={selected === item.id ? 0 : -1} onClick={() => select(item.id)}>
          <span>{title}</span>{item.warning && <CircleAlert size={13} aria-label="未结算" />}
        </button>
      })}
    </div>
  </div>
}

function failed(item: PanelChoice) { return item.panel.current?.state === 'failed' }

export function StatusDock({ panels, session, send, locked }: {
  panels: ReturnType<typeof useSessionPanels>; session: Session; send: (command: ChatCommand) => void; locked: boolean
}) {
  const body = useId()
  const { actionPanels: all, selected, statusOperations, show, expanded } = panels
  if (!selected || !statusOperations) return null
  const { panel, ownerId } = selected
  const owners = [...new Set(all.map(item => item.ownerId))]
  const owned = all.filter(item => item.ownerId === ownerId)
  const instances = [...new Set(owned.map(item => item.panel.instanceId))]
  const perspectives = owned.filter(item => item.panel.instanceId === panel.instanceId)
  const showPerspective = perspectives.length > 1 && perspectives.some(({ panel: p }) => p.hasMemberFields || p.content || p.resources ||
    p.design.actions?.length || p.actions?.length || p.replyActions?.length || p.current?.issue || p.current?.optionsIssue)
  const choose = (items: PanelChoice[]) => show(true, (items.find(i => i.panel.memberId && i.panel.memberId === panel.memberId)
    ?? items.find(failed) ?? items.find(i => i.panel.replyActions?.length) ?? items[0]).panel)
  const turn = panel.current
  const pending = all.find(item => item.panel.current?.state === 'pending')?.panel.current
  const toggle = expanded ? '收起状态面板' : '展开状态面板'
  const single = owners.length === 1 && instances.length === 1
  const title = [selected.owner, panel.label].filter(Boolean).join(' · ')
  const skipped = turn?.state === 'skipped' ? '已跳过本轮结算' : undefined
  const disclosure = <ActivityToggle title={toggle} aria-label={toggle} aria-description={single ? skipped : undefined} expanded={expanded} controls={body} toggle={() => show(!expanded)}>
    {single && <span>{title}</span>}
    {single && skipped && <span className="activity-status">{skipped}</span>}
  </ActivityToggle>
  const problems = all.filter(item => failed(item) && item !== selected)
  const first = !all.some(item => item.panel.current || item.panel.previousTurn)
  return <section id="session-status" tabIndex={-1} aria-label={first ? '初始状态面板' : `当前状态面板 · ${panel.name}`} className="status-start-panel status-dock">
    <div className="status-dock-nav">
      {single ? <h3 aria-label={title}>{disclosure}</h3> : disclosure}
      {owners.length > 1 && <StatusChoices label="面板归属" selected={ownerId} items={owners.map(id => {
        const choices = all.filter(item => item.ownerId === id)
        return { id, label: choices[0].owner, warning: choices.some(failed) }
      })} select={id => choose(all.filter(item => item.ownerId === id))} />}
      {instances.length > 1 ? <StatusChoices label="切换状态面板" selected={panel.instanceId} items={instances.map(id => {
        const choices = owned.filter(item => item.panel.instanceId === id)
        return { id, label: choices[0].panel.label, warning: choices.some(failed) }
      })} select={id => choose(owned.filter(item => item.panel.instanceId === id))} />
        : owners.length > 1 && <span className="status-dock-name" title={panel.label}>{panel.label}</span>}
      {!single && skipped && <span className="activity-status">{skipped}</span>}
      {showPerspective && <div className="status-perspectives">
        <span>成员视角</span>
        <StatusChoices label="场景面板的成员视角" selected={panel.memberId!} items={perspectives.map(item => ({ id: item.panel.memberId!, label: item.member, warning: failed(item) }))}
          select={id => choose(perspectives.filter(item => item.panel.memberId === id))} />
      </div>}
    </div>
    {pending && <div className="status-current-actions"><span className="hint" role="status">正在处理本轮状态与选项</span>
      <Button type="button" variant="secondary" size="sm" onClick={() => send({ type: 'stop', sessionId: session.id, runId: pending.runId })}>停止处理</Button></div>}
    {!!problems.length && <div className="status-current-actions" role="alert">{problems.map(item => <Button key={panelKey(item.panel)} type="button" variant="danger-soft" size="sm" onClick={() => show(true, item.panel)}>
      {[item.member, item.panel.label].filter(Boolean).join(' · ')} 未结算</Button>)}</div>}
    {all.map(({ panel }) => panel.previousTurn?.state === 'failed' && <p key={panelKey(panel)} className="warning-box status-current-notice" role="alert">
      {panel.label} · 此前版本未结算：{panel.previousTurn.issue}
    </p>)}
    {turn?.state === 'failed' && <>
      <p className="warning-box status-current-notice" role="alert">状态未结算：{turn.issue}</p>
      <div className="status-current-actions">
        {turn.retryable && <Button type="button" variant="secondary" size="sm" disabled={locked || !!pending} onClick={() => send({ type: 'status.retry', sessionId: session.id, version: session.version, instanceId: panel.instanceId, runId: turn.runId })}>只重试结算</Button>}
        <Button type="button" variant="secondary" size="sm" disabled={locked || !!pending} onClick={() => send({ type: 'status.skip', sessionId: session.id, version: session.version, instanceId: panel.instanceId, runId: turn.runId })}>跳过，保留原状态</Button>
      </div>
    </>}
    {turn?.optionsIssue && <p className="hint status-current-notice" role="status">{turn.optionsIssue}</p>}
    <div id={body} hidden={!expanded} className="status-reply-body">
      <CurrentStatusContent key={`${panelKey(panel)}:${panel.groupId}`} panel={panel} locked={locked || !!pending} operations={statusOperations} />
    </div>
  </section>
}
