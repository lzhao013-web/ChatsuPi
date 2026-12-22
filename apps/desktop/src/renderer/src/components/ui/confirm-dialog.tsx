import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MessageSquare, Trash2 } from 'lucide-react'
import { Button, type ButtonVariant } from './button'
import { Dialog } from './dialog'

export interface ConfirmOptions {
  title: string
  description: string
  impact?: string
  impactListLabel?: string
  impactItems?: string[]
  impactFooter?: string
  warning?: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'danger' | 'primary'
  destructiveIcon?: boolean
}

export function ConfirmDialog({
  options,
  onConfirm,
  onCancel,
  inline,
  children,
  confirmDisabled,
}: {
  inline?: boolean
  children?: ReactNode
  confirmDisabled?: boolean
  options: ConfirmOptions
  onConfirm: () => void
  onCancel: () => void
}) {
  const descriptionId = useId()
  const cancelButton = useRef<HTMLButtonElement>(null)
  useEffect(() => { cancelButton.current?.focus() }, [])
  const variant: ButtonVariant = options.tone === 'primary' ? 'primary' : 'danger'
  const dialog = (
    <Dialog
      title={options.title}
      role="alertdialog"
      className="delete-confirmation"
      descriptionId={descriptionId}
      closeLabel="关闭确认弹窗"
      onClose={onCancel}
      footer={<div className="app-dialog-actions">
        <Button type="button" variant="secondary" ref={cancelButton} onClick={onCancel}>{options.cancelLabel ?? '取消'}</Button>
        <Button type="button" variant={variant} disabled={confirmDisabled} onClick={onConfirm}>
          {options.destructiveIcon && <Trash2 size={15} aria-hidden="true" />}
          {options.confirmLabel ?? '确认'}
        </Button>
      </div>}
    >
      <div id={descriptionId} className="delete-description">
        <p>{options.description}</p>
        {(options.impact || (options.impactItems && options.impactItems.length > 0)) && <section className="delete-impact">
          {options.impact && <p>{options.impact}</p>}
          {options.impactItems && options.impactItems.length > 0 && <ul className="delete-session-list" aria-label={options.impactListLabel ?? '受影响项目'}>
            {options.impactItems.map((item, index) => <li key={`${index}:${item}`}><MessageSquare size={14} aria-hidden="true" /><span>{item}</span></li>)}
          </ul>}
          {options.impactFooter && <p className="mt-3">{options.impactFooter}</p>}
        </section>}
        {children}
        {options.warning && <p className="delete-warning">{options.warning}</p>}
      </div>
    </Dialog>
  )
  // 原生浮层内的弹窗必须留在其 DOM 子树中，移到 body 会关闭父浮层。
  return inline ? dialog : createPortal(dialog, document.body)
}

export function useConfirm({ inline = false }: { inline?: boolean } = {}) {
  const [pending, setPending] = useState<{ options: ConfirmOptions; resolve: (confirmed: boolean) => void } | null>(null)
  const pendingRef = useRef(pending)
  pendingRef.current = pending

  useEffect(() => () => { pendingRef.current?.resolve(false) }, [])

  const ask = useCallback((options: ConfirmOptions) => new Promise<boolean>((resolve) => {
    pendingRef.current?.resolve(false)
    setPending({ options, resolve })
  }), [])

  const discard = (description: string) => ask({
    title: '放弃未保存的修改？', description, cancelLabel: '继续编辑', confirmLabel: '放弃修改',
  })

  const finish = useCallback((confirmed: boolean) => {
    const current = pendingRef.current
    if (!current) return
    pendingRef.current = null
    setPending(null)
    current.resolve(confirmed)
  }, [])

  const confirmDialog = pending
    ? <ConfirmDialog inline={inline} options={pending.options} onConfirm={() => finish(true)} onCancel={() => finish(false)} />
    : null

  return { ask, discard, confirmDialog }
}
