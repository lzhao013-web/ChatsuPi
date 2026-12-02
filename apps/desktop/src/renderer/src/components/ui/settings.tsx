import { useId, type ComponentProps, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import './settings.css'

export function SettingsSection({ title, action, children, ...props }: ComponentProps<'section'> & { action?: ReactNode }) {
  const heading = useId()
  return <section aria-labelledby={title && !props['aria-label'] ? heading : undefined} {...props} className={`settings-section ${props.className ?? ''}`}>
    {title && <div className="settings-section-heading"><h4 id={heading}>{title}</h4>{action}</div>}
    {children}
  </section>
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
  return <button type="button" className="resource-remove" {...props}><Trash2 size={15} aria-hidden="true" />{children}</button>
}

export function ResourceItem({ children, className = '', ...props }: ComponentProps<'button'>) {
  return <button {...props} type="button" className={`resource-item ${className}`}>{children}</button>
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
