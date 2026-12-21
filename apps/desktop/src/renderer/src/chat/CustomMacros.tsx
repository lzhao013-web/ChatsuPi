import { useMemo, useState } from 'react'
import type { SessionChatState, Session } from '@chatsupi/core/chat-contracts'
import { templateReferences } from '@chatsupi/core/templates'

function namesIn(text: string): string[] {
  const names = new Set<string>()
  try { templateReferences(text, names) } catch { return [] } // 语法问题由正文预览展示。
  return [...names]
}

export function sessionMacroNames(preview: SessionChatState['preview'] | null | undefined) {
  const active = new Set<string>(), inactive = new Set<string>()
  for (const item of (preview?.ok ? preview.value.items : preview?.items) ?? []) {
    if (!item.template || item.source.kind === 'message' || !item.templateText.includes('{{')) continue
    for (const name of namesIn(item.templateText)) (item.excluded === null || item.excluded === 'empty' ? active : inactive).add(name)
  }
  return { active: [...active], inactive: [...inactive].filter((name) => !active.has(name)) }
}

export function useMacroDraft(session: Session) {
  const initial = session.context.customMacros ?? {}
  const [draft, setDraft] = useState<{ memberId: string; values: Record<string, string> }>()
  const values = draft?.values ?? initial
  const stale = !!draft && draft.memberId !== session.entityId
  const change = (name: string, value: string) => setDraft(current => ({
    memberId: current?.memberId ?? session.entityId, values: { ...(current?.values ?? initial), [name]: value },
  }))
  const saved = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()))
  const changed = Object.keys({ ...initial, ...saved }).some((name) => Object.hasOwn(saved, name) !== Object.hasOwn(initial, name) || saved[name] !== initial[name])
  return { values, change, changed, saved, stale, reset: () => setDraft(undefined) }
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

export function SessionMacroFields({ session, names, draft }: {
  session: Session; names: ReturnType<typeof sessionMacroNames>; draft: Draft
}) {
  const inactive = [...new Set([...names.inactive, ...Object.keys(session.context.customMacros ?? {})])].filter(name => !names.active.includes(name))
  return <>
    <p className="hint mb-3">{names.active.length ? '这些值用于当前会话，同名宏只需填写一次。' : '当前上下文没有使用自定义宏。在正文中写入 {{正文字数}} 并启用宏模板，即可在这里填写。'}</p>
    <fieldset className="context-editor-stack"><MacroFields names={names.active} draft={draft} required />
      {inactive.length > 0 && <details><summary>暂未参与的宏（{inactive.length}）</summary><div className="context-editor-stack mt-3"><MacroFields names={inactive} draft={draft} required={false} /></div></details>}
    </fieldset>
  </>
}
