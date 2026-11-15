import { useEffect, useId, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close() }, [])
  return <dialog ref={ref} aria-labelledby={titleId} className="app-dialog" onCancel={(event) => { event.preventDefault(); onClose() }}>
    <header className="mb-5 flex items-center justify-between gap-3"><h2 id={titleId} className="text-lg font-semibold">{title}</h2>
      <button type="button" className="icon-button" aria-label="关闭编辑器" onClick={onClose}><X size={19} /></button></header>
    {children}
  </dialog>
}
