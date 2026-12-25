import { createContext, useCallback, useEffect, useRef, useState } from 'react'
import type { RunIntent } from '@chatsupi/core/chat-contracts'
import { referenceLabel, type GuideReference } from './ConfigurationGuide'

interface Draft { text: string; images: string[]; references: GuideReference[] }
export const ComposerImages = createContext<string[]>([])
const empty: Draft = { text: '', images: [], references: [] }
const storageKey = 'chatsupi:composer-drafts:v1'
const referenceKinds = new Set<GuideReference['kind']>(['session', 'entity', 'preset', 'scene', 'global'])

function isValidReference(value: unknown): value is GuideReference {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<GuideReference>
  return typeof item.kind === 'string' && referenceKinds.has(item.kind as GuideReference['kind'])
    && typeof item.id === 'string' && typeof item.label === 'string'
}

export function loadStoredDrafts(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): Record<string, Draft> {
  if (!storage) return {}
  try {
    const raw = storage.getItem(storageKey)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, Draft> = {}
    for (const [id, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue
      const candidate = entry as Partial<Draft>
      const text = typeof candidate.text === 'string' ? candidate.text : ''
      const images = Array.isArray(candidate.images) ? candidate.images.filter((item): item is string => typeof item === 'string') : []
      const references = Array.isArray(candidate.references) ? candidate.references.filter(isValidReference) : []
      if (text || images.length || references.length) result[id] = { text, images, references }
    }
    return result
  } catch { return {} }
}

export function saveStoredDrafts(drafts: Record<string, Draft>, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): void {
  if (!storage) return
  try {
    const compact: Record<string, Draft> = {}
    for (const [id, draft] of Object.entries(drafts)) {
      if (draft.text || draft.images.length || draft.references.length) compact[id] = draft
    }
    if (Object.keys(compact).length) storage.setItem(storageKey, JSON.stringify(compact))
    else storage.removeItem(storageKey)
  } catch { /* 存储不可用或已满时保留内存草稿，不中断输入。 */ }
}

export function retainSessionDrafts(drafts: Record<string, Draft>, sessions: readonly { id: string }[]) {
  const ids = new Set(sessions.map(s => s.id))
  if (Object.keys(drafts).every(id => ids.has(id))) return drafts
  return Object.fromEntries(Object.entries(drafts).filter(([id]) => ids.has(id)))
}

/** 按会话保留草稿并同步到本地存储。异步操作按发起时的会话 ID 提交，不使用完成时的选中项。 */
export function useComposerDraft(sessionId: string | undefined, sessions?: readonly { id: string }[]) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => loadStoredDrafts())
  useEffect(() => {
    if (sessions) setDrafts(current => retainSessionDrafts(current, sessions))
  }, [sessions])
  const latestDrafts = useRef(drafts)
  latestDrafts.current = drafts
  useEffect(() => {
    const timer = window.setTimeout(() => saveStoredDrafts(drafts), 200)
    return () => window.clearTimeout(timer)
  }, [drafts])
  useEffect(() => {
    const flush = () => saveStoredDrafts(latestDrafts.current)
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const { text, images, references } = sessionId ? drafts[sessionId] ?? empty : empty
  const hasDraft = !!text.trim() || images.length > 0
  const update = useCallback((id: string, change: (previous: Draft) => Draft) => {
    setDrafts(current => {
      const next = change(current[id] ?? empty)
      if (!next.text && !next.images.length && !next.references.length) {
        if (!(id in current)) return current
        const rest = { ...current }
        delete rest[id]
        return rest
      }
      return { ...current, [id]: next }
    })
  }, [])
  const attachImages = useCallback((id: string, ids: string[]) => update(id, previous => ({ ...previous, images: [...new Set([...previous.images, ...ids])] })), [update])
  const guideDraft = useCallback((id: string, target?: GuideReference, prompt?: string) => update(id, previous => {
    const refs = prompt ? [] : previous.references
    return { ...previous, text: prompt || previous.text,
      references: target ? [...refs.filter(r => r.id !== target.id || r.kind !== target.kind), target] : refs }
  }), [update])
  const intent = useCallback((): RunIntent => {
    if (!hasDraft) return { type: 'generate' }
    const content = references.length ? `${references.map(r => `${referenceLabel(r)}（ID：${r.id}）`).join('\n')}\n\n${text}` : text
    return { type: 'send', text: content, ...(images.length && { imageIds: images }) }
  }, [hasDraft, references, text, images])
  const sent = useCallback((id: string) => {
    if (!hasDraft) return
    update(id, current => ({
      text: current.text === text ? '' : current.text,
      images: current.images.filter(image => !images.includes(image)),
      references: current.references.filter(ref => !references.includes(ref)),
    }))
  }, [hasDraft, update, text, images, references])
  const setText = useCallback((id: string, value: string) => update(id, current => ({ ...current, text: value })), [update])
  const prefill = useCallback((id: string, value: string) => update(id, current => current.text ? current : { ...current, text: value }), [update])
  const removeImage = useCallback((id: string, image: string) => update(id, current => ({ ...current, images: current.images.filter(i => i !== image) })), [update])
  const removeReference = useCallback((id: string, ref: GuideReference) => update(id, current => ({ ...current, references: current.references.filter(r => r !== ref) })), [update])
  return {
    draftImages: () => Object.values(latestDrafts.current).flatMap(draft => draft.images),
    text, images, references, hasDraft, intent, sent, composerRef, composing, attachImages, guideDraft,
    setText, prefill, removeImage, removeReference,
  }
}
