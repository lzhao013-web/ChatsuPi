import { ChevronRight } from 'lucide-react'
import { useId, useState, type ComponentProps, type ReactNode } from 'react'

type ToggleOptions = Pick<ComponentProps<'button'>, 'aria-label' | 'aria-description' | 'title'> & { variant?: 'activity' | 'step' }

export function ActivityToggle({ expanded, controls, toggle, children, variant = 'activity', ...info }: ToggleOptions & {
  expanded: boolean; controls: string; toggle: () => void; children: ReactNode
}) {
  return <button type="button" className={variant === 'step' ? 'step-toggle' : 'activity-toggle'} aria-expanded={expanded} aria-controls={controls} onClick={toggle} {...info}>
    <ChevronRight size={12} className={expanded ? 'is-expanded' : undefined} aria-hidden="true" />
    {children}
  </button>
}

export function ActivityFold({ summary, expandedSummary, children, variant = 'activity', ...info }: ToggleOptions & {
  summary: ReactNode; expandedSummary?: string; children: ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  return <section className={variant === 'step' ? 'execution-step' : 'reply-activity'} data-expanded={expanded}>
    <div className="activity-header">
      <ActivityToggle expanded={expanded} controls={id} toggle={() => setExpanded(!expanded)} variant={variant} {...info}>
        {expanded && expandedSummary ? expandedSummary : summary}
      </ActivityToggle>
    </div>
    <div id={id} className={variant === 'step' ? 'step-content' : 'activity-content'} hidden={!expanded}>{expanded && children}</div>
  </section>
}
