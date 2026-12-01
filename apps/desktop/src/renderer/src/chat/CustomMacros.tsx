import { useMemo, useState } from 'react'
import type { ChatCommand, ContextPreview, Session } from '@chatsupi/core/chat-contracts'
import { templateReferences } from '@chatsupi/core/templates'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'

function namesIn(text: string): string[] {
  const names = new Set<string>()
  try { templateReferences(text, names) } catch { return [] } // 语法问题由正文预览展示。
  return [...names]
}

export function sessionMacroNames(preview: ContextPreview | null | undefined) {
  const active = new Set<string>(), inactive = new Set<string>()
  for (const item of (preview?.ok ? preview.value.items : preview?.items) ?? []) {
    if (!item.template || item.source.kind === 'message' || !item.templateText.includes('{{')) continue
    for (const name of namesIn(item.templateText)) (item.excluded === null || item.excluded === 'empty' ? active : inactive).add(name)
  }
  return { active: [...active], inactive: [...inactive].filter((name) => !active.has(name)) }
}

function useMacroDraft(session: Session) {
  const initial = session.context.customMacros ?? {}
  const [values, setValues] = useState<Record<string, string>>(initial)
  const change = (name: string, value: string) => setValues((current) => ({ ...current, [name]: value }))
  const saved = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()))
  const changed = Object.keys({ ...initial, ...saved }).some((name) => Object.hasOwn(saved, name) !== Object.hasOwn(initial, name) || saved[name] !== initial[name])
  return { values, change, changed, saved }
}

type Draft = ReturnType<typeof useMacroDraft>
function MacroFields({ names, draft, required }: { names: string[]; draft: Draft; required: boolean }) {
  return names.map((name) => <label key={name} className="macro-value-field">
    <span>{name}{required && !Object.hasOwn(draft.saved, name) && <small className="macro-missing">待填写</small>}</span>
    <textarea aria-label={name} rows={1} value={Object.hasOwn(draft.values, name) ? draft.values[name] : ''} onChange={(event) => draft.change(name, event.target.value)} />
  </label>)
}

export function useTemplateMacroDraft(session: Session, text: string, template: boolean) {
  const draft = useMacroDraft(session)
  const names = useMemo(() => template ? namesIn(text) : [], [text, template])
  return { ...draft, fields: <MacroFields names={names} draft={draft} required /> }
}

export function CustomMacroPanel({ session, names, save, close }: {
  session: Session; names: ReturnType<typeof sessionMacroNames>; save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const draft = useMacroDraft(session)
  const inactive = [...new Set([...names.inactive, ...Object.keys(session.context.customMacros ?? {})])].filter((name) => !names.active.includes(name))
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const { ask, confirmDialog } = useConfirm()
  const cancel = async () => {
    if (!busy && (!draft.changed || await ask({ title: '放弃宏值修改？', description: '未保存的值不会用于本会话。', confirmLabel: '放弃修改' }))) close()
  }
  const submit = async () => {
    setBusy(true); setError('')
    try { await save({ type: 'custom-macros.save', sessionId: session.id, version: session.version, values: draft.saved }); close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <><Dialog title="自定义宏" className="context-compact-dialog" onClose={() => void cancel()} footer={<>
    {error && <p role="alert" className="error-box">{error}</p>}
    <div className="app-dialog-actions"><Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>关闭</Button>
      <Button type="button" disabled={busy || !draft.changed} onClick={() => void submit()}>保存宏值</Button></div></>}>
    <p className="hint mb-3">{names.active.length ? '这些值用于当前会话，同名宏只需填写一次。' : '当前上下文没有使用自定义宏。在正文中写入 {{正文字数}} 并启用宏模板，即可在这里填写。'}</p>
    <fieldset disabled={busy} className="context-editor-stack"><MacroFields names={names.active} draft={draft} required />
      {inactive.length > 0 && <details><summary>暂未参与的宏（{inactive.length}）</summary><div className="context-editor-stack mt-3"><MacroFields names={inactive} draft={draft} required={false} /></div></details>}
    </fieldset>
  </Dialog>{confirmDialog}</>
}
