import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'

const pageSize = 40

// 每个会话独立挂载。只向前扩展，追加消息不会卸载已经打开的菜单、详情或选区。
export function useHistoryWindow(count: number, requiredIndex: number, finding: boolean, follow: RefObject<boolean>, followBottom: () => void) {
  const column = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ card: Element; top: number } | null>(null)
  const limit = Math.max(0, count - pageSize)
  const [start, setStart] = useState(limit)
  const from = Math.min(start, limit, requiredIndex < 0 ? count : requiredIndex)

  const prepend = useCallback((all = false) => {
    const card = column.current?.querySelector('.message-card')
    if (card) anchor.current = { card, top: card.getBoundingClientRect().top }
    setStart(all ? 0 : Math.max(0, from - pageSize))
  }, [from])

  useLayoutEffect(() => {
    if (from !== start) setStart(from)
    const list = column.current!.parentElement!
    const saved = anchor.current
    anchor.current = null
    if (follow.current) followBottom()
    else if (saved?.card.isConnected) list.scrollTop += saved.card.getBoundingClientRect().top - saved.top
  }, [from, start, follow, followBottom])

  useLayoutEffect(() => {
    if (finding && from) prepend(true)
  }, [finding, from, prepend])

  useEffect(() => {
    // 查找时由命中位置控制滚动，不能在行高变化时抢回底部。
    if (finding) return
    const observer = new ResizeObserver(followBottom)
    observer.observe(column.current!)
    return () => observer.disconnect()
  }, [finding, followBottom])

  const prefetched = useRef(false)
  useEffect(() => {
    if (!from) return
    const list = column.current!.parentElement!
    const scroll = () => {
      if (list.scrollTop < list.clientHeight) prepend()
    }
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, textarea, select'))) return
      if (event.key === 'Home' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) {
        // 在浏览器处理跳到开头或全选之前，补齐可选择的原文。
        flushSync(() => prepend(true))
      }
    }
    const idle = window.requestIdleCallback(() => {
      if (!prefetched.current || list.scrollHeight <= list.clientHeight) {
        prefetched.current = true
        prepend()
      }
    })
    list.addEventListener('scroll', scroll)
    window.addEventListener('keydown', key)
    return () => {
      window.cancelIdleCallback(idle)
      list.removeEventListener('scroll', scroll)
      window.removeEventListener('keydown', key)
    }
  }, [from, prepend])

  return { column, from }
}
