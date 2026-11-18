import { useLayoutEffect, useRef } from 'react'

export function SessionTitleLabel({ title, generating }: { title: string; generating: boolean }) {
  const label = useRef<HTMLSpanElement>(null)
  const previous = useRef(title)
  useLayoutEffect(() => {
    if (previous.current === title) return
    previous.current = title
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const writing = label.current!.animate([
      { clipPath: 'inset(0 100% 0 0)', opacity: .55 },
      { clipPath: 'inset(0)', opacity: 1 },
    ], { duration: 720, easing: 'cubic-bezier(.25,.55,.45,1)' })
    return () => writing.cancel()
  }, [title])
  return <span ref={label} className={`block truncate${generating ? ' session-title-generating' : ''}`}>{title}</span>
}

export function SessionTitleStatus() {
  return <span className="sr-only session-title-status" role="status" aria-label="正在生成标题">正在生成标题</span>
}
