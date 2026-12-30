import { useEffect, useState } from 'react'
import { contentKindLabels, contentRefKey, type AutomaticResource, type ContentDraft, type ContentPreview, type ContentRef } from '@chatsupi/core/entity-content'

export function useEntityContentPreview(draft: ContentDraft, bindings?: Record<string, ContentRef>, selections?: readonly AutomaticResource[]) {
  const [loaded, setLoaded] = useState<{ draft: ContentDraft; bindings?: Record<string, ContentRef>; selections?: readonly AutomaticResource[]; preview: ContentPreview } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setError('')
    void window.chatsupiChat.previewEntityContent(draft, Object.values(bindings ?? {}), selections).then(preview => { if (active) setLoaded({ draft, bindings, selections, preview }) })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : '内容来源读取失败') })
    return () => { active = false }
  }, [draft, bindings, selections])
  return { preview: loaded?.draft === draft && loaded.bindings === bindings && loaded.selections === selections ? loaded.preview : null, error }
}

export function ProcessorContentPicker({ draft, selected, change }: { draft: ContentDraft; selected: ContentRef[]; change: (refs: ContentRef[]) => void }) {
  const { preview, error } = useEntityContentPreview(draft)
  const available = preview?.items.filter(item => !item.localOnly && item.kind !== 'image' && item.kind !== 'audio')
  const keys = new Set(selected.map(contentRefKey))
  return <details className="inspector-disclosure"><summary>引用实体公开内容 · {selected.length} 项</summary>
    <p className="hint">所选内容会作为材料发送给本步骤的模型。此处不读取图片或音频。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <div className="processor-chips">{available?.map(item => {
      const key = contentRefKey(item.ref), on = keys.has(key)
      return <button type="button" className="ui-chip" key={key} aria-pressed={on} onClick={() => change(on ? selected.filter(ref => contentRefKey(ref) !== key) : [...selected, item.ref])}>{item.label} · {contentKindLabels[item.kind]}</button>
    })}</div>
    {available && selected.filter(ref => !available.some(item => contentRefKey(item.ref) === contentRefKey(ref))).map(ref => <button type="button" key={contentRefKey(ref)} className="text-button" onClick={() => change(selected.filter(v => contentRefKey(v) !== contentRefKey(ref)))}>{ref.key} · 来源不可用，移除引用</button>)}
  </details>
}
