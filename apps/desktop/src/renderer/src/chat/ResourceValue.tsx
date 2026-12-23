import { createContext, useContext } from 'react'
import type { ContentResult, DisplayResource } from '@chatsupi/core/entity-content'
import { AssetImage } from './Appearance'
import { SpeechAudio } from './SpeechAudio'
import { ActivityFold } from './ActivityToggle'
import { MarkdownContent } from './MarkdownContent'

export const ResourcePlayback = createContext<{ playId?: string; consumed: (id?: string) => void } | null>(null)

export function ResourceValue({ result, label, playback = false, compact = false }: { result: ContentResult; label: string; playback?: boolean; compact?: boolean }) {
  const request = useContext(ResourcePlayback)
  if ('issue' in result) return <small className="hint">{result.issue}</small>
  switch (result.kind) {
    case 'image': return <AssetImage zoomable id={result.value} alt={label} className={compact ? 'reply-thumbnail' : 'status-content-image max-h-96 max-w-full rounded-lg object-contain'} />
    case 'audio': return <SpeechAudio key={result.value} kind="asset" id={result.value} label={label} compact={compact} autoPlay={playback && request?.playId === result.value} consumed={request?.consumed} />
    case 'list': return <ul>{result.value.map((text, i) => <li key={i}>{text}</li>)}</ul>
    case 'boolean': return <span>{result.value ? '是' : '否'}</span>
    case 'text': case 'number': return <span className="status-content-text">{result.value}</span>
  }
}

/** 默认展示位置只看资源类型。任务进度、授权和生成详情仍属于原操作。 */
export function MessageResources({ items, nested = false, direct = false }: { items: readonly DisplayResource[]; nested?: boolean; direct?: boolean }) {
  return items.map(({ id, label, content }) => content.kind === 'text'
    ? <ActivityFold key={id} direct={direct} variant={nested ? 'step' : 'activity'} summary={<span>查看{label}</span>}><MarkdownContent text={content.value} className="activity-markdown" /></ActivityFold>
    : content.kind === 'image' || content.kind === 'audio'
      ? <figure className={`message-resource message-resource-${content.kind}`} key={id}><ResourceValue result={content} label={label} playback /></figure>
      : <figure className="message-resource message-resource-card" key={id}><figcaption>{label}</figcaption><ResourceValue result={content} label={label} playback /></figure>)
}
