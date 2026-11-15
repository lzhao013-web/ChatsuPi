import { useState } from 'react'
import { moduleModeSchema, type ChatCommand, type CustomEntry, type ModuleInstance, type ModuleMode, type Session, type VariableBinding } from '@chatsupi/core/chat-contracts'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import { InjectionEditor } from './InjectionEditor'
import { TemplatePreview } from './TemplatePreview'

type Save = (command: ChatCommand) => Promise<void>
export function CustomEditor({ session, entry, initialMode, bindings, save, close }: {
  session: Session; entry: CustomEntry | null; initialMode: ModuleMode; bindings: VariableBinding[]; save: Save; close: () => void
}) {
  const initialName = entry?.name ?? (initialMode.kind === 'system' ? '会话指令' : '会话资料')
  const [name, setName] = useState(initialName), [text, setText] = useState(entry?.text ?? '')
  const [template, setTemplate] = useState(entry?.template ?? false)
  const [enabled, setEnabled] = useState(entry?.enabled ?? true), [mode, setMode] = useState(entry?.mode ?? initialMode)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const changed = template !== (entry?.template ?? false) || name !== initialName || text !== (entry?.text ?? '') || enabled !== (entry?.enabled ?? true) || JSON.stringify(mode) !== JSON.stringify(entry?.mode ?? initialMode)
  const cancel = () => { if (!changed || confirm('自定义条目尚未保存，确认放弃？')) close() }
  const submit = async () => {
    setBusy(true); setError('')
    try {
      const fields = { sessionId: session.id, version: session.version, name, text, enabled, mode, template }
      await save(entry ? { type: 'custom.save', ...fields, entryId: entry.id } : { type: 'custom.create', ...fields })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <Dialog title={entry ? '编辑自定义上下文' : '添加自定义上下文'} onClose={cancel}>
    <p className="hint mb-4">仅保存在当前会话，不需要安装模块。保存不调用模型。默认按普通文本使用，可显式开启名称模板。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <fieldset disabled={busy} className="grid gap-4">
      <label>条目名称<input maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label>自定义正文<textarea className="min-h-32" maxLength={64000} value={text} onChange={(event) => setText(event.target.value)} /></label>
      <label className="check-label"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />条目参与上下文</label>
      <label className="check-label"><input type="checkbox" checked={template} onChange={(event) => setTemplate(event.target.checked)} />启用名称模板</label>
      <TemplatePreview text={text} enabled={template} participates={enabled} bindings={bindings} />
      <InjectionEditor session={session} mode={mode} change={setMode} />
      <div className="flex justify-end gap-2"><Button className="secondary-button" onClick={cancel}>取消</Button><Button disabled={!name.trim() || !moduleModeSchema.safeParse(mode).success} onClick={() => void submit()}>保存自定义条目</Button></div>
    </fieldset>
  </Dialog>
}

export function IncludeEditor({ session, instance, save, close }: { session: Session; instance: ModuleInstance; save: Save; close: () => void }) {
  const [mode, setMode] = useState<ModuleMode | null>(null)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true); setError('')
    try {
      await save({ type: 'module.include', sessionId: session.id, version: session.version, instanceId: instance.instanceId, ...(mode ? { mode } : {}) })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '纳入失败') }
    finally { setBusy(false) }
  }
  return <Dialog title={`纳入模块 · ${instance.name}`} onClose={close}>
    <p className="hint mb-4">新实例不会自动加入已有会话。选择推荐方式或为其贡献指定注入方式与位置，不改变其他条目和已有排序。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <fieldset disabled={busy} className="grid gap-4">
      <label className="check-label"><input type="checkbox" checked={mode === null} onChange={(event) => setMode(event.target.checked ? null : { kind: 'history', position: 'start', role: 'user' })} />采用模块推荐注入方式（指令进入系统区，资料在对话开头）</label>
      {mode && <InjectionEditor session={session} mode={mode} change={setMode} />}
      <div className="flex justify-end gap-2"><Button className="secondary-button" onClick={close}>取消</Button><Button disabled={mode !== null && !moduleModeSchema.safeParse(mode).success} onClick={() => void submit()}>确认纳入</Button></div>
    </fieldset>
  </Dialog>
}
