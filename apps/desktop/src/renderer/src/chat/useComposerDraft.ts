import { useCallback, useRef, useState } from 'react'
import type { RunIntent } from '@chatsupi/core/chat-contracts'
import { referenceLabel, type GuideReference } from './ConfigurationGuide'

interface Draft { text: string; images: string[]; references: GuideReference[] }
const empty: Draft = { text: '', images: [], references: [] }

/** 按会话保留草稿。异步操作按发起时的会话 ID 提交，不使用完成时的选中项。 */
export function useComposerDraft(sessionId: string | undefined) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const { text, images, references } = sessionId ? drafts[sessionId] ?? empty : empty
  const hasDraft = !!text.trim() || images.length > 0
  const update = useCallback((id: string, change: (previous: Draft) => Draft) => {
    setDrafts(current => ({ ...current, [id]: change(current[id] ?? empty) }))
  }, [])
  const attachImages = useCallback((id: string, ids: string[]) => update(id, previous => ({ ...previous, images: [...new Set([...previous.images, ...ids])] })), [update])
  const guideDraft = useCallback((id: string, target?: GuideReference, prompt?: string) => update(id, previous => {
    const refs = prompt ? [] : previous.references
    return { ...previous, text: prompt || previous.text,
      references: target ? [...refs.filter(r => r.id !== target.id || r.kind !== target.kind), target] : refs }
  }), [update])
  const intent = (): RunIntent => {
    if (!hasDraft) return { type: 'generate' }
    const content = references.length ? `${references.map(r => `${referenceLabel(r)}（ID：${r.id}）`).join('\n')}\n\n${text}` : text
    return { type: 'send', text: content, ...(images.length && { imageIds: images }) }
  }
  const sent = (id: string) => {
    if (!hasDraft) return
    update(id, current => ({
      text: current.text === text ? '' : current.text,
      images: current.images.filter(image => !images.includes(image)),
      references: current.references.filter(ref => !references.includes(ref)),
    }))
  }
  return {
    text, images, references, hasDraft, intent, sent, composerRef, composing, attachImages, guideDraft,
    setText: (id: string, value: string) => update(id, current => ({ ...current, text: value })),
    prefill: (id: string, value: string) => update(id, current => current.text ? current : { ...current, text: value }),
    removeImage: (id: string, image: string) => update(id, current => ({ ...current, images: current.images.filter(i => i !== image) })),
    removeReference: (id: string, ref: GuideReference) => update(id, current => ({ ...current, references: current.references.filter(r => r !== ref) })),
  }
}
