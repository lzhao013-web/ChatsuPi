import type { ContextItem, HistoryPosition, ModuleMode, Session } from '@chatsupi/core/chat-contracts'

export function positionDescription(item: ContextItem): string {
  if (item.mode.kind !== 'history') return ''
  const rule = item.mode.position
  const requested = rule === 'start' ? '对话开头' : rule === 'end' ? '对话结尾'
    : rule.kind === 'depth' ? `相对深度 ${rule.depth}` : `锚点 ${rule.messageId.slice(0, 8)} ${rule.side === 'before' ? '之前' : '之后'}`
  const position = item.position
  return `${requested} · ${item.mode.role} 文本注入` + (position
    ? ` · 实际在第 ${position.boundary} 条普通历史之后（0 为开头，含排除项定位），前方有效消息 ${position.effectiveBefore}/${position.effectiveCount}` : ' · 位置失效')
}

export function InjectionEditor({ session, mode, change }: { session: Session; mode: ModuleMode; change: (mode: ModuleMode) => void }) {
  const ordinary = session.messages.filter((message) => session.context.entries.some((entry) => entry.source.kind === 'message' && entry.source.messageId === message.id && entry.mode.kind === 'message'))
  const setPosition = (selection: string) => {
    if (mode.kind !== 'history') return
    let position: HistoryPosition
    if (selection === 'start' || selection === 'end') position = selection
    else if (selection === 'depth') position = { kind: 'depth', depth: 0 }
    else position = { kind: 'anchor', side: selection === 'before' ? 'before' : 'after', messageId: typeof mode.position === 'object' && mode.position.kind === 'anchor' ? mode.position.messageId : ordinary[0]?.id ?? '' }
    change({ ...mode, position })
  }
  return <>
    <label>注入方式<select value={mode.kind} onChange={(event) => change(event.target.value === 'system' ? { kind: 'system' } : { kind: 'history', position: 'start', role: 'user' })}>
      <option value="system">系统指令</option><option value="history">历史内注入</option>
    </select></label>
    {mode.kind === 'history' ? <>
      <label>历史位置<select value={typeof mode.position === 'string' ? mode.position : mode.position.kind === 'depth' ? 'depth' : mode.position.side} onChange={(event) => setPosition(event.target.value)}>
        <option value="start">对话开头</option><option value="end">对话结尾</option><option value="before">固定消息之前</option><option value="after">固定消息之后</option><option value="depth">相对历史深度</option>
      </select></label>
      {typeof mode.position === 'object' && mode.position.kind === 'anchor' && <label>锚点消息<select value={mode.position.messageId} onChange={(event) => {
        if (typeof mode.position === 'object' && mode.position.kind === 'anchor') change({ ...mode, position: { ...mode.position, messageId: event.target.value } })
      }}>
        {!ordinary.some((message) => typeof mode.position === 'object' && mode.position.kind === 'anchor' && message.id === mode.position.messageId) && <option value={mode.position.messageId}>请选择有效锚点（原锚点可能已失效）</option>}
        {ordinary.map((message) => <option key={message.id} value={message.id}>聊天 #{session.messages.indexOf(message) + 1} · {message.text.slice(0, 45) || '空消息'} · {message.id.slice(0, 8)}</option>)}
      </select></label>}
      {typeof mode.position === 'object' && mode.position.kind === 'depth' && <label>回溯深度<input type="number" min="0" step="1" value={mode.position.depth} onChange={(event) => change({ ...mode, position: { kind: 'depth', depth: Number(event.target.value) } })} /></label>}
      <label>协议角色<select value={mode.role} onChange={(event) => change({ ...mode, role: event.target.value as 'user' | 'assistant' })}><option value="user">user</option><option value="assistant">assistant</option></select></label>
      <p className="warning-box">按指定位置作为有边界标记的普通文本注入，不具有原生 system 身份。深度只计算本次参与的普通消息，重新生成时不计入目标旧回复。锚点排除后仍定位，删除或移入系统区后失效。</p>
    </> : <p className="warning-box">发送时按系统区顺序归并，不保留历史位置。切换到系统指令会改变请求用途，不等同于历史内注入。</p>}
  </>
}
