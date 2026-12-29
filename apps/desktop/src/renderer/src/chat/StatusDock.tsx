import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert } from 'lucide-react'
import { useActionPopover } from '../components/ui/use-action-popover'
import { Button } from '../components/ui/button'
import { ActivityToggle } from './ActivityToggle'
import type { ChatCommand, Session } from '@chatsupi/core/chat-contracts'
import { CurrentStatusContent, panelKey } from './StatusActions'
import type { PanelChoice, useSessionPanels } from './useSessionPanels'

type Choice = { id: string; label: string }

function numberedLabels() {
  const counts = new Map<string, number>()
  return (label: string) => {
    const number = (counts.get(label) ?? 0) + 1
    counts.set(label, number)
    return number === 1 ? label : `${label} #${number}`
  }
}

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
  const name = numberedLabels()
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
        const title = name(item.label)
        return <button type="button" key={item.id} title={title} aria-pressed={selected === item.id}
          tabIndex={selected === item.id ? 0 : -1} onClick={() => select(item.id)}>
          <span>{title}</span>
        </button>
      })}
    </div>
  </div>
}

function failed(item: PanelChoice) { return item.panel.current?.state === 'failed' }

function groupPanels(items: PanelChoice[], key: (item: PanelChoice) => string) {
  const groups = new Map<string, PanelChoice[]>()
  for (const item of items) {
    const id = key(item)
    const group = groups.get(id)
    if (group) group.push(item)
    else groups.set(id, [item])
  }
  return [...groups.values()]
}

function panelMenu(all: PanelChoice[], selected: PanelChoice) {
  const ownerName = numberedLabels()
  return groupPanels(all, item => item.ownerId).map(owned => {
    const owner = ownerName(owned[0].owner), panelName = numberedLabels()
    const panels = groupPanels(owned, item => item.panel.instanceId).map(views => {
      const { instanceId, label } = views[0].panel
      const title = panelName(label)
      const hasViews = views.length > 1 && views.some(({ panel: p }) => p.hasMemberFields || p.content || p.resources ||
        p.design.actions?.length || p.actions?.length || p.replyActions?.length || p.current?.issue || p.current?.optionsIssue)
      const memberName = numberedLabels()
      const members = hasViews ? views.map(item => ({ item, name: memberName(item.member) })) : []
      const current = views.includes(selected)
      const member = members.find(view => view.item === selected)
      const summary = [owner, title].filter(Boolean).join(' · ') + (member ? `（${member.name}视角）` : '')
      const target = views.find(item => item.panel.memberId === selected.panel.memberId) ?? views[0]
      return { instanceId, title, summary, current, members, target, warning: views.some(failed) }
    })
    return { id: owned[0].ownerId, owner, panels }
  })
}

function StatusPicker({ all, selected, expanded, body, show }: {
  all: PanelChoice[]; selected: PanelChoice; expanded: boolean; body: string; show: ReturnType<typeof useSessionPanels>['show']
}) {
  const active = useRef<HTMLButtonElement>(null)
  const { triggerProps, panelProps, activate } = useActionPopover(active)
  const [level, setLevel] = useState<{ membersOf?: string; returnTo?: string }>({})
  const groups = panelMenu(all, selected), entries = groups.flatMap(group => group.panels)
  const currentIndex = entries.findIndex(entry => entry.current)
  const current = entries[currentIndex]
  const submenu = entries.find(entry => entry.instanceId === level.membersOf && entry.members.length)
  const focusPanel = level.returnTo ?? current.instanceId
  const multiple = entries.length > 1
  const canChoose = multiple || current.members.length > 0
  const toggle = expanded ? '收起状态面板' : '展开状态面板'
  const skipped = selected.panel.current?.state === 'skipped' ? '已跳过本轮结算' : undefined
  const choose = (item: PanelChoice) => activate(() => show(true, item.panel))
  const changeLevel = (membersOf?: string) => {
    // 替换菜单项之前把焦点留在弹层内，避免移除当前按钮时触发失焦关闭。
    panelProps.ref.current!.focus({ preventScroll: true })
    setLevel({ membersOf, returnTo: submenu?.instanceId })
  }
  useLayoutEffect(() => {
    if (document.activeElement === panelProps.ref.current) active.current?.focus()
  }, [level, panelProps.ref])
  const summary = <span className="activity-status">
    <span className="status-picker-label truncate">{current.summary}</span>
    {skipped && <span>{skipped}</span>}
  </span>
  const switchLabel = `切换状态面板：${current.summary}`
  const picker = canChoose && <button type="button" {...triggerProps} aria-haspopup="menu"
    aria-label={switchLabel} title={switchLabel} aria-description={multiple ? `第 ${currentIndex + 1} 块，共 ${entries.length} 块` : undefined}>
    {summary}<ChevronDown size={12} aria-hidden="true" />
  </button>
  return <div className="status-dock-nav">
    <h3 aria-label={current.summary}>
      <ActivityToggle title={canChoose ? toggle : current.summary} aria-label={toggle} aria-description={skipped}
        expanded={expanded} controls={body} toggle={() => show(!expanded)} action={picker}>
        <span>状态面板</span>
        {multiple && <span className="tabular-nums">{currentIndex + 1}/{entries.length}</span>}
        {!canChoose && summary}
      </ActivityToggle>
    </h3>
    {canChoose && <div {...panelProps} className="status-picker-menu" role="menu" aria-label={submenu ? `${submenu.title} · 成员视角` : '切换状态面板'}
      onToggle={event => {
        panelProps.onToggle(event)
        if (event.newState === 'closed') setLevel({})
      }} onKeyDown={event => {
        if (submenu && (event.key === 'ArrowLeft' || event.key === 'Escape')) {
          event.preventDefault()
          changeLevel()
        } else panelProps.onKeyDown(event)
      }}>
      {submenu ? <>
        <button type="button" role="menuitem" aria-label="返回面板列表" onClick={() => changeLevel()}>
          <ChevronLeft size={14} aria-hidden="true" />{submenu.title} · 成员视角
        </button>
        {submenu.members.map(({ item, name }, index) => <button key={item.panel.memberId} type="button" role="menuitemradio"
          ref={(submenu.current ? item === selected : index === 0) ? active : undefined} aria-checked={item === selected} onClick={() => choose(item)}>
          <span>{name}</span>{failed(item) && <CircleAlert size={14} className="text-danger" aria-label="未结算" />}
          {item === selected && <Check size={14} className="ml-auto" aria-hidden="true" />}
        </button>)}
      </> : groups.map(group => <div key={group.id} role="group" aria-label={group.owner || undefined}>
        {group.owner && <div className="status-picker-owner">{group.owner}</div>}
        {group.panels.map(entry => {
          const nested = entry.members.length > 0
          return <button type="button" key={entry.instanceId} ref={entry.instanceId === focusPanel ? active : undefined}
            role={nested ? 'menuitem' : 'menuitemradio'} aria-haspopup={nested ? 'menu' : undefined}
            aria-checked={nested ? undefined : entry.current} aria-current={nested ? entry.current : undefined}
            onClick={() => nested ? changeLevel(entry.instanceId) : choose(entry.target)}
            onKeyDown={event => {
              if (nested && event.key === 'ArrowRight') { event.preventDefault(); changeLevel(entry.instanceId) }
            }}>
            <span>{entry.title}</span>{entry.warning && <CircleAlert size={14} className="text-danger" aria-label="未结算" />}
            {entry.current && <Check size={14} className="ml-auto" aria-hidden="true" />}
            {nested && <ChevronRight size={14} className={entry.current ? undefined : 'ml-auto'} aria-hidden="true" />}
          </button>
        })}
      </div>)}
    </div>}
  </div>
}

function issueSummary(issue?: string) {
  return issue && issue.length > 160 ? `${issue.slice(0, 160)}…（详情见本轮「状态变化」）` : issue
}

export function StatusDock({ panels, session, send, locked }: {
  panels: ReturnType<typeof useSessionPanels>; session: Session; send: (command: ChatCommand) => void; locked: boolean
}) {
  const body = useId()
  const { actionPanels: all, selected, statusOperations, show, expanded } = panels
  if (!selected || !statusOperations) return null
  const { panel } = selected, turn = panel.current
  const pending = all.find(item => item.panel.current?.state === 'pending')?.panel.current
  const problems = all.filter(item => failed(item) && item !== selected)
  const first = !all.some(item => item.panel.current || item.panel.previousTurn)
  return <section id="session-status" aria-label={first ? '初始状态面板' : `当前状态面板 · ${panel.name}`} className="status-start-panel status-dock">
    <StatusPicker {...{ all, selected, expanded, body, show }} />
    {pending && <div className="status-current-actions"><span className="hint" role="status">正在处理本轮状态与选项</span>
      <Button type="button" variant="secondary" size="sm" onClick={() => send({ type: 'stop', sessionId: session.id, runId: pending.runId })}>停止处理</Button></div>}
    {!!problems.length && <div className="status-current-actions" role="alert">{problems.map(item => <Button key={panelKey(item.panel)} type="button" variant="danger-soft" size="sm" onClick={() => show(true, item.panel)}>
      {[item.member, item.panel.label].filter(Boolean).join(' · ')} 未结算</Button>)}</div>}
    {all.map(({ panel }) => panel.previousTurn?.state === 'failed' && <p key={panelKey(panel)} className="warning-box status-current-notice" role="alert">
      {panel.label} · 此前版本未结算：{panel.previousTurn.issue}
    </p>)}
    {turn?.state === 'failed' && <>
      <p className="warning-box status-current-notice" role="alert">状态未结算：{issueSummary(turn.issue)}</p>
      <div className="status-current-actions">
        {turn.retryable && <Button type="button" variant="secondary" size="sm" disabled={locked || !!pending} onClick={() => send({ type: 'status.retry', sessionId: session.id, version: session.version, instanceId: panel.instanceId, runId: turn.runId })}>只重试结算</Button>}
        <Button type="button" variant="secondary" size="sm" disabled={locked || !!pending} onClick={() => send({ type: 'status.skip', sessionId: session.id, version: session.version, instanceId: panel.instanceId, runId: turn.runId })}>跳过，保留原状态</Button>
      </div>
    </>}
    {turn?.optionsIssue && <p className="hint status-current-notice" role="status">{issueSummary(turn.optionsIssue)}</p>}
    <div id={body} hidden={!expanded} className="status-reply-body">
      <CurrentStatusContent key={`${panelKey(panel)}:${panel.groupId}`} panel={panel} locked={locked || !!pending} operations={statusOperations} />
    </div>
  </section>
}
