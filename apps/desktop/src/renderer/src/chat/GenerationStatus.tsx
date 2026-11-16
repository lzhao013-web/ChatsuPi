import { useEffect, useRef, useState } from 'react'
import { Brain, ChevronRight } from 'lucide-react'
import type { RunProgress } from '@chatsupi/core/chat-contracts'
import { MarkdownContent } from './MarkdownContent'

export function GenerationStatus({ phase, label }: { phase: RunProgress['phase']; label?: string }) {
  const text = label ?? { waiting: '等待模型响应', thinking: '正在思考', output: '正在输出', tools: '处理工具调用' }[phase]
  return <div className={`generation-status phase-${phase}`} role="status" data-testid="generation-status" data-phase={phase}>
    <span className="generation-dots" aria-hidden="true"><i /><i /><i /></span><span>{text}</span>
  </div>
}

export function ThinkingPanel({ thinking, active = false }: { thinking: string; active?: boolean }) {
  const [expanded, setExpanded] = useState(true)
  const content = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  useEffect(() => {
    if (active && expanded && following.current && content.current) content.current.scrollTop = content.current.scrollHeight
  }, [thinking, active, expanded])
  if (!thinking && !active) return null
  return <section className="thinking-panel" data-testid="thinking-content">
    <button className="thinking-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <ChevronRight size={13} className={expanded ? 'is-expanded' : ''} /><Brain size={14} /><span>{active ? '思考中' : '思考内容'}</span>
    </button>
    <div ref={content} hidden={!expanded} className="thinking-text" onScroll={() => { const el = content.current!; following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}><MarkdownContent text={thinking || '等待思考内容…'} className="thinking-markdown" /></div>
  </section>
}
