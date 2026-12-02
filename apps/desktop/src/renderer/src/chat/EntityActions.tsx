import { Download, Ellipsis, Pin, PinOff, Settings2, Trash2 } from 'lucide-react'
import { useActionPopover } from '../components/ui/use-action-popover'

export function EntityActions({ name, pinned, busy, deleteDisabled, edit, download, togglePin, remove }: {
  name: string; pinned: boolean; busy: boolean; deleteDisabled: boolean; edit: () => void; download: () => void; togglePin: () => void; remove: () => void
}) {
  const { open, activate, triggerProps, panelProps } = useActionPopover()
  return <div className={`entity-action-menu ${open ? 'is-open' : ''}`}>
    <button type="button" {...triggerProps} className="icon-button entity-action-trigger" aria-label={`实体操作：${name}`} title={`「${name}」的更多操作`}
      aria-haspopup="menu" disabled={busy}><Ellipsis size={15} aria-hidden="true" /></button>
    <div {...panelProps} role="menu" aria-label={`「${name}」的实体操作`} className="entity-actions-popover">
      <button type="button" role="menuitem" disabled={busy} onClick={() => activate(edit)}><Settings2 size={14} aria-hidden="true" />实体设置</button>
      <button type="button" role="menuitem" disabled={busy} onClick={() => activate(togglePin)}>{pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}{pinned ? '取消置顶' : '置顶实体'}</button>
      <button type="button" role="menuitem" disabled={busy} onClick={() => activate(download)}><Download size={14} aria-hidden="true" />导出实体</button>
      <div className="entity-actions-divider" role="separator" />
      <button type="button" role="menuitem" aria-label={`删除实体${name}`} className="danger-button" disabled={deleteDisabled} onClick={() => activate(remove)}><Trash2 size={14} aria-hidden="true" />删除实体</button>
    </div>
  </div>
}
