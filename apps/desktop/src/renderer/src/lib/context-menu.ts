import type { MouseEvent } from 'react'
import type { DesktopContextMenuEntry } from '../../../shared/desktop'

export function shouldPreserveBrowserContextMenu(event: MouseEvent): boolean {
  const target = event.target
  if (!(target instanceof Element)) return true
  if (target.closest('input, textarea, select, [contenteditable="true"], a[href], .markdown-body pre')) {
    return true
  }
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
    const inside = Array.from(selection.getRangeAt(0).getClientRects()).some((rect) =>
      event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom,
    )
    if (inside) return true
  }
  return false
}

export async function openNativeContextMenu(
  event: MouseEvent,
  entries: readonly DesktopContextMenuEntry[],
  handlers: Record<string, () => void>,
  { allowOnEditable = false }: { allowOnEditable?: boolean } = {},
): Promise<void> {
  const showContextMenu = window.chatsupiDesktop?.showContextMenu
  if (!showContextMenu || !entries.length) return
  if (!allowOnEditable && shouldPreserveBrowserContextMenu(event)) return
  event.preventDefault()
  event.stopPropagation()
  const picked = await showContextMenu(entries)
  if (picked) handlers[picked]?.()
}
