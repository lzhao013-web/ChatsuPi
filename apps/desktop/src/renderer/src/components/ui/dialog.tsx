import { useLayoutEffect, useId, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export function Dialog({
  title,
  children,
  footer,
  onClose,
  className = '',
  closeLabel = '关闭编辑器',
  descriptionId,
  role = 'dialog',
  bare = false,
  closeOnBackdrop = false,
}: {
  title: string
  children: ReactNode
  footer?: ReactNode
  onClose: () => void
  className?: string
  closeLabel?: string
  descriptionId?: string
  role?: 'dialog' | 'alertdialog'
  bare?: boolean
  closeOnBackdrop?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = ref.current!
    dialog.showModal()
    return () => {
      dialog.close()
      if (previous?.isConnected && !previous.matches(':disabled')) previous.focus({ preventScroll: true })
    }
  }, [])
  return <dialog
    ref={ref}
    role={role}
    aria-labelledby={titleId}
    aria-describedby={descriptionId}
    className={`app-dialog ${bare ? 'app-dialog-bare' : ''} ${className}`}
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose() }}
    onClick={closeOnBackdrop ? (event) => { if (event.target === event.currentTarget) onClose() } : undefined}
  >
    <header className={bare ? 'mb-5 flex items-center justify-between gap-3' : 'app-dialog-header'}>
      <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
      <button type="button" className="icon-button" aria-label={closeLabel} onClick={onClose}><X size={19} aria-hidden="true" /></button>
    </header>
    {bare ? children : <>
      <div className="app-dialog-body">{children}</div>
      {footer && <footer className="app-dialog-footer">{footer}</footer>}
    </>}
  </dialog>
}
