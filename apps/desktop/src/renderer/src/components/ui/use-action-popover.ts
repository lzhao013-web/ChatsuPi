import { useId, useRef, useState, type FocusEvent, type KeyboardEvent, type RefObject, type ToggleEvent } from 'react'

export function useActionPopover(initialFocus?: RefObject<HTMLElement | null>) {
  const id = useId(), trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const items = () => [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled), summary')]
  const close = () => {
    panel.current!.hidePopover()
    trigger.current!.focus({ preventScroll: true })
  }
  const leave = (event: FocusEvent) => {
    if (event.relatedTarget !== trigger.current && !panel.current?.contains(event.relatedTarget)) panel.current?.hidePopover()
  }
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); return }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const options = items(), n = options.length
    if (!n) return
    const index = options.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? n - 1
      : event.key === 'ArrowDown' ? (index + 1) % n : (index <= 0 ? n - 1 : index - 1)
    options[next].focus()
  }
  return {
    open,
    activate(action: () => void) { close(); action() },
    triggerProps: {
      ref: trigger, popoverTarget: id, 'aria-controls': id, 'aria-expanded': open, onBlur: leave,
      onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          if (panel.current!.matches(':popover-open')) (items()[0] ?? panel.current!).focus()
          else event.currentTarget.click()
        } else if (event.key === 'Escape' && panel.current!.matches(':popover-open')) { event.preventDefault(); close() }
      },
    },
    panelProps: {
      id, ref: panel, popover: 'auto' as const, tabIndex: -1, onKeyDown: navigate, onBlur: leave,
      onToggle(event: ToggleEvent<HTMLDivElement>) {
        if (event.target !== event.currentTarget) return
        const opened = event.newState === 'open'
        setOpen(opened)
        if (opened && !event.currentTarget.contains(document.activeElement)) {
          if (initialFocus?.current) initialFocus.current.focus()
          else (items()[0] ?? event.currentTarget).focus({ preventScroll: true })
        }
      },
    },
  }
}
