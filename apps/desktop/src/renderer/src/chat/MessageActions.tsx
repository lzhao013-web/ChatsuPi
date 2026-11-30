import type { ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'
import { useActionPopover } from '../components/ui/use-action-popover'

export function MessageActions({ primary, menu, versions }: {
  primary: ReactNode
  menu: (activate: (action: () => void) => void) => ReactNode
  versions?: ReactNode
}) {
  const { open, activate, triggerProps, panelProps } = useActionPopover()
  return <div className={`message-action-menu ${open ? 'is-open' : ''}`}>
    <div className="message-actions" role="group" aria-label="消息操作">
      {primary}
      <button type="button" {...triggerProps} className="icon-button message-action-trigger" aria-label="消息操作" title="更多消息操作"><Ellipsis size={15} aria-hidden="true" /></button>
    </div>
    <div {...panelProps} className="message-more-popover" role="group" aria-label="更多消息操作">{menu(activate)}</div>
    {versions}
  </div>
}
