import { useMemo } from 'react'
import { tableIdentity } from '@chatsupi/core/data-table'
import { useEntityContentPreview } from './EntityContentPicker'
import { contentKindLabels, contentRefKey, type ContentDraft, type ContentRef } from '@chatsupi/core/entity-content'
import { describeStatusAutomaticResources, statusResourcePresentation, resolvePanelContent, statusContentSlots, type StatusPanel, type StatusValues } from '@chatsupi/core/status-panel'
import { StatusPanelContent } from './StatusPanel'

export function PanelContentBindings({ draft, design, bindings, change, values }: {
  draft: ContentDraft; design: StatusPanel; values: StatusValues; bindings: Record<string, ContentRef>; change: (next: Record<string, ContentRef>) => void
}) {
  const automatic = useMemo(() => statusResourcePresentation(design.html).automatic, [design.html])
  const { preview, error } = useEntityContentPreview(draft, bindings, automatic)
  const tables = draft.instances.filter(i => i.moduleId === tableIdentity.moduleId)
  const sceneTables = new Set(tables.filter(i => draft.sceneMemberId && (i.config.scope === 'scene' || i.config.scope === 'member')).map(i => i.instanceId))
  const items = preview?.items.map(item => {
    const { source } = item.ref
    return typeof source === 'object' && '$instance' in source && sceneTables.has(source.$instance) ? { ...item, label: `场景 · ${item.label}` } : item
  }) ?? []
  const slots = new Map(statusContentSlots(design.html).map(s => [s.slot, s]))
  const byKey = new Map(items.map(item => [contentRefKey(item.ref), item]))
  return <section className="settings-disclosure mt-2" aria-label="只读内容来源"><h4>只读内容来源</h4>
    <p className="hint">{draft.sceneMemberId ? '可选本成员的来源和场景开放的数据表视图。' : '按当前装配绑定。'}会话跟随来源及其正文覆盖，不会额外发送给模型。{tables.length > 0 && '数据表预览使用初始记录。'}</p>
    {describeStatusAutomaticResources(design.html).map(scope => <p key={scope}>自动接管 · {scope}</p>)}
    {error && <p role="alert" className="error-box">{error}</p>}
    {[...slots.values()].map(({ slot, label, type }) => {
      const ref = bindings[slot], key = ref && contentRefKey(ref)
      return <label key={slot}>{label} · {contentKindLabels[type]}<select value={key ?? ''} disabled={!preview} onChange={event => {
        const selected = byKey.get(event.target.value), next = { ...bindings }
        if (selected) next[slot] = selected.ref
        else delete next[slot]
        change(next)
      }}>
        <option value="">未绑定</option>
        {key && byKey.get(key)?.kind !== type && <option value={key}>原来源不可用</option>}
        {items.filter(item => item.kind === type).map(item => <option key={contentRefKey(item.ref)} value={contentRefKey(item.ref)}>{item.label}{items.some(other => other !== item && other.label === item.label && other.kind === item.kind) && typeof item.ref.source === 'object' && '$instance' in item.ref.source ? ` · ${item.ref.source.$instance.slice(0, 8)}` : ''}</option>)}
      </select></label>
    })}
    {preview && <details><summary>预览绑定结果</summary><StatusPanelContent design={design} name="实体内容预览" values={values} resources={preview.resources} sources={resolvePanelContent(design.html, bindings, { read: ref => preview.values[contentRefKey(ref)] })} /></details>}
  </section>
}
