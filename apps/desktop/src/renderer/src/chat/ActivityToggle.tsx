import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'

export function ActivityToggle({ expanded, controls, toggle, children }: {
  expanded: boolean; controls: string; toggle: () => void; children: ReactNode
}) {
  return <button type="button" className="activity-toggle" aria-expanded={expanded} aria-controls={controls} onClick={toggle}>
    <ChevronRight size={12} className={expanded ? 'is-expanded' : undefined} aria-hidden="true" />
    {children}
  </button>
}
