import { useState } from 'react'
import type { ChatCommand, ContextItem, MessageEntry, ModuleEntry, ModuleMode, Session, VariableBinding } from '@chatsupi/core/chat-contracts'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import { moduleModeSchema } from '@chatsupi/core/chat-contracts'
import { InjectionEditor, positionDescription } from './InjectionEditor'
import { TemplatePreview } from './TemplatePreview'

export function MessageEditor({ session, messageId, save, close }: {
  session: Session; messageId: string | null; save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const message = messageId ? session.messages.find((message) => message.id === messageId)! : null
  const entry = messageId ? session.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === messageId) as MessageEntry : null
  const [text, setText] = useState(message?.text ?? '')
  const [role, setRole] = useState<'user' | 'assistant' | 'system'>(entry?.mode.kind === 'system' ? 'system' : entry?.mode.kind === 'message' ? entry.mode.role : 'user')
  const [enabled, setEnabled] = useState(entry?.enabled ?? true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const initialRole = entry?.mode.kind === 'system' ? 'system' : entry?.mode.kind === 'message' ? entry.mode.role : 'user'
  const changed = text !== (message?.text ?? '') || role !== initialRole || enabled !== (entry?.enabled ?? true)
  const cancel = () => { if (!changed || confirm('消息修改尚未保存，确认放弃？')) close() }
  const submit = async () => {
    setBusy(true); setError('')
    try {
      if (messageId) await save({ type: 'message.save', sessionId: session.id, version: session.version, messageId, text, role, enabled })
      else if (role !== 'system') await save({ type: 'message.insert', sessionId: session.id, version: session.version, text, role })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <Dialog title={message ? '编辑消息' : '手动插入消息'} onClose={cancel}>
    <p className="hint mb-4">只影响当前会话，历史运行与请求快照保持不变。保存不调用模型。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <fieldset disabled={busy} className="grid gap-4">
      <label>消息正文<textarea className="min-h-40" value={text} onChange={(event) => setText(event.target.value)} /></label>
      <label>请求用途<select value={role} onChange={(event) => setRole(event.target.value as typeof role)}>
        <option value="user">普通消息 · user</option><option value="assistant">普通消息 · assistant</option>{message && <option value="system">改为系统指令 · 移入系统区</option>}
      </select></label>
      {role === 'system' && <p className="warning-box">发送时并入前置系统内容，不再按聊天位置发送。原始作者来源不改变。</p>}
      {message && <label className="check-label"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />参与上下文</label>}
      <div className="flex justify-end gap-2"><Button className="secondary-button" onClick={cancel}>取消</Button><Button onClick={() => void submit()}>保存消息</Button></div>
    </fieldset>
  </Dialog>
}

export function EntryEditor({ session, entry, item, bindings, save, close }: {
  session: Session; entry: ModuleEntry; item: ContextItem; bindings: VariableBinding[]; save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const [text, setText] = useState(item.templateText)
  const [template, setTemplate] = useState(entry.template)
  const [overridden, setOverridden] = useState(entry.override !== null)
  const [enabled, setEnabled] = useState(entry.enabled)
  const [mode, setMode] = useState<ModuleMode>(entry.mode)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const changed = text !== item.templateText || template !== entry.template || overridden !== (entry.override !== null) || enabled !== entry.enabled || JSON.stringify(mode) !== JSON.stringify(entry.mode)
  const cancel = () => { if (!changed || confirm('上下文修改尚未保存，确认放弃？')) close() }
  const submit = async () => {
    setBusy(true); setError('')
    try { await save({ type: 'entry.save', sessionId: session.id, version: session.version, entryId: entry.id, enabled, override: overridden ? text : null, mode, template }); close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <Dialog title="编辑会话贡献" onClose={cancel}>
    <p className="hint mb-4">来源：{item.label}。只覆盖当前会话中的这一个实例，不修改实体默认值。正文、注入与位置、参与状态可在侧栏分别恢复。</p>
    {item.issue && <p className="warning-box">{item.issue}</p>}
    {item.mode.kind === 'history' && <p className="hint mb-3">当前保存的位置：{positionDescription(item)}</p>}
    {error && <p role="alert" className="error-box">{error}</p>}
    <fieldset disabled={busy} className="grid gap-4">
      <label className="check-label"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />贡献参与上下文</label>
      <label className="check-label"><input type="checkbox" checked={overridden} onChange={(event) => { setOverridden(event.target.checked); if (!event.target.checked && item.defaultText !== null) setText(item.defaultText) }} />覆盖正文（允许保存为空字符串）</label>
      <label>贡献正文<textarea value={text} disabled={!overridden} onChange={(event) => setText(event.target.value)} /></label>
      <label className="check-label"><input type="checkbox" checked={template} onChange={(event) => setTemplate(event.target.checked)} />启用名称模板</label>
      <TemplatePreview text={text} enabled={template} participates={enabled && (session.context.instanceStates[entry.source.instanceId] ?? item.excluded !== 'instance-disabled')} bindings={bindings} />
      <InjectionEditor session={session} mode={mode} change={setMode} />
      <div className="flex justify-end gap-2"><Button className="secondary-button" onClick={cancel}>取消</Button><Button disabled={!moduleModeSchema.safeParse(mode).success} onClick={() => void submit()}>保存贡献</Button></div>
    </fieldset>
  </Dialog>
}
