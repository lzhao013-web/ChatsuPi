import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'

export function MessageActions({ primary, menu, versions }: {
  primary: ReactNode
  menu: (activate: (action: () => void) => void) => ReactNode
  versions?: ReactNode
}) {
  const id = useId()
  const popover = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = () => { popover.current?.hidePopover(); trigger.current?.focus({ preventScroll: true }) }
  const activate = (action: () => void) => { close(); action() }
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); return }
    const items = [...popover.current!.querySelectorAll<HTMLElement>('button:not(:disabled), summary')]
    const index = items.indexOf(document.activeElement as HTMLElement)
    const target = event.key === 'ArrowDown' ? (index + 1) % items.length
      : event.key === 'ArrowUp' ? (index - 1 + items.length) % items.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : null
    if (target !== null && items.length) { event.preventDefault(); items[target].focus() }
  }
  return <div className={`message-action-menu ${open ? 'is-open' : ''}`}
    onBlur={(event) => {
      const next = event.relatedTarget
      if (open && !popover.current?.contains(next) && next !== trigger.current) popover.current?.hidePopover()
    }}>
    <div className="message-actions" role="group" aria-label="消息操作">
      {primary}
      <button ref={trigger} type="button" className="icon-button message-action-trigger" aria-label="消息操作" title="更多消息操作"
        popoverTarget={id} aria-expanded={open} aria-controls={id}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') { event.preventDefault(); popover.current?.showPopover() }
          if (event.key === 'Escape' && open) { event.preventDefault(); close() }
        }}><Ellipsis size={15} aria-hidden="true" /></button>
    </div>
    <div ref={popover} id={id} popover="auto" tabIndex={-1} className="message-more-popover" role="group" aria-label="更多消息操作"
      onKeyDown={navigate}
      onToggle={(event) => {
        const next = event.newState === 'open'
        setOpen(next)
        if (next) {
          const first = popover.current!.querySelector<HTMLElement>('button:not(:disabled), summary')
          ;(first ?? popover.current!).focus({ preventScroll: true })
        }
      }}>{menu(activate)}</div>
    {versions}
  </div>
}
