import { ChevronRight } from 'lucide-react'
import { useId, useState, type ComponentProps, type ReactNode } from 'react'

type ToggleOptions = Pick<ComponentProps<'button'>, 'aria-label' | 'aria-description' | 'title'> & { variant?: 'activity' | 'step' }

export function ActivityToggle({ expanded, controls, toggle, children, action, variant = 'activity', ...info }: ToggleOptions & {
  expanded: boolean; controls: string; toggle: () => void; children: ReactNode; action?: ReactNode
}) {
  const className = action ? 'activity-trigger' : variant === 'step' ? 'step-toggle' : 'activity-toggle'
  const trigger = <button type="button" className={className} aria-expanded={expanded} aria-controls={controls} onClick={toggle} {...info}>
    <ChevronRight size={12} className={expanded ? 'is-expanded' : undefined} aria-hidden="true" />
    {children}
  </button>
  return action ? <span className="activity-toggle activity-split" data-expanded={expanded}>{trigger}{action}</span> : trigger
}

// 单项由外层开关控制。变回多项时保留展开状态，授权等条件变化后按新状态决定是否展开。
export function useActivityExpansion(direct: boolean, { key = '', defaultOpen = false }: { key?: string | boolean; defaultOpen?: boolean } = {}) {
  const [choice, setChoice] = useState(direct ? { key, expanded: true } : null)
  const expanded = choice?.key === key ? choice.expanded : defaultOpen
  if (direct && !expanded) setChoice({ key, expanded: true })
  return [expanded, (open: boolean) => setChoice({ key, expanded: open })] as const
}

export function ActivityFold({ summary, expandedSummary, children, variant = 'activity', direct = false, hasIssue = false, ...info }: ToggleOptions & {
  summary: ReactNode; expandedSummary?: string; children: ReactNode; direct?: boolean; hasIssue?: boolean
}) {
  const [expanded, setExpanded] = useActivityExpansion(direct)
  const id = useId()
  const base = variant === 'step' ? 'execution-step' : 'reply-activity'
  return <section className={direct ? undefined : hasIssue ? `${base} has-issue` : base} data-expanded={expanded}>
    {!direct && <div className="activity-header">
      <ActivityToggle expanded={expanded} controls={id} toggle={() => setExpanded(!expanded)} variant={variant} {...info}>
        {expanded && expandedSummary ? expandedSummary : summary}
      </ActivityToggle>
    </div>}
    <div id={id} className={direct ? undefined : variant === 'step' ? 'step-content' : 'activity-content'} hidden={!expanded}>{expanded && children}</div>
  </section>
}
