import { useMemo } from 'react'
import { useEntityContentPreview } from './EntityContentPicker'
import { contentKindLabels, contentRefKey, type ContentDraft, type ContentRef } from '@chatsupi/core/entity-content'
import { resourceKinds, resolvePanelContent, statusContentSlots, type StatusPanel, type StatusValues } from '@chatsupi/core/status-panel'
import { StatusPanelContent } from './StatusPanel'

export function PanelContentBindings({ draft, design, bindings, change, values }: {
  draft: ContentDraft; design: StatusPanel; values: StatusValues; bindings: Record<string, ContentRef>; change: (next: Record<string, ContentRef>) => void
}) {
  const kinds = useMemo(() => resourceKinds(design.layout), [design.layout])
  const { preview, error } = useEntityContentPreview(draft, bindings, kinds)
  const items = preview?.items ?? []
  const slots = new Map(statusContentSlots(design.layout).map(s => [s.slot, s]))
  const byKey = new Map(items.map(item => [contentRefKey(item.ref), item]))
  return <section className="settings-disclosure mt-2" aria-label="只读内容来源"><h4>只读内容来源</h4>
    <p className="hint">按本实体绑定。会话跟随来源及其正文覆盖，显示不会额外发送给模型。</p>
    {!!kinds.length && <p>自动接管：{kinds.map(k => contentKindLabels[k]).join('、')}。无需绑定来源。</p>}
    {error && <p role="alert" className="error-box">{error}</p>}
    {[...slots.values()].map(({ slot, label, valueType }) => {
      const ref = bindings[slot], key = ref && contentRefKey(ref)
      return <label key={slot}>{label} · {contentKindLabels[valueType]}<select value={key ?? ''} disabled={!preview} onChange={event => {
        const selected = byKey.get(event.target.value), next = { ...bindings }
        if (selected) next[slot] = selected.ref
        else delete next[slot]
        change(next)
      }}>
        <option value="">未绑定</option>
        {key && byKey.get(key)?.kind !== valueType && <option value={key}>原来源不可用</option>}
        {items.filter(item => item.kind === valueType).map(item => <option key={contentRefKey(item.ref)} value={contentRefKey(item.ref)}>{item.label}{items.some(other => other !== item && other.label === item.label && other.kind === item.kind) && typeof item.ref.source === 'object' && '$instance' in item.ref.source ? ` · ${item.ref.source.$instance.slice(0, 8)}` : ''}</option>)}
      </select></label>
    })}
    {preview && <details><summary>预览绑定结果</summary><StatusPanelContent design={design} name="实体内容预览" values={values} resources={preview.resources} sources={resolvePanelContent(design.layout, bindings, { read: ref => preview.values[contentRefKey(ref)] })} /></details>}
  </section>
}
