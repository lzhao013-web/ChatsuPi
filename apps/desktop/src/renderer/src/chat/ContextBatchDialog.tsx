import { useMemo, useRef, useState } from 'react'
import { ChevronRight, Search, Undo2 } from 'lucide-react'
import { toolGroupIndex, type ChatCommand, type ChatInputPreview, type SessionChatState } from '@chatsupi/core/chat-contracts'
import { useToolMessages } from './ToolDetails'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'

const labels = { user: '用户', assistant: '助手', system: '系统', tool: '工具' }
const number = new Intl.NumberFormat('zh-CN')
type Participation = Extract<ChatCommand, { type: 'context.participation' }>
interface Row {
  id: string
  role: keyof typeof labels
  title: string
  text: string
  enabled: boolean
  tokens?: number
  reason?: string
  invalidPosition?: boolean
  detail?: string
}

// 预览里只有本次计入的来源有用量。按保存的消息和工具批次建表，排除后仍能选中原项。
function batchRows(state: SessionChatState, data: ChatInputPreview | null) {
  const sources = new Map(data?.ok ? data.sources.map(source => [source.id, source]) : [])
  const excluded = new Map(data?.ok ? data.excluded.map(source => [source.id, source.reason]) : [])
  const before = new Map<string | null, Row[]>()
  state.toolGroups.forEach((group, index) => {
    if (group.otherVersion) return
    const source = sources.get(group.id)
    const anchor = group.beforeMessageId
    const invalid = anchor !== null && state.messageEntries[anchor]?.mode.kind !== 'message'
    const key = invalid ? null : anchor
    const rows = before.get(key) ?? []
    const { names } = toolGroupIndex(group)
    rows.push({ id: group.id, title: `第 ${index + 1} 组工具记录`, role: 'tool', enabled: group.enabled,
      text: names.join('、') || '工具调用与结果', tokens: source?.tokens,
      invalidPosition: invalid, reason: invalid ? '位置失效，请在「工具与授权」中重新定位后再纳入。' : excluded.get(group.id),
      detail: source?.content })
    before.set(key, rows)
  })
  const rows: Row[] = []
  state.session.messages.forEach((message, index) => {
    const entry = state.messageEntries[message.id]
    const role = entry.mode.kind === 'system' ? 'system' : entry.mode.role
    const source = sources.get(entry.id)
    const images = message.images?.length ? `[${message.images.length} 张图片] ` : ''
    rows.push(...before.get(message.id) ?? [], {
      id: message.id, title: `第 ${index + 1} 条 · ${labels[role]}`, role, enabled: entry.enabled,
      text: `${message.speaker ? `${message.speaker.name}：` : ''}${images}${message.text || (images ? '' : '（空消息）')}`,
      tokens: source?.tokens, reason: excluded.get(entry.id),
    })
  })
  return rows.concat(before.get(null) ?? [])
}

export function ContextBatchDialog({ state, data, busy, save, back }: {
  state: SessionChatState; data: ChatInputPreview | null; busy: boolean
  save: (command: Participation) => Promise<void>; back: () => void
}) {
  const { session } = state
  const [query, setQuery] = useState('')
  const [role, setRole] = useState('')
  const [order, setOrder] = useState('history')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [selection, setSelection] = useState(new Set<string>())
  const anchor = useRef<string | null>(null)
  const [undo, setUndo] = useState<Participation | null>(null)
  const [error, setError] = useState('')
  const rows = useMemo(() => batchRows(state, data), [state, data])
  const searchTools = !!query.trim() && (!role || role === 'tool')
  const requested = rows.filter(row => row.role === 'tool' && row.detail === undefined && (searchTools || row.id === expanded))
  const raw = useToolMessages(session.id, requested.map(row => row.id))
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    const matches = rows.filter(row => (!role || row.role === role) && (!term || row.text.toLowerCase().includes(term)
      || (row.detail ?? raw.text?.[row.id])?.toLowerCase().includes(term)))
    if (order === 'tokens') matches.sort((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1))
    return matches
  }, [rows, query, role, order, raw.text])
  const searchPending = searchTools && (raw.loading || !!raw.error)
  const selectable = (row: Row) => !row.invalidPosition || row.enabled
  const selected = rows.filter(row => selection.has(row.id))
  const hidden = selected.length - visible.filter(row => selection.has(row.id)).length
  const tokens = selected.reduce((total, row) => total + (row.tokens ?? 0), 0)
  const changeSelection = (items: Row[], checked?: boolean) => {
    const next = new Set(selection)
    for (const row of items) {
      if (!selectable(row)) continue
      if (checked ?? !next.has(row.id)) next.add(row.id)
      else next.delete(row.id)
    }
    anchor.current = null
    setSelection(next)
    setError('')
  }
  const toggle = (index: number, checked: boolean, range: boolean) => {
    const start = range ? visible.findIndex(row => row.id === anchor.current) : -1
    changeSelection(start < 0 ? [visible[index]] : visible.slice(Math.min(start, index), Math.max(start, index) + 1), checked)
    anchor.current = visible[index].id
  }
  const submit = async (command: Participation, reverting = false) => {
    setError('')
    try {
      await save(command)
      const invalid = new Set(selected.filter(row => row.invalidPosition).map(row => row.id))
      const groupIds = command.groupIds.filter(id => !invalid.has(id))
      setUndo(!reverting && (command.messageIds.length || groupIds.length)
        ? { ...command, groupIds, version: command.version + 1, enabled: !command.enabled } : null)
      changeSelection(selected, false)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '整理上下文失败') }
  }
  const apply = (enabled: boolean) => {
    const changed = selected.filter(row => row.enabled !== enabled)
    void submit({ type: 'context.participation', sessionId: session.id, version: session.version, enabled,
      messageIds: changed.filter(row => row.role !== 'tool').map(row => row.id),
      groupIds: changed.filter(row => row.role === 'tool').map(row => row.id) })
  }
  const locked = busy || !data
  return <Dialog title="批量整理" className="input-preview-dialog input-batch-dialog" back={{ label: '返回上下文预览', action: back }}
    headerContent={<span className="hint ml-auto" role="status">{data?.ok ? `本次输入约 ${number.format(data.total)} Token` : data ? '估算不可用' : '正在估算…'}</span>}
    footer={<>
      {error && <p className="error-box" role="alert">{error}</p>}
      <div className="input-preview-footer">
        <div className="input-batch-count" role="status">已选 {selected.length} 项{hidden > 0 && `（含未显示的 ${hidden} 项）`}
          {selected.length > 0 && data?.ok && ` · 本次计入约 ${number.format(tokens)} Token`}
          {undo?.version === session.version && <button type="button" className="text-button" disabled={locked} onClick={() => void submit(undo, true)}>
            <Undo2 size={14} aria-hidden="true" />撤销上次{undo.enabled ? '排除' : '纳入'}（{undo.messageIds.length + undo.groupIds.length} 项）
          </button>}
        </div>
        <div className="app-dialog-actions">
          <Button type="button" variant="secondary" disabled={locked || !selected.some(row => !row.enabled)} onClick={() => apply(true)}>纳入上下文</Button>
          <Button type="button" variant="tinted" disabled={locked || !selected.some(row => row.enabled)} onClick={() => apply(false)}>排除上下文</Button>
        </div>
      </div>
    </>}>
    <div className="input-batch-toolbar">
      <div className="input-batch-filters">
        <label className="ui-search"><Search size={16} aria-hidden="true" /><input type="search" value={query} aria-label="搜索消息和工具历史" placeholder="搜索消息和工具历史"
          onChange={event => { anchor.current = null; setQuery(event.target.value) }} /></label>
        <select aria-label="筛选来源" value={role} onChange={event => { anchor.current = null; setRole(event.target.value) }}>
          <option value="">全部来源</option>{Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}{key === 'tool' ? '历史' : '消息'}</option>)}
        </select>
        <select aria-label="排序方式" value={order} onChange={event => { anchor.current = null; setOrder(event.target.value) }}>
          <option value="history">对话顺序</option><option value="tokens">Token 从多到少</option>
        </select>
      </div>
      <div className="input-preview-line">
        <span>共 {visible.length} 项 · 按住 Shift 连选</span>
        <div className="flex gap-3">
          <button type="button" className="text-button" disabled={searchPending || !visible.some(selectable)} onClick={() => changeSelection(visible, true)}>全选当前结果</button>
          <button type="button" className="text-button" disabled={searchPending || !visible.some(selectable)} onClick={() => changeSelection(visible)}>反选</button>
          <button type="button" className="text-button" disabled={!selection.size} onClick={() => changeSelection(selected, false)}>清空选择</button>
        </div>
      </div>
    </div>
    {session.scene && <p className="hint my-2">消息的调整对全体成员生效。工具历史只整理「{state.currentEntity.name}」的记录。</p>}
    {session.settings.toolHistoryMode === 'none' && rows.some(row => row.role === 'tool') && <p className="hint my-2">本会话不带历史工具调用。这里的工具选择会保存，但暂不发送。</p>}
    {raw.error && <p role="alert" className="error-box">{raw.error}</p>}
    {raw.loading && <p role="status">正在读取工具历史…</p>}
    {!searchPending && !visible.length && <p className="inspector-empty">{rows.length ? '没有匹配的消息或工具历史。' : '暂无可整理的消息和工具历史。'}</p>}
    {visible.map((row, index) => {
      const open = expanded === row.id
      const checked = selection.has(row.id)
      const status = row.invalidPosition ? '位置失效' : !row.enabled ? '已排除' : data?.ok && row.tokens === undefined ? '未计入' : null
      return <div key={row.id} className="input-batch-item" data-selected={checked || undefined}>
        <div className="input-batch-row">
          <label><input type="checkbox" aria-label={row.title} aria-description={`${row.text.slice(0, 100)} ${status ?? ''}`} checked={checked} disabled={busy || !selectable(row)}
            onChange={event => toggle(index, event.target.checked, event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey)} />
            <span className="input-batch-role" data-source={row.role === 'tool' ? 'tools' : row.role === 'system' ? 'system' : 'history'}>{row.title}</span>
            <span className="input-batch-text">{row.text.slice(0, 180)}</span>
            <span className="input-batch-usage" title={row.reason}>{status ?? (row.tokens === undefined ? '—' : `≈ ${number.format(row.tokens)}`)}</span>
          </label>
          <button type="button" className="icon-button" aria-label={`${open ? '收起' : '展开'}${row.title}`} aria-expanded={open} onClick={() => setExpanded(open ? null : row.id)}>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </div>
        {open && <div className="input-source-content">{row.reason && <p className="hint">{row.reason}</p>}<pre tabIndex={0}>{row.detail ?? raw.text?.[row.id] ?? row.text}</pre></div>}
      </div>
    })}
  </Dialog>
}
