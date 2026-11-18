import { useId, useRef, useState, type ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'

export function MessageActions({ children, versions }: { children: ReactNode; versions?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  return <div className={`message-action-menu ${open ? 'is-open' : ''}`}
    onBlur={(event) => {
      const next = event.relatedTarget
      if (!event.currentTarget.contains(next) || next?.closest('.reply-versions')) setOpen(false)
    }}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && open && !event.currentTarget.querySelector(':popover-open')) {
        event.preventDefault(); setOpen(false); trigger.current?.focus()
      }
    }}>
    <div className="message-action-entry">
      {versions}
      <button ref={trigger} type="button" className="icon-button message-action-trigger" aria-label="消息操作" title="消息操作"
        aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}><Ellipsis size={15} aria-hidden="true" /></button>
    </div>
    <div id={id} className="message-actions" role="group" aria-label="消息操作">{children}</div>
  </div>
}
