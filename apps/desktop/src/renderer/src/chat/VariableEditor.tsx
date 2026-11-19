import { useId, useRef, useState } from 'react'
import type { ChatCommand, Session, VariableBinding } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import './context-editor.css'

export function VariableEditor({ session, binding, save, close }: { session: Session; binding: VariableBinding; save: (command: ChatCommand) => Promise<void>; close: () => void }) {
  const [value, setValue] = useState(binding.value), [overridden, setOverridden] = useState(binding.overridden)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const { ask, confirmDialog } = useConfirm()
  const changed = value !== binding.value || overridden !== binding.overridden
  const cancel = async () => {
    if (busy) return
    if (!changed || await ask({
      title: '放弃未保存的修改？',
      description: '名称修改尚未保存，关闭后将不会保留。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃修改',
    })) close()
  }
  const enableOverrideAndFocus = () => {
    setOverridden(true)
    queueMicrotask(() => inputRef.current?.focus())
  }
  const submit = async () => {
    setBusy(true); setError('')
    try { await save({ type: 'variable.save', sessionId: session.id, version: session.version, instanceId: binding.instanceId, name: binding.name, value: overridden ? value : null }); close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <><Dialog title={`名称绑定 · {{${binding.name}}}`} className="context-compact-dialog" onClose={() => void cancel()}
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      <div className="app-dialog-actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
        <Button type="button" disabled={busy} onClick={() => void submit()}>{busy ? '正在保存…' : '保存名称绑定'}</Button>
      </div>
    </>}>
    <div className="context-editor-banner">
      <div className="context-editor-banner-main">
        <strong>来源：{binding.label}</strong>
        <div className="context-badges">
          <span className={`context-pill ${binding.active ? '' : 'is-muted'}`}>{binding.active ? '参与模板' : '实例停用'}</span>
          <span className={`context-pill ${overridden ? 'is-accent' : ''}`}>{overridden ? '本会话覆盖' : '跟随实例默认'}</span>
        </div>
      </div>
      <p className="hint">仅影响当前会话后续模板，不改写已有消息、开场白或实体默认值。</p>
    </div>
    <fieldset disabled={busy} className="context-editor-stack">
      <div className="context-default-row">
        <span className="hint">实例默认名称</span>
        <strong className="context-default-value">{binding.defaultValue || '（空名称）'}</strong>
      </div>
      <section className="context-subcard">
        <label className="check-label"><input type="checkbox" checked={overridden} onChange={(event) => { setOverridden(event.target.checked); if (!event.target.checked) setValue(binding.defaultValue) }} />使用会话名称覆盖</label>
        <div className="context-field-block">
          <div className="context-field-header">
            <label htmlFor={inputId}>会话名称</label>
            {!overridden && <button type="button" className="text-button" onClick={enableOverrideAndFocus}>改为本会话覆盖</button>}
          </div>
          <input ref={inputRef} id={inputId} maxLength={120} disabled={!overridden} value={value} onChange={(event) => setValue(event.target.value)} />
        </div>
        {overridden && !value.trim() && <p className="warning-box">空值会被保存。参与的模板引用该变量时将提示名称为空，不会自动恢复默认。</p>}
      </section>
    </fieldset>
  </Dialog>{confirmDialog}</>
}
