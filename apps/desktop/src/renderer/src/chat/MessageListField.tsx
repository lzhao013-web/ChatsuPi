import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { Button } from '../components/ui/button'

type Message = { role: 'system' | 'user' | 'assistant'; content: string; enabled: boolean }

export function MessageListField({ label, messages, change }: { label: string; messages: Message[]; change: (messages: Message[]) => void }) {
  const patch = (index: number, value: Partial<Message>) => change(messages.map((message, at) => at === index ? { ...message, ...value } : message))
  const move = (index: number, offset: number) => {
    const next = [...messages]
    ;[next[index], next[index + offset]] = [next[index + offset], next[index]]
    change(next)
  }
  return <section className="module-list-field mt-3" aria-label={label}>
    <div className="module-list-field-head"><span className="module-list-field-label">{label}</span>
      <Button type="button" variant="secondary" onClick={() => change([...messages, { role: 'user', content: '', enabled: true }])}><Plus size={13} aria-hidden="true" />添加消息</Button>
    </div>
    <div className="module-list-items">{messages.map((message, index) => <div className="module-list-item" key={index}>
      <div className="module-list-item-head"><span>{label} #{index + 1}</span><div className="module-list-item-actions">
        <button type="button" className="icon-button" aria-label={`上移${label} #${index + 1}`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
        <button type="button" className="icon-button" aria-label={`下移${label} #${index + 1}`} disabled={index === messages.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
        <button type="button" className="icon-button danger-button" aria-label={`删除${label} #${index + 1}`} onClick={() => change(messages.filter((_, at) => at !== index))}><Trash2 size={14} /></button>
      </div></div>
      <label>消息角色 #{index + 1}<select value={message.role} onChange={(event) => patch(index, { role: event.target.value as Message['role'] })}>
        <option value="system">system</option><option value="user">user</option><option value="assistant">assistant</option>
      </select></label>
      <label>消息正文 #{index + 1}<textarea value={message.content} onChange={(event) => patch(index, { content: event.target.value })} /></label>
      <label className="check-label"><input type="checkbox" checked={message.enabled} onChange={(event) => patch(index, { enabled: event.target.checked })} />启用消息 #{index + 1}</label>
    </div>)}</div>
  </section>
}
