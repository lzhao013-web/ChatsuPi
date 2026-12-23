import { useEffect, useId, useRef } from 'react'
import { useActivityExpansion } from './ActivityToggle'
import { ChevronRight, CirclePause, Layers2, LoaderCircle, Settings } from 'lucide-react'
import type { RunProgress } from '@chatsupi/core/chat-contracts'
import { MarkdownContent } from './MarkdownContent'

type SessionPhase = RunProgress['phase'] | 'approval'
export const phaseLabels = { preparing: '正在准备回复', finalizing: '正在定稿', attaching: '正在整理附加内容', waiting: '等待模型响应', thinking: '正在思考', output: '正在输出', tools: '处理工具调用', settling: '正在处理本轮状态与选项', approval: '等待工具授权' } satisfies Record<SessionPhase, string>

export function SessionRunIndicator({ phase }: { phase: SessionPhase }) {
  return <span className="session-run-indicator" data-phase={phase} aria-hidden="true" title={phaseLabels[phase]}>
    {['waiting', 'preparing', 'finalizing', 'attaching'].includes(phase) && <LoaderCircle className="session-run-spinner" />}
    {phase === 'thinking' && <span className="generation-dots"><i /><i /><i /></span>}
    {phase === 'output' && <span className="session-run-writing"><i /><i /><i /></span>}
    {phase === 'tools' && <Settings />}
    {phase === 'approval' && <CirclePause />}
    {phase === 'settling' && <Layers2 />}
  </span>
}

export function GenerationStatus({ phase, label }: { phase: RunProgress['phase']; label?: string }) {
  const text = label ?? phaseLabels[phase]
  return <span className={`generation-status phase-${phase}`} role="status" data-testid="generation-status" data-phase={phase}>
    <span className="generation-dots" aria-hidden="true"><i /><i /><i /></span><span>{text}</span>
  </span>
}

export function ThinkingPanel({ thinking, active = false, showStatus = true, direct = false }: { thinking: string; active?: boolean; showStatus?: boolean; direct?: boolean }) {
  const [expanded, setExpanded] = useActivityExpansion(direct)
  const id = useId()
  const content = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  useEffect(() => {
    if (active && expanded && following.current && content.current) content.current.scrollTop = content.current.scrollHeight
  }, [thinking, active, expanded])
  if (!thinking && !active) return null
  return <section className="thinking-panel reading-disclosure" data-testid="thinking-content">
    {!direct && <button type="button" className="thinking-toggle" aria-label={active ? '思考中' : '思考内容'} aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
      <ChevronRight size={12} className={expanded ? 'is-expanded' : ''} aria-hidden="true" />
      {active && showStatus ? <GenerationStatus phase="thinking" label="思考中" /> : <span>{active ? '思考中' : '思考内容'}</span>}
    </button>}
    <div id={id} ref={content} hidden={!expanded} className="thinking-text" onScroll={() => { const el = content.current!; following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}><MarkdownContent text={thinking || '等待思考内容…'} className="thinking-markdown" /></div>
  </section>
}
