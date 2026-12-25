import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Copy, Ellipsis, Plus, Search, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../components/ui/button'
import { OrderActions } from '../components/ui/settings'
import { useActionPopover } from '../components/ui/use-action-popover'
import './rule-list.css'

type Named = { name: string; enabled?: boolean; id?: string }
type Summary = {
  summary: string; detail?: string; issue?: string; keywords?: string[]; target?: string; referenced?: boolean
}
const statuses = { all: '全部', enabled: '启用', disabled: '停用', issue: '异常' }
type Status = keyof typeof statuses

export function copyRuleName(items: Named[], source: string, limit: number) {
  const taken = new Set(items.map(item => item.name.trim()))
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? ' 副本' : ` 副本 ${i}`
    const name = source.trim().slice(0, limit - suffix.length).trimEnd() + suffix
    if (!taken.has(name.trim())) return name
  }
}

function RowActions({ kind, copy, remove }: { kind: string; copy?: () => void; remove?: () => void }) {
  const { activate, triggerProps, panelProps } = useActionPopover()
  return <>
    <IconButton {...triggerProps} aria-label={`${kind}操作`} title={`${kind}操作`}><Ellipsis size={16} /></IconButton>
    <div {...panelProps} className="module-workbench-actions rule-actions">
      <button type="button" disabled={!copy} onClick={() => copy && activate(copy)}><Copy size={14} />复制{kind}</button>
      <button type="button" className="danger-button" disabled={!remove} title={!remove ? '请先解除规则引用' : undefined} onClick={() => remove && activate(remove)}><Trash2 size={14} />删除{kind}</button>
    </div>
  </>
}

export function RuleList<T extends Named>({ label, items, change, create, describe, editor, placeholder, schemes = false, limit, targets, action }: {
  label: string; items: T[]; change: (items: T[]) => void; create: (source?: T) => T
  describe: (item: T) => Summary; editor: (item: T, index: number) => ReactNode; placeholder: string
  schemes?: boolean; limit?: number; targets?: Record<string, string>; action?: (item: T) => ReactNode
}) {
  const [editing, edit] = useState<number | null>(null)
  const [query, search] = useState(''), [status, filter] = useState<Status>('all'), [target, select] = useState('')
  const list = useRef<HTMLDivElement>(null), prefix = useId()
  const focus = useRef<'new' | { index: number; direction: -1 | 1 } | null>(null)
  const kind = schemes ? '方案' : '规则', full = limit !== undefined && items.length >= limit
  const needle = query.trim().toLowerCase(), filtered = !!needle || status !== 'all' || !!target
  const clear = () => { search(''); filter('all'); select(''); edit(null) }
  const rows = useMemo(() => items.map((item, index) => ({ item, index, ...describe(item) })), [items, describe])
  const counts = { all: rows.length, enabled: 0, disabled: 0, issue: 0 }
  for (const row of rows) {
    counts[row.item.enabled === false ? 'disabled' : 'enabled']++
    if (row.issue) counts.issue++
  }
  // 编辑中即使改掉了搜索词或修复了异常，也等收起后再移出筛选结果。
  const visible = rows.filter(({ item, index, summary, detail, keywords, issue, target: scope }) => {
    if (index === editing) return true
    if (target && target !== scope) return false
    if (status === 'issue' && !issue) return false
    if (status === 'enabled' && item.enabled === false) return false
    if (status === 'disabled' && item.enabled !== false) return false
    return !needle || [item.name, summary, detail, ...(keywords ?? [])].some(text => text?.toLowerCase().includes(needle))
  })
  useLayoutEffect(() => {
    const target = focus.current
    if (!target) return
    focus.current = null
    if (target === 'new') {
      const field = list.current!.querySelector<HTMLInputElement>('.rule-editor input')!
      field.focus({ preventScroll: true }); field.select()
      field.scrollIntoView({ block: 'center' })
    } else {
      const head = list.current!.children[target.index].querySelector<HTMLElement>('.rule-head')!
      const control = head.querySelector<HTMLButtonElement>(target.direction < 0 ? '.rule-order button:first-child' : '.rule-order button:last-child')!
      control.focus({ preventScroll: true }); head.scrollIntoView({ block: 'nearest' })
    }
  }, [items])
  const insert = (source?: number) => {
    const index = source === undefined ? items.length : source + 1
    const next = [...items]
    next.splice(index, 0, create(source === undefined ? undefined : items[source]))
    clear(); edit(index); focus.current = 'new'; change(next)
  }
  const remove = (index: number) => {
    if (editing !== null && editing >= index) edit(editing === index ? null : editing - 1)
    change(items.filter((_, i) => i !== index))
  }
  const move = (from: number, direction: -1 | 1) => {
    const to = from + direction, next = [...items]
    focus.current = { index: to, direction }
    next.splice(to, 0, ...next.splice(from, 1))
    if (editing === from) edit(to)
    else if (editing === to) edit(from)
    change(next)
  }
  return <section className="rule-list" aria-label={label}>
    <div className="module-list-field-head"><strong>{label} · {items.length}{limit && ` / ${limit}`}</strong>
      <Button size="sm" variant="tinted" disabled={full} onClick={() => insert()}><Plus size={14} />添加{kind}</Button>
    </div>
    {(items.length > 1 || filtered) && <div className="rule-filters">
      <label className="ui-search"><Search size={14} aria-hidden="true" />
        <input type="search" aria-label={`筛选${label}`} placeholder={placeholder} value={query} onChange={e => { search(e.target.value); edit(null) }} />
      </label>
      {targets && <select aria-label="筛选作用范围" value={target} onChange={e => { select(e.target.value); edit(null) }}>
        <option value="">全部用途</option>{Object.entries(targets).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
      </select>}
      {(!schemes || counts.issue > 0 || status === 'issue') && <div className="flex flex-wrap gap-1.5" role="group" aria-label={`按${kind}状态筛选`}>
        {(Object.keys(statuses) as Status[]).map(key => {
          if (schemes && (key === 'enabled' || key === 'disabled') || key === 'issue' && !counts.issue && key !== status) return null
          return <button type="button" className="ui-chip" key={key} aria-pressed={status === key} onClick={() => { filter(key); edit(null) }}>{statuses[key]} {counts[key]}</button>
        })}
      </div>}
    </div>}
    {filtered && <div className="hint flex flex-wrap items-center gap-2">
      <span>{visible.length ? `显示 ${visible.length} 项${schemes ? '' : ' · 清除筛选后可调序'}` : `没有匹配的${kind}`}</span>
      <button type="button" className="text-button" onClick={clear}>清除筛选</button>
    </div>}
    <div ref={list}>{visible.map(({ item, index, summary, detail, issue, referenced }) => {
      const name = `${kind} #${index + 1}`, open = editing === index, title = item.name.trim() || `未命名${kind}`
      const summaryId = `${prefix}-${index}`
      return <section key={item.id ?? index} className="rule-row" aria-label={name}>
        <div className="rule-head">
          <button type="button" className="rule-toggle" aria-expanded={open} aria-label={`编辑${kind}：${title}`} aria-describedby={summaryId} onClick={() => edit(open ? null : index)}>
            <ChevronRight size={15} aria-hidden="true" />
            <span className="rule-summary" id={summaryId}>
              <strong title={title}><span>{index + 1}.</span> {title}</strong>
              <small title={summary}>{summary}</small>
              {detail && <small title={detail}>{detail}</small>}
              {issue && <span className="rule-issue">{issue}</span>}
            </span>
          </button>
          <div className="module-list-item-actions">
            {action?.(item)}
            {!schemes && <>
              <input type="checkbox" className="settings-switch" aria-label="启用规则" title={`启用规则：${title}`} checked={item.enabled !== false}
                onChange={e => change(items.map((r, i) => i === index ? { ...r, enabled: e.target.checked } : r))} />
              {!filtered && items.length > 1 && <span className="rule-order flex">
                <OrderActions index={index} count={items.length} name={name} keepFocus move={direction => move(index, direction)} />
              </span>}
            </>}
            <RowActions kind={kind} copy={full ? undefined : () => insert(index)} remove={referenced ? undefined : () => remove(index)} />
          </div>
        </div>
        {open && <div className="rule-editor">{editor(item, index)}</div>}
      </section>
    })}</div>
  </section>
}
