import { useState } from 'react'
import type { ChatCommand, Session, VariableBinding } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'

export function VariableEditor({ session, binding, save, close }: { session: Session; binding: VariableBinding; save: (command: ChatCommand) => Promise<void>; close: () => void }) {
  const [value, setValue] = useState(binding.value), [overridden, setOverridden] = useState(binding.overridden)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const changed = value !== binding.value || overridden !== binding.overridden
  const cancel = () => { if (!changed || confirm('名称修改尚未保存，确认放弃？')) close() }
  const submit = async () => {
    setBusy(true); setError('')
    try { await save({ type: 'variable.save', sessionId: session.id, version: session.version, instanceId: binding.instanceId, name: binding.name, value: overridden ? value : null }); close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <Dialog title={`名称绑定 · {{${binding.name}}}`} onClose={cancel}>
    <p className="hint mb-4">来源：{binding.label}（{binding.instanceId}）。仅影响当前会话后续模板，不改写已有消息、开场白或实体默认值。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <fieldset disabled={busy} className="grid gap-4">
      <p className="hint">实例默认名称：{binding.defaultValue || '（空名称）'}</p>
      <label className="check-label"><input type="checkbox" checked={overridden} onChange={(event) => { setOverridden(event.target.checked); if (!event.target.checked) setValue(binding.defaultValue) }} />使用会话名称覆盖</label>
      <label>会话名称<input maxLength={120} disabled={!overridden} value={value} onChange={(event) => setValue(event.target.value)} /></label>
      {overridden && !value.trim() && <p className="warning-box">空值会被保存。参与的模板引用该变量时将提示名称为空，不会自动恢复默认。</p>}
      <div className="flex justify-end gap-2"><Button className="secondary-button" onClick={cancel}>取消</Button><Button onClick={() => void submit()}>保存名称绑定</Button></div>
    </fieldset>
  </Dialog>
}
