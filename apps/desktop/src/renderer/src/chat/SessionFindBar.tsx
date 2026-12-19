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

const findHighlightHit = 'chatsupi-find-hit'
const findHighlightCurrent = 'chatsupi-find-current'
const excludedHighlightSelector = '.message-footer, .reply-activity > .activity-header, button, input, select, textarea, .sr-only, .message-initialization'

function collectTextRanges(card: HTMLElement, needle: string): Range[] {
  const ranges: Range[] = []
  const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent || parent.closest(excludedHighlightSelector)) return NodeFilter.FILTER_REJECT
      return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    },
  })
  let current: Node | null
  while ((current = walker.nextNode())) {
    const value = current.nodeValue?.toLowerCase() ?? ''
    let from = 0
    while (from <= value.length - needle.length) {
      const at = value.indexOf(needle, from)
      if (at === -1) break
      const range = document.createRange()
      range.setStart(current, at)
      range.setEnd(current, at + needle.length)
      ranges.push(range)
      from = at + needle.length
    }
  }
  return ranges
}

function clearFindHighlights() {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return
  CSS.highlights.delete(findHighlightHit)
  CSS.highlights.delete(findHighlightCurrent)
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

  const needle = query.trim().toLowerCase()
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
    const supportsHighlights = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined'
    const hitRanges: Range[] = []
    const currentRanges: Range[] = []
    for (const card of cards) {
      const id = card.dataset.messageId
      if (!id || !matchSet.has(id)) {
        delete card.dataset.findMatch
      } else {
        const isCurrent = id === currentId
        card.dataset.findMatch = isCurrent ? 'current' : 'hit'
        if (supportsHighlights && needle) {
          const ranges = collectTextRanges(card, needle)
          if (isCurrent) currentRanges.push(...ranges)
          else hitRanges.push(...ranges)
        }
      }
    }
    if (supportsHighlights) {
      if (hitRanges.length) CSS.highlights.set(findHighlightHit, new Highlight(...hitRanges))
      else CSS.highlights.delete(findHighlightHit)
      if (currentRanges.length) CSS.highlights.set(findHighlightCurrent, new Highlight(...currentRanges))
      else CSS.highlights.delete(findHighlightCurrent)
    }
    if (currentId) {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
      const firstRange = currentRanges[0]
      if (firstRange) {
        const rect = firstRange.getBoundingClientRect()
        const box = container.getBoundingClientRect()
        const offset = rect.top - box.top + container.scrollTop - box.height / 2 + rect.height / 2
        container.scrollTo({ top: Math.max(0, offset), behavior: reduced ? 'auto' : 'smooth' })
      } else {
        const target = container.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(currentId)}"]`)
        target?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
      }
    }
    return () => {
      clearFindHighlights()
      for (const card of container.querySelectorAll<HTMLElement>('[data-find-match]')) {
        delete card.dataset.findMatch
      }
    }
  }, [matches, currentId, needle, scrollRef])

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
