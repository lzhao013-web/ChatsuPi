import { useEffect, useId, useRef, useState } from 'react'
import { moduleModeSchema, type ChatCommand, type ChatMessage, type ContextItem, type MessageEntry, type ModuleEntry, type ModuleMode, type Session, type VariableBinding } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { SettingsSection } from '../components/ui/settings'
import { InjectionEditor, positionDetail, positionSummary } from './InjectionEditor'
import { useTemplateMacroDraft } from './CustomMacros'
import { TemplatePreview, TemplateVariableChips } from './TemplatePreview'
import './context-editor.css'

export interface EditableMessage { message: ChatMessage; entry: MessageEntry }

export function MessageEditor({ session, target, save, close }: {
  session: Session; target: EditableMessage | null; save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const message = target?.message, entry = target?.entry
  const [speaker, setSpeaker] = useState('')
  const [text, setText] = useState(message?.text ?? '')
  const [role, setRole] = useState<'user' | 'assistant' | 'system'>(entry?.mode.kind === 'system' ? 'system' : entry?.mode.kind === 'message' ? entry.mode.role : 'user')
  const [enabled, setEnabled] = useState(entry?.enabled ?? true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const textId = useId()
  const { discard, confirmDialog } = useConfirm()
  const initialRole = entry?.mode.kind === 'system' ? 'system' : entry?.mode.kind === 'message' ? entry.mode.role : 'user'
  const changed = text !== (message?.text ?? '') || role !== initialRole || enabled !== (entry?.enabled ?? true)
  const cancel = async () => {
    if (busy) return
    if (!changed || await discard('关闭后不会保留消息中的修改。')) close()
  }
  const submit = async () => {
    setBusy(true); setError('')
    try {
      if (message) await save({ type: 'message.save', sessionId: session.id, version: session.version, messageId: message.id, text, role, enabled })
      else if (role !== 'system') await save({ type: 'message.insert', sessionId: session.id, version: session.version, text, role, ...(speaker && role === 'assistant' && { speakerId: speaker }) })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <><Dialog title={message ? '编辑消息' : '手动插入消息'} className="message-editor-dialog" onClose={() => void cancel()}
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      <div className="app-dialog-actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
        <Button type="button" disabled={busy} onClick={() => void submit()}>{busy ? '正在保存…' : '保存消息'}</Button>
      </div>
    </>}>
    <p className="hint mb-4">只影响当前会话，历史运行与请求快照保持不变。保存不调用模型。</p>
    <fieldset disabled={busy} className="context-editor-stack">
      <SettingsSection className="context-field-block">
        <div className="context-field-header">
          <label htmlFor={textId}>消息正文</label>
          <span className="context-char-count">{text.length} 字</span>
        </div>
        <textarea id={textId} className="context-textarea is-tall" value={text} onChange={(event) => setText(event.target.value)} placeholder="输入或编辑消息内容…" />
        {!message && !text.trim() && <p className="context-inline-note">内容为空时将保存一条空白手动消息。</p>}
      </SettingsSection>
      <SettingsSection>
        <div className={`context-form-grid ${message ? '' : 'is-single'}`}>
          <label>请求用途<select value={role} onChange={(event) => setRole(event.target.value as typeof role)}>
            <option value="user">普通消息 · user</option><option value="assistant">普通消息 · assistant</option>{message && <option value="system">改为系统指令 · 移入系统区</option>}
          </select></label>
          {!message && session.scene && role === 'assistant' && <label>发言成员<select value={speaker} onChange={e => setSpeaker(e.target.value)}>
            <option value="">不署名</option>{session.scene.memberIds.map(id => <option key={id} value={id}>{session.scene!.names[id]}</option>)}
          </select></label>}
          {message && <div className="context-switch-box">
            <label className="check-label"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />参与上下文</label>
            <span className="context-inline-note">取消勾选后仅保留在记录中，不发给模型。</span>
          </div>}
        </div>
        {role === 'system' && <p className="warning-box">发送时并入前置系统内容，不再按聊天位置发送。原始作者来源不改变。</p>}
      </SettingsSection>
    </fieldset>
  </Dialog>{confirmDialog}</>
}

export function InlineMessageEditor({ session, message, entry, save, close }: {
  session: Session
  message: ChatMessage; entry: MessageEntry
  save: (command: ChatCommand) => Promise<void>
  close: () => void
}) {
  const initialRole: 'user' | 'assistant' | 'system' = entry.mode.kind === 'system' ? 'system' : entry.mode.role
  const [text, setText] = useState(message.text)
  const [role, setRole] = useState<'user' | 'assistant' | 'system'>(initialRole)
  const [enabled, setEnabled] = useState(entry.enabled)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const textId = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const { discard, confirmDialog } = useConfirm()
  const changed = text !== message.text || role !== initialRole || enabled !== entry.enabled

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])

  const cancel = async () => {
    if (busy) return
    if (!changed || await discard('关闭后不会保留消息中的修改。')) close()
  }

  const submit = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      await save({ type: 'message.save', sessionId: session.id, version: session.version, messageId: message.id, text, role, enabled })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }

  return <><section className="inline-message-editor" role="region" aria-label="编辑消息" onKeyDown={(event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
      event.preventDefault()
      event.stopPropagation()
      void cancel()
    }
  }}>
    <fieldset disabled={busy} className="inline-message-fieldset">
      <div className="inline-message-head">
        <label htmlFor={textId}>消息正文</label>
        <span className="context-char-count">{text.length} 字 · Ctrl/Cmd+Enter 保存 · Esc 取消</span>
      </div>
      <textarea
        ref={textareaRef}
        id={textId}
        className="inline-message-textarea"
        value={text}
        placeholder="输入或编辑消息内容…"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            void submit()
          }
        }}
      />
      <div className="inline-message-controls">
        <label className="inline-message-role">请求用途
          <select value={role} onChange={(event) => setRole(event.target.value as typeof role)}>
            <option value="user">普通消息 · user</option>
            <option value="assistant">普通消息 · assistant</option>
            <option value="system">改为系统指令 · 移入系统区</option>
          </select>
        </label>
        <label className="check-label inline-message-enabled">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />参与上下文
        </label>
        <div className="inline-message-actions">
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
          <Button type="button" disabled={busy} onClick={() => void submit()}>{busy ? '正在保存…' : '保存消息'}</Button>
        </div>
      </div>
      {role === 'system' && <p className="warning-box">发送时并入前置系统内容，不再按聊天位置发送。原始作者来源不改变。</p>}
      <p className="hint">只影响当前会话，历史运行与请求快照保持不变。保存不调用模型。</p>
      {error && <p role="alert" className="error-box">{error}</p>}
    </fieldset>
  </section>{confirmDialog}</>
}

export function EntryEditor({ session, entry, item, bindings, randomSources, save, close }: {
  randomSources?: import('@chatsupi/core/random-sources').RandomSource[]
  session: Session; entry: ModuleEntry; item: ContextItem; bindings: VariableBinding[]; save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const [text, setText] = useState(item.templateText)
  const [template, setTemplate] = useState(entry.template)
  const [overridden, setOverridden] = useState(entry.override !== null)
  const [enabled, setEnabled] = useState(entry.enabled)
  const [mode, setMode] = useState<ModuleMode>(entry.mode)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const bodyId = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const { discard, confirmDialog } = useConfirm()
  const macros = useTemplateMacroDraft(session, text, template)
  const changed = macros.changed || text !== item.templateText || template !== entry.template || overridden !== (entry.override !== null) || enabled !== entry.enabled || JSON.stringify(mode) !== JSON.stringify(entry.mode)
  const cancel = async () => {
    if (busy) return
    if (!changed || await discard('关闭后不会保留会话贡献中的修改。')) close()
  }
  const enableOverrideAndFocus = () => {
    setOverridden(true)
    queueMicrotask(() => textareaRef.current?.focus())
  }
  const insertToken = (token: string) => {
    const input = textareaRef.current
    if (!input || !overridden) return
    const start = input.selectionStart ?? text.length
    const end = input.selectionEnd ?? text.length
    const next = text.slice(0, start) + token + text.slice(end)
    setText(next)
    requestAnimationFrame(() => {
      input.focus()
      const caret = start + token.length
      input.setSelectionRange(caret, caret)
    })
  }
  const submit = async () => {
    setBusy(true); setError('')
    try { await save({ type: 'entry.save', sessionId: session.id, version: session.version, entryId: entry.id, enabled, override: overridden ? text : null, mode, template, ...(macros.changed && { customMacros: macros.saved }) }); close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <><Dialog title="编辑会话贡献" className="context-editor-dialog" onClose={() => void cancel()}
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      <div className="app-dialog-actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
        <Button type="button" disabled={busy || !moduleModeSchema.safeParse(mode).success} onClick={() => void submit()}>{busy ? '正在保存…' : '保存贡献'}</Button>
      </div>
    </>}>
    <div className="context-editor-banner">
      <div className="context-editor-banner-main">
        <strong>{item.label}</strong>
        <div className="context-badges">
          <span className={`ui-pill ${overridden ? 'is-accent' : ''}`}>{overridden ? '本会话覆盖正文' : '跟随实体默认'}</span>
          {!enabled && <span className="ui-pill is-muted">条目已排除</span>}
          {item.mode.kind === 'history' && <span className={`ui-pill ${item.position ? '' : 'is-danger'}`} title={positionDetail(item)}>{positionSummary(item, session)}</span>}
        </div>
      </div>
      <p className="hint">{item.memoryScope ? '仅调整本会话的注入位置。修改记忆请从条目列表进入。' : '只覆盖当前会话中的这一个实例，不修改实体默认值。正文、注入与位置、模板和参与状态可在侧栏分别恢复。'}</p>
    </div>
    {item.issue && <p className="warning-box mb-3">{item.issue}</p>}
    <fieldset disabled={busy} className="context-editor-stack">
      {!item.memoryScope && <><SettingsSection>
        <div className="context-toggle-row">
          <label className="check-label"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />贡献参与上下文</label>
          <label className="check-label"><input type="checkbox" checked={overridden} onChange={(event) => { setOverridden(event.target.checked); if (!event.target.checked && item.defaultText !== null) setText(item.defaultText) }} />覆盖正文（允许保存为空字符串）</label>
        </div>
        <div className="context-field-block">
          <div className="context-field-header">
            <label htmlFor={bodyId}>贡献正文</label>
            <div className="context-field-tools">
              {overridden ? <>
                {template && <TemplateVariableChips bindings={bindings} onInsert={insertToken} disabled={busy} />}
                <span className="context-char-count">{text.length} 字</span>
              </> : <button type="button" className="text-button" onClick={enableOverrideAndFocus}>启用覆盖并编辑</button>}
            </div>
          </div>
          <textarea ref={textareaRef} id={bodyId} className="context-textarea" value={text} disabled={!overridden} onChange={(event) => setText(event.target.value)} />
        </div>
        {overridden && item.defaultText !== null && <details className="context-default-compare">
          <summary>查看实体默认正文对照</summary>
          <pre>{item.defaultText || '（空内容）'}</pre>
        </details>}
      </SettingsSection>
      <SettingsSection>
        <label className="check-label"><input type="checkbox" checked={template} onChange={(event) => setTemplate(event.target.checked)} />启用宏模板</label>
        {macros.fields}
        <TemplatePreview randomSources={randomSources} custom={macros.saved} text={text} enabled={template} participates={enabled && (session.context.instanceStates[entry.source.instanceId] ?? item.excluded !== 'instance-disabled')} bindings={bindings} variables={session.context.macroVariables} />
      </SettingsSection>
      </>}
      <InjectionEditor session={session} mode={mode} defaultMode={item.defaultMode} change={setMode} />
    </fieldset>
  </Dialog>{confirmDialog}</>
}
