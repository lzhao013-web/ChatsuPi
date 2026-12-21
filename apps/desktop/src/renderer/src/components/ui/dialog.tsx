import { useContext, useLayoutEffect, useId, useRef, type KeyboardEventHandler, type ReactNode } from 'react'
import { ArrowLeft, X } from 'lucide-react'
import { DialogTheme } from './dialog-theme'

type DialogExit =
  | { onClose: () => void; closeLabel?: string; back?: never }
  | { back: { label: string; action: () => void }; onClose?: never; closeLabel?: never }

export function Dialog({
  title,
  headerContent,
  children,
  footer,
  onClose,
  back,
  className = '',
  closeLabel = '关闭',
  descriptionId,
  role = 'dialog',
  bare = false,
  suspended = false,
  closeOnBackdrop = false,
  onSave,
  onKeyDownCapture,
}: {
  title: string
  headerContent?: ReactNode
  children: ReactNode
  footer?: ReactNode
  className?: string
  descriptionId?: string
  role?: 'dialog' | 'alertdialog'
  bare?: boolean
  suspended?: boolean
  closeOnBackdrop?: boolean
  onSave?: () => void
  onKeyDownCapture?: KeyboardEventHandler<HTMLDialogElement>
} & DialogExit) {
  const { mode, style } = useContext(DialogTheme)
  const dismiss = back ? back.action : onClose
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const resume = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (suspended) return
    const active = document.activeElement
    const previous = active instanceof HTMLIFrameElement ? active.contentDocument?.querySelector<HTMLElement>(':focus') ?? active
      : active instanceof HTMLElement ? active : null
    const dialog = ref.current!
    dialog.showModal()
    resume.current?.focus({ preventScroll: true })
    return () => {
      const focused = document.activeElement
      resume.current = focused instanceof HTMLElement && dialog.contains(focused) ? focused : null
      dialog.close()
      if (previous?.isConnected && !previous.matches(':disabled')) previous.focus({ preventScroll: true })
    }
  }, [suspended])
  const handleKeyDownCapture: KeyboardEventHandler<HTMLDialogElement> = (event) => {
    if ((event.target as Element).closest('dialog') !== event.currentTarget) return
    onKeyDownCapture?.(event)
    if (event.defaultPrevented || role === 'alertdialog' || event.nativeEvent.isComposing) return
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (onSave) {
        onSave()
        return
      }
      const dialog = ref.current
      if (!dialog) return
      const footers = dialog.querySelectorAll<HTMLElement>('.app-dialog-footer, .module-editor-footer, .settings-footer')
      const footerEl = footers[footers.length - 1]
      const primary = footerEl?.querySelector<HTMLButtonElement>('button.bg-brand-accent:not(:disabled), button[type="submit"]:not(:disabled)')
      primary?.click()
    }
  }
  return <dialog
    ref={ref}
    role={role}
    aria-labelledby={titleId}
    aria-describedby={descriptionId}
    className={`app-dialog ${className}`}
    data-theme={mode}
    style={style}
    onKeyDownCapture={handleKeyDownCapture}
    onKeyDown={event => {
      if (!back || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || document.querySelector(':popover-open')) return
      if ((event.target as Element).closest('dialog') !== event.currentTarget) return
      event.preventDefault()
      if (!event.repeat) back.action()
    }}
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); dismiss() }}
    onClick={closeOnBackdrop ? (event) => { if (event.target === event.currentTarget) dismiss() } : undefined}
  >
    <header className="app-dialog-header" data-back={back ? '' : undefined}>
      {back && <button type="button" className="icon-button" aria-label={back.label} title={back.label} onClick={dismiss}><ArrowLeft size={19} aria-hidden="true" /></button>}
      <h2 id={titleId} className="text-lg font-semibold" title={title}>{title}</h2>
      {headerContent}
      {!back && <button type="button" className="icon-button" aria-label={closeLabel} title={closeLabel} onClick={dismiss}><X size={19} aria-hidden="true" /></button>}
    </header>
    {bare ? children : <>
      <div className="app-dialog-body">{children}</div>
      {footer && <footer className="app-dialog-footer">{footer}</footer>}
    </>}
  </dialog>
}
