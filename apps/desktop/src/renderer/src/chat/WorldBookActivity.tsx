import { useEffect, useMemo, useState } from 'react'
import { BookOpen, LoaderCircle, Pin, Radio, Sparkles } from 'lucide-react'
import type { DraftPreview, RunIntent } from '@chatsupi/core/chat-contracts'
import type { WorldBookPreview } from '@chatsupi/core/world-books'
import { SettingsSection } from '../components/ui/settings'
import './world-books.css'

export function useDraftPreview(input: { sessionId?: string; version?: number; globalRevision?: number; entityRevision?: number; tokenRevision: number; intent: RunIntent }) {
  const { sessionId, version, globalRevision, entityRevision, intent } = input
  const { text, imageIds } = intent.type === 'send' ? intent : { text: undefined, imageIds: undefined }
  const query = useMemo(() => sessionId && version !== undefined && text !== undefined
    ? { type: 'send' as const, sessionId, version, text, imageIds } : null, [sessionId, version, text, imageIds, input.tokenRevision])
  const [resolved, setResolved] = useState<{ query: typeof query; globalRevision?: number; entityRevision?: number; preview: DraftPreview } | null>(null)
  useEffect(() => {
    if (!query) return
    let current = true
    const settle = (preview: DraftPreview) => { if (current) setResolved({ query, globalRevision, entityRevision, preview }) }
    const timer = window.setTimeout(() => {
      void window.chatsupiChat.previewDraft(query).then(settle, (cause: unknown) => {
        settle({ ok: false, error: cause instanceof Error ? cause.message : '无法读取世界书状态' })
      })
    }, 180)
    return () => { current = false; window.clearTimeout(timer) }
  }, [query, globalRevision, entityRevision])
  return query && resolved?.query === query && resolved.globalRevision === globalRevision && resolved.entityRevision === entityRevision ? resolved.preview : null
}

export function WorldBookActivitySection({ title, activity, includesDraft = false, live = false, stale = false }: {
  title: string; activity: WorldBookPreview | null; includesDraft?: boolean; live?: boolean; stale?: boolean
}) {
  const bookCount = activity?.ok ? activity.books.length : 0
  const entryCount = activity?.ok ? activity.books.reduce((sum, book) => sum + book.entries.length, 0) : 0
  return <SettingsSection className={`wb-activity ${live ? 'is-live' : ''}`} aria-label={title}>
    <div className="wb-activity-head">
      <div className="wb-activity-title">
        {live ? <Radio size={13} aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}
        <h3>{title}</h3>
      </div>
      <div className="wb-activity-badges">
        {live && <span className="ui-pill is-accent">已冻结</span>}
        {includesDraft && <span className="ui-pill is-accent">含当前草稿</span>}
        {stale && <span className="ui-pill is-warning" title="预计结果按已保存的选书计算，保存后更新">按已保存选书计算</span>}
        {bookCount > 0 && <span className="ui-pill is-mono">{bookCount} 本 · {entryCount} 条</span>}
      </div>
    </div>
    {!activity ? <div className="wb-activity-empty" role="status">
      <LoaderCircle size={14} className="wb-spin" aria-hidden="true" />
      <span>正在检查世界书…</span>
    </div> : !activity.ok
      ? <p className="warning-box">{activity.error}</p> : activity.books.length === 0
        ? <div className="wb-activity-empty">
          <BookOpen size={14} aria-hidden="true" />
          <span>没有参与的世界书。</span>
        </div>
        : <ul className="wb-activity-books">
          {activity.books.map((book) => <li key={book.id} className="wb-activity-book">
            <div className="wb-activity-book-head">
              <BookOpen size={13} className="wb-activity-book-icon" aria-hidden="true" />
              <strong className="wb-activity-book-name" title={book.name}>{book.name}</strong>
              <span className="wb-activity-book-count">{book.entries.length} 条</span>
            </div>
            <ul className="wb-activity-entries">
              {book.entries.map(({ id, name, reason }) => <li key={id} className="wb-activity-entry">
                <span className="wb-activity-entry-name">{name}</span>
                {reason === 'constant'
                  ? <span className="wb-reason is-constant"><Pin size={11} aria-hidden="true" />常驻</span>
                  : <span className="wb-reason is-match">
                    <span className="wb-reason-source">{reason.message === 'draft' ? '当前草稿' : `第 ${reason.message} 条消息`}命中</span>
                    <span className="wb-reason-keyword">「{reason.keyword}」</span>
                  </span>}
              </li>)}
            </ul>
          </li>)}
        </ul>}
  </SettingsSection>
}
