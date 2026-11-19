import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Ellipsis, Pin, PinOff, Settings2, Trash2 } from 'lucide-react'

export function EntityActions({ name, pinned, busy, deleteDisabled, edit, togglePin, remove }: {
  name: string; pinned: boolean; busy: boolean; deleteDisabled: boolean; edit: () => void; togglePin: () => void; remove: () => void
}) {
  const id = useId()
  const menu = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = () => { menu.current!.hidePopover(); trigger.current!.focus() }
  const activate = (action: () => void) => { close(); action() }
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); return }
    const items = [...menu.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const target = event.key === 'ArrowDown' ? (index + 1) % items.length
      : event.key === 'ArrowUp' ? (index - 1 + items.length) % items.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : null
    if (target !== null && items.length) { event.preventDefault(); items[target].focus() }
  }
  return <div className={`entity-action-menu ${open ? 'is-open' : ''}`}
    onBlur={(event) => { if (open && !event.currentTarget.contains(event.relatedTarget)) menu.current!.hidePopover() }}>
    <button type="button" ref={trigger} className="icon-button entity-action-trigger" aria-label={`实体操作：${name}`} title={`「${name}」的更多操作`}
      popoverTarget={id} aria-haspopup="menu" aria-expanded={open} disabled={busy}
      onKeyDown={(event) => { if (event.key === 'ArrowDown') { event.preventDefault(); menu.current!.showPopover() } }}><Ellipsis size={15} aria-hidden="true" /></button>
    <div ref={menu} id={id} popover="auto" role="menu" aria-label={`「${name}」的实体操作`} className="entity-actions-popover" onKeyDown={navigate}
      onToggle={(event) => {
        const next = event.newState === 'open'
        setOpen(next)
        if (next) menu.current!.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
      }}>
      <button type="button" role="menuitem" disabled={busy} onClick={() => activate(edit)}><Settings2 size={14} aria-hidden="true" />实体设置</button>
      <button type="button" role="menuitem" disabled={busy} onClick={() => activate(togglePin)}>{pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}{pinned ? '取消置顶' : '置顶实体'}</button>
      <div className="entity-actions-divider" role="separator" />
      <button type="button" role="menuitem" aria-label={`删除实体${name}`} className="danger-button" disabled={deleteDisabled} onClick={() => activate(remove)}><Trash2 size={14} aria-hidden="true" />删除实体</button>
    </div>
  </div>
}
