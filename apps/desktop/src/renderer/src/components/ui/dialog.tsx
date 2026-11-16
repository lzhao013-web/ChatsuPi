import { useLayoutEffect, useId, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export function Dialog({ title, children, onClose, className = '', closeLabel = '关闭编辑器', descriptionId, role = 'dialog' }: {
  title: string; children: ReactNode; onClose: () => void; className?: string; closeLabel?: string; descriptionId?: string; role?: 'dialog' | 'alertdialog'
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close() }, [])
  return <dialog ref={ref} role={role} aria-labelledby={titleId} aria-describedby={descriptionId} className={`app-dialog ${className}`} onCancel={(event) => { event.preventDefault(); onClose() }}>
    <header className="mb-5 flex items-center justify-between gap-3"><h2 id={titleId} className="text-lg font-semibold">{title}</h2>
      <button type="button" className="icon-button" aria-label={closeLabel} onClick={onClose}><X size={19} /></button></header>
    {children}
  </dialog>
}
