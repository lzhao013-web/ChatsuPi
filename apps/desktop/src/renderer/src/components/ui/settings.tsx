import { createElement, useId, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, GripVertical, Plus, Trash2 } from 'lucide-react'
import { Button } from './button'
import './settings.css'

export function SettingsSection({ title, action, children, ...props }: ComponentProps<'section'> & { action?: ReactNode }) {
  const heading = useId()
  return <section aria-labelledby={title && !props['aria-label'] ? heading : undefined} {...props} className={`settings-section ${props.className ?? ''}`}>
    {title && <div className="settings-section-heading"><h4 id={heading}>{title}</h4>{action && <div className="settings-section-actions">{action}</div>}</div>}
    {children}
  </section>
}

// 只截断收起时的选中项。展开后的选项仍由原生选择器显示完整名称。
export function SettingSelect({ children, ...props }: Omit<ComponentProps<'select'>, 'multiple' | 'size'>) {
  return <select {...props}>
    <button type="button" className="min-w-0 text-left">{createElement('selectedcontent', { className: 'block min-w-0 truncate' })}</button>
    {children}
  </select>
}

export function SettingSwitch({ label, description, checked, change }: {
  label: string; description: string; checked: boolean; change: (value: boolean) => void
}) {
  const id = useId()
  return <div className="settings-switch-row">
    <div><label htmlFor={id}>{label}</label><p className="settings-description" id={`${id}-hint`}>{description}</p></div>
    <input id={id} className="settings-switch" type="checkbox" role="switch" aria-describedby={`${id}-hint`} checked={checked} onChange={event => change(event.target.checked)} />
  </div>
}

export function ResourceBrowser({ label, tools, items, actions, back, library, backDisabled, children }: {
  label: string; tools?: ReactNode; items: ReactNode; actions: ReactNode; back?: () => void; library?: string; backDisabled?: boolean; children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const origin = useRef<HTMLButtonElement | null>(null)
  const scroll = useRef(0)
  const detail = !!back
  const previous = useRef(detail)
  useLayoutEffect(() => {
    if (previous.current === detail) return
    previous.current = detail
    const container = root.current!
    const viewport = container.closest('.settings-content')
    if (!viewport) return
    const trigger = container.querySelector<HTMLButtonElement>('.resource-browser-bar button')
    if (detail) {
      viewport.scrollTop += container.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      trigger?.focus({ preventScroll: true })
    } else {
      viewport.scrollTop = scroll.current
      const target = origin.current
      if (target?.isConnected && !target.disabled && target.checkVisibility()) target.focus({ preventScroll: true })
      else trigger?.focus()
    }
  }, [detail])
  return <div className="resource-browser" ref={root}>
    <aside aria-label={label} className={detail && library ? 'resource-library-header' : undefined} onClickCapture={event => {
      if (!detail && event.target instanceof Element) {
        origin.current = event.target.closest('button')
        scroll.current = event.currentTarget.closest('.settings-content')?.scrollTop ?? 0
      }
    }}>
      <div className="resource-browser-bar">
        {back ? <button type="button" className="text-button" disabled={backDisabled} onClick={back}><ChevronLeft size={16} aria-hidden="true" />返回{library ?? label}</button> : <h4>{label}</h4>}
        {actions}
      </div>
      <div hidden={detail}>{tools}<div className="resource-browser-list">{items}</div></div>
    </aside>
    {children}
  </div>
}

export function ResourceSwitcher({ label, value, disabled, select, children }: {
  label: string; value: string; disabled?: boolean; select: (id: string) => void; children: ReactNode
}) {
  return <select aria-label={label} value={value} disabled={disabled} onChange={event => {
    event.currentTarget.closest('.settings-content')?.scrollTo({ top: 0 })
    select(event.target.value)
  }}>{children}</select>
}

export function ResourceLink({ children, ...props }: ComponentProps<'button'>) {
  return <button {...props} type="button" className="resource-link"><span>{children}</span><ChevronRight size={16} aria-hidden="true" /></button>
}

export function ResourceEditor({ label, tools, items, actions, children }: {
  label: string; tools?: ReactNode; items: ReactNode; actions?: ReactNode; children: ReactNode
}) {
  return <div className="resource-workbench">
    <aside className="resource-sidebar" aria-label={label}>{tools}<div className="resource-list">{items}</div>{actions}</aside>
    <div className="resource-detail">{children}</div>
  </div>
}

type ResourceActionProps = Pick<ComponentProps<'button'>, 'children' | 'onClick' | 'disabled'>

export function ResourceAction({ icon, children, ...props }: ResourceActionProps & { icon: ReactNode }) {
  return <button type="button" className="navigation-action" {...props}>{icon}{children}</button>
}

export function ResourceAdd(props: ResourceActionProps) {
  return <ResourceAction icon={<Plus size={14} aria-hidden="true" />} {...props} />
}

export function ResourceRemove({ children, ...props }: Pick<ComponentProps<'button'>, 'children' | 'onClick' | 'disabled' | 'title' | 'aria-label' | 'aria-describedby'>) {
  return <Button type="button" variant="danger-soft" className="resource-remove" {...props}><Trash2 size={15} aria-hidden="true" />{children}</Button>
}

export function ResourceItem({ children, className = '', ...props }: ComponentProps<'button'>) {
  return <button {...props} type="button" className={`resource-item ${className}`}>{children}</button>
}

export function DragHandle({ label = '按住拖动调整顺序' }: { label?: string }) {
  return <span className="drag-handle" aria-hidden="true" title={label}><GripVertical size={14} /></span>
}

export function OrderActions({ index, count, name, title = name, keepFocus, move }: {
  index: number; count: number; name: string; title?: string; keepFocus?: boolean
  move: (direction: -1 | 1, control: HTMLButtonElement) => void
}) {
  return <>{([-1, 1] as const).map(direction => {
    const blocked = direction === -1 ? index === 0 : index === count - 1
    const text = direction === -1 ? '上移' : '下移', Icon = direction === -1 ? ArrowUp : ArrowDown
    return <button key={direction} type="button" className="icon-button" title={`${text}${title}`} aria-label={`${text}${name}`}
      disabled={!keepFocus && blocked} aria-disabled={keepFocus ? blocked : undefined} onClick={event => { if (!blocked) move(direction, event.currentTarget) }}><Icon size={15} aria-hidden="true" /></button>
  })}</>
}
