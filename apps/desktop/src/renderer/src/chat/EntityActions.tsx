import type { ReactNode } from 'react'
import { Download, Ellipsis, Pin, PinOff, Sparkles, Settings2, Trash2 } from 'lucide-react'
import { useActionPopover } from '../components/ui/use-action-popover'

type Actions = { kind: 'scene'; download: () => void } | { kind: 'entity'; pinned: boolean; download: () => void; togglePin: () => void }

export function NavigationActions({ name, busy, deleteDisabled, edit, remove, ...actions }: Actions & {
  name: string; busy: boolean; deleteDisabled: boolean; guide: () => void; edit: () => void; remove: () => void
}) {
  const label = actions.kind === 'entity' ? '实体' : '场景'
  return <ActionMenu label={label} name={name} busy={busy}>{activate => <>
      <button type="button" role="menuitem" disabled={busy} onClick={() => activate(edit)}><Settings2 size={14} aria-hidden="true" />{label}设置</button>
      {actions.kind === 'entity' && <>
        <button type="button" role="menuitem" disabled={busy} onClick={() => activate(actions.togglePin)}>{actions.pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}{actions.pinned ? '取消置顶' : '置顶实体'}</button>
      </>}
      <button type="button" role="menuitem" disabled={busy} onClick={() => activate(actions.download)}><Download size={14} aria-hidden="true" />导出{label}</button>
      <button type="button" role="menuitem" disabled={busy} onClick={() => activate(actions.guide)}><Sparkles size={14} aria-hidden="true" />让助手调整此{label}</button>
      <div className="entity-actions-divider" role="separator" />
      <button type="button" role="menuitem" aria-label={`删除${label}${name}`} className="danger-button" disabled={deleteDisabled} onClick={() => activate(remove)}><Trash2 size={14} aria-hidden="true" />删除{label}</button>
  </>}</ActionMenu>
}

export function ActionMenu({ label, name, busy, children }: {
  label: string; name: string; busy: boolean; children: (activate: (action: () => void) => void) => ReactNode
}) {
  const { open, activate, triggerProps, panelProps } = useActionPopover()
  return <div className={`entity-action-menu ${open ? 'is-open' : ''}`}>
    <button type="button" {...triggerProps} className="icon-button entity-action-trigger" aria-label={`${label}操作：${name}`} title={`「${name}」的更多操作`}
      aria-haspopup="menu" disabled={busy}><Ellipsis size={15} aria-hidden="true" /></button>
    <div {...panelProps} role="menu" aria-label={`「${name}」的${label}操作`} className="entity-actions-popover">
      {children(activate)}
    </div>
  </div>
}
