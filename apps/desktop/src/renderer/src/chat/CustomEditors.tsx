import { useId, useRef, useState } from 'react'
import { moduleModeSchema, type ChatCommand, type CustomEntry, type ModuleInstance, type ModuleMode, type Session, type VariableBinding } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { SettingsSection } from '../components/ui/settings'
import { useTemplateMacroDraft } from './CustomMacros'
import { InjectionEditor } from './InjectionEditor'
import { TemplatePreview, TemplateVariableChips } from './TemplatePreview'
import './context-editor.css'

type Save = (command: ChatCommand) => Promise<void>
export function CustomEditor({ session, entry, initialMode, bindings, randomSources, save, close }: {
  randomSources?: import('@chatsupi/core/random-sources').RandomSource[]
  session: Session; entry: CustomEntry | null; initialMode: ModuleMode; bindings: VariableBinding[]; save: Save; close: () => void
}) {
  const initialName = entry?.name ?? (initialMode.kind === 'system' ? '会话指令' : '会话资料')
  const [name, setName] = useState(initialName), [text, setText] = useState(entry?.text ?? '')
  const [template, setTemplate] = useState(entry?.template ?? false)
  const [enabled, setEnabled] = useState(entry?.enabled ?? true), [mode, setMode] = useState(entry?.mode ?? initialMode)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const bodyId = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const { discard, confirmDialog } = useConfirm()
  const macros = useTemplateMacroDraft(session, text, template)
  const changed = macros.changed || template !== (entry?.template ?? false) || name !== initialName || text !== (entry?.text ?? '') || enabled !== (entry?.enabled ?? true) || JSON.stringify(mode) !== JSON.stringify(entry?.mode ?? initialMode)
  const cancel = async () => {
    if (busy) return
    if (!changed || await discard('关闭后不会保留自定义条目中的修改。')) close()
  }
  const insertToken = (token: string) => {
    const input = textareaRef.current
    if (!input) return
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
    try {
      const fields = { sessionId: session.id, version: session.version, name, text, enabled, mode, template, ...(macros.changed && { customMacros: macros.saved }) }
      await save(entry ? { type: 'custom.save', ...fields, entryId: entry.id } : { type: 'custom.create', ...fields })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <><Dialog title={entry ? '编辑自定义上下文' : '添加自定义上下文'} className="context-editor-dialog" onClose={() => void cancel()}
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      <div className="app-dialog-actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
        <Button type="button" disabled={busy || !name.trim() || !moduleModeSchema.safeParse(mode).success} onClick={() => void submit()}>{busy ? '正在保存…' : '保存自定义条目'}</Button>
      </div>
    </>}>
    <p className="hint mb-4">仅保存在当前会话，不需要安装模块。保存不调用模型。默认按普通文本使用，可显式开启宏模板。</p>
    <fieldset disabled={busy} className="context-editor-stack">
      <SettingsSection>
        <div className="context-form-grid">
          <label>条目名称<input maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
          <div className="context-switch-box">
            <label className="check-label"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />条目参与上下文</label>
            <span className="context-inline-note">取消勾选后暂时保留在会话中，不发给模型。</span>
          </div>
        </div>
        {!name.trim() && <p role="alert" className="error-box">请填写条目名称。</p>}
        <div className="context-field-block">
          <div className="context-field-header">
            <label htmlFor={bodyId}>自定义正文</label>
            <div className="context-field-tools">
              {template && <TemplateVariableChips bindings={bindings} onInsert={insertToken} disabled={busy} />}
              <span className="context-char-count">{text.length} 字</span>
            </div>
          </div>
          <textarea ref={textareaRef} id={bodyId} className="context-textarea" value={text} onChange={(event) => setText(event.target.value)} placeholder="输入这条会话专属的指令或资料…" />
        </div>
      </SettingsSection>
      <SettingsSection>
        <label className="check-label"><input type="checkbox" checked={template} onChange={(event) => setTemplate(event.target.checked)} />启用宏模板</label>
        {macros.fields}
        <TemplatePreview randomSources={randomSources} custom={macros.saved} text={text} enabled={template} participates={enabled} bindings={bindings} variables={session.context.macroVariables} />
      </SettingsSection>
      <InjectionEditor session={session} mode={mode} change={setMode} />
    </fieldset>
  </Dialog>{confirmDialog}</>
}

export function IncludeEditor({ session, instance, save, close }: { session: Session; instance: ModuleInstance; save: Save; close: () => void }) {
  const [mode, setMode] = useState<ModuleMode | null>(null)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const { discard, confirmDialog } = useConfirm()
  const cancel = async () => {
    if (!busy && (mode === null || await discard('关闭后不会保留本次选择的注入方式和位置。'))) close()
  }
  const submit = async () => {
    setBusy(true); setError('')
    try {
      await save({ type: 'module.include', sessionId: session.id, version: session.version, instanceId: instance.instanceId, ...(mode ? { mode } : {}) })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '纳入失败') }
    finally { setBusy(false) }
  }
  return <><Dialog title={`纳入模块 · ${instance.name}`} className="context-compact-dialog" onClose={() => void cancel()}
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      <div className="app-dialog-actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
        <Button type="button" disabled={busy || (mode !== null && !moduleModeSchema.safeParse(mode).success)} onClick={() => void submit()}>{busy ? '正在纳入…' : '确认纳入'}</Button>
      </div>
    </>}>
    <p className="hint mb-4">新实例不会自动加入已有会话。选择推荐方式或为其贡献指定注入方式与位置，不改变其他条目和已有排序。</p>
    <fieldset disabled={busy} className="context-editor-stack">
      <label className={`context-toggle-card ${mode === null ? 'is-active' : ''}`}>
        <input type="checkbox" checked={mode === null} onChange={(event) => setMode(event.target.checked ? null : { kind: 'history', position: 'start', role: 'user' })} />
        <span className="context-toggle-card-copy">
          <strong>采用模块推荐注入方式（指令进入系统区，资料在对话开头）</strong>
          <small>取消勾选后，可在下方立即为本次纳入指定自定义注入位置。</small>
        </span>
      </label>
      {mode && <InjectionEditor session={session} mode={mode} change={setMode} />}
    </fieldset>
  </Dialog>{confirmDialog}</>
}
