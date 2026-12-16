import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import type { ChatMessage } from '@chatsupi/core/chat-contracts'
import './quick-switcher.css'

export function matchSessionMessages(messages: readonly Pick<ChatMessage, 'id' | 'text'>[], query: string): string[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  return messages
    .filter((message) => message.text.toLowerCase().includes(needle))
    .map((message) => message.id)
}

export function SessionFindBar({
  messages,
  scrollRef,
  focusToken,
  onClose,
}: {
  messages: readonly Pick<ChatMessage, 'id' | 'text'>[]
  scrollRef: RefObject<HTMLDivElement | null>
  focusToken: number
  onClose: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)

  const matches = useMemo(() => matchSessionMessages(messages, query), [messages, query])
  const currentIndex = matches.length ? ((index % matches.length) + matches.length) % matches.length : -1
  const currentId = currentIndex >= 0 ? matches[currentIndex] : null

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusToken])

  useEffect(() => {
    const container = scrollRef.current
    if (!container) return
    const cards = container.querySelectorAll<HTMLElement>('[data-message-id]')
    const matchSet = new Set(matches)
    for (const card of cards) {
      const id = card.dataset.messageId
      if (!id || !matchSet.has(id)) {
        delete card.dataset.findMatch
      } else {
        card.dataset.findMatch = id === currentId ? 'current' : 'hit'
      }
    }
    if (currentId) {
      const target = container.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(currentId)}"]`)
      if (target) {
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
        target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
      }
    }
    return () => {
      for (const card of container.querySelectorAll<HTMLElement>('[data-find-match]')) {
        delete card.dataset.findMatch
      }
    }
  }, [matches, currentId, scrollRef])

  const step = (delta: number) => {
    if (!matches.length) return
    setIndex((current) => (current + delta + matches.length) % matches.length)
  }

  return (
    <div className="session-find-bar" role="search" aria-label="在当前会话中查找">
      <Search size={14} aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        aria-label="查找会话消息"
        placeholder="查找消息…"
        value={query}
        onChange={(event) => { setQuery(event.target.value); setIndex(0) }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          } else if (event.key === 'Enter') {
            event.preventDefault()
            step(event.shiftKey ? -1 : 1)
          }
        }}
      />
      {query.trim() && (
        <span className="session-find-count" aria-live="polite">
          {matches.length ? `${currentIndex + 1} / ${matches.length}` : '无匹配'}
        </span>
      )}
      <button type="button" className="icon-button" aria-label="上一条匹配" title="上一条匹配（Shift+Enter）" disabled={matches.length < 2} onClick={() => step(-1)}>
        <ChevronUp size={15} aria-hidden="true" />
      </button>
      <button type="button" className="icon-button" aria-label="下一条匹配" title="下一条匹配（Enter）" disabled={matches.length < 2} onClick={() => step(1)}>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      <button type="button" className="icon-button" aria-label="关闭查找" title="关闭查找（Esc）" onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  )
}
