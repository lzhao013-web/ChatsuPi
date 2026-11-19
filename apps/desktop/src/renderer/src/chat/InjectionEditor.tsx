import { useState } from 'react'
import { Info } from 'lucide-react'
import type { ContextItem, HistoryPosition, ModuleMode, Session } from '@chatsupi/core/chat-contracts'

export function positionSummary(item: ContextItem, session?: Session): string {
  if (item.mode.kind !== 'history') return ''
  const rule = item.mode.position
  let requested: string
  if (rule === 'start') requested = '对话开头'
  else if (rule === 'end') requested = '对话结尾'
  else if (rule.kind === 'depth') requested = `相对深度 ${rule.depth}`
  else {
    const number = session ? session.messages.findIndex((message) => message.id === rule.messageId) + 1 : 0
    const target = number > 0 ? `#${number}` : rule.messageId.slice(0, 8)
    requested = `锚点 ${target} ${rule.side === 'before' ? '之前' : '之后'}`
  }
  return `${requested} · ${item.mode.role} 文本注入${item.position ? '' : ' · 位置失效'}`
}

export function positionDetail(item: ContextItem): string {
  if (item.mode.kind !== 'history') return ''
  const position = item.position
  return position
    ? `实际位于第 ${position.boundary} 条普通历史之后（0 为开头，含排除项定位），前方有效消息 ${position.effectiveBefore}/${position.effectiveCount}`
    : '锚点消息已删除或已移入系统区，当前位置失效'
}

export function positionDescription(item: ContextItem, session?: Session): string {
  if (item.mode.kind !== 'history') return ''
  return `${positionSummary(item, session)} · ${positionDetail(item)}`
}

export function InjectionEditor({ session, mode, change, defaultMode }: {
  session: Session; mode: ModuleMode; change: (mode: ModuleMode) => void; defaultMode?: ModuleMode | null
}) {
  const ordinary = session.messages.filter((message) => session.context.entries.some((entry) => entry.source.kind === 'message' && entry.source.messageId === message.id && entry.mode.kind === 'message'))
  const depthValue = mode.kind === 'history' && typeof mode.position === 'object' && mode.position.kind === 'depth' ? mode.position.depth : null
  const [depthDraft, setDepthDraft] = useState(() => (depthValue !== null && Number.isFinite(depthValue) ? String(depthValue) : '0'))
  const setPosition = (selection: string) => {
    if (mode.kind !== 'history') return
    let position: HistoryPosition
    if (selection === 'start' || selection === 'end') position = selection
    else if (selection === 'depth') {
      setDepthDraft('0')
      position = { kind: 'depth', depth: 0 }
    } else position = { kind: 'anchor', side: selection === 'before' ? 'before' : 'after', messageId: typeof mode.position === 'object' && mode.position.kind === 'anchor' ? mode.position.messageId : ordinary[0]?.id ?? '' }
    change({ ...mode, position })
  }
  const anchorPosition = mode.kind === 'history' && typeof mode.position === 'object' && mode.position.kind === 'anchor' ? mode.position : null
  const anchorValid = !anchorPosition || ordinary.some((message) => message.id === anchorPosition.messageId)
  const depthInvalid = depthValue !== null && (!Number.isInteger(depthValue) || depthValue < 0)
  const deviatesDefault = !!defaultMode && JSON.stringify(mode) !== JSON.stringify(defaultMode)
  const roleLabel = (message: Session['messages'][number]) => {
    const entry = session.context.entries.find((item) => item.source.kind === 'message' && item.source.messageId === message.id)
    const role = entry && entry.source.kind === 'message' && entry.mode.kind === 'message' ? entry.mode.role : message.author === 'user' ? 'user' : 'assistant'
    return role === 'user' ? '用户' : '助手'
  }
  return <div className="context-subcard">
    <div className="context-subcard-header">
      <h3>注入方式与位置</h3>
      {deviatesDefault && <span className="context-pill is-accent">已偏离模块默认</span>}
    </div>
    <div className="context-form-grid">
      <label>注入方式<select value={mode.kind} onChange={(event) => change(event.target.value === 'system' ? { kind: 'system' } : { kind: 'history', position: 'start', role: 'user' })}>
        <option value="system">系统指令</option><option value="history">历史内注入</option>
      </select></label>
      {mode.kind === 'history' && <label>协议角色<select value={mode.role} onChange={(event) => change({ ...mode, role: event.target.value as 'user' | 'assistant' })}>
        <option value="user">user</option><option value="assistant">assistant</option>
      </select></label>}
    </div>
    {mode.kind === 'history' ? <>
      <div className="context-form-grid">
        <label>历史位置<select value={typeof mode.position === 'string' ? mode.position : mode.position.kind === 'depth' ? 'depth' : mode.position.side} onChange={(event) => setPosition(event.target.value)}>
          <option value="start">对话开头</option><option value="end">对话结尾</option><option value="before">固定消息之前</option><option value="after">固定消息之后</option><option value="depth">相对历史深度</option>
        </select></label>
        {anchorPosition && <label>锚点消息<select value={anchorPosition.messageId} onChange={(event) => {
          change({ ...mode, position: { ...anchorPosition, messageId: event.target.value } })
        }}>
          {!anchorValid && <option value={anchorPosition.messageId}>{ordinary.length ? '请选择有效锚点（原锚点可能已失效）' : '当前会话暂无可选普通消息'}</option>}
          {ordinary.map((message) => <option key={message.id} value={message.id}>聊天 #{session.messages.indexOf(message) + 1}（{roleLabel(message)}）· {message.text.trim().slice(0, 36) || '空消息'}</option>)}
        </select></label>}
        {depthValue !== null && <label>回溯深度<input type="number" min="0" step="1" value={depthDraft} onChange={(event) => {
          const raw = event.target.value
          setDepthDraft(raw)
          const trimmed = raw.trim()
          const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN
          change({ ...mode, position: { kind: 'depth', depth: parsed } })
        }} /></label>}
      </div>
      {anchorPosition && ordinary.length === 0 && <p role="alert" className="warning-box">当前会话还没有普通消息，暂时无法按消息锚点定位。请先发送或插入消息，或改用「对话开头 / 对话结尾 / 相对历史深度」。</p>}
      {anchorPosition && ordinary.length > 0 && !anchorValid && <p role="alert" className="error-box">原锚点消息已删除或已移入系统区，请重新选择一条普通消息，或更换其他位置规则。</p>}
      {depthInvalid && <p role="alert" className="error-box">回溯深度需要是大于等于 0 的整数（0 表示紧跟最新普通消息之后）。</p>}
      <p className="context-rule-note"><Info size={14} aria-hidden="true" /><span>按指定位置作为带边界标记的普通文本注入，不具有原生 system 身份。深度只计算本次参与的普通消息，重新生成时不计入旧回复；锚点消息排除后仍定位，删除或移入系统区后失效。</span></p>
    </> : <p className={deviatesDefault ? 'warning-box' : 'context-rule-note'}>
      {!deviatesDefault && <Info size={14} aria-hidden="true" />}
      <span>发送时按系统区顺序归并，不保留历史位置。切换到系统指令会改变请求用途，不等同于历史内注入。</span>
    </p>}
  </div>
}
