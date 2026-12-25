import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowLeft, ChevronDown, X } from 'lucide-react'
import { Button, IconButton } from './button'
import { Dialog } from './dialog'
import { useMediaQuery } from '../../lib/use-media-query'

export type PaneStatus = {
  title: string; category: string; busy: boolean; modified: string[]; issue?: string
  draftImages?: string[]; back?: string; fullWidth?: boolean; descriptionId?: string; items?: { id: string; name: string }[]
}
export type PaneControls = { save: () => void; back?: () => void; leavePage?: () => Promise<boolean> }
export const PaneContext = createContext<{
  active: boolean; report: (status: PaneStatus) => void; controls: RefObject<PaneControls | null>; close: () => void
} | null>(null)

// 首次修改后保留当时的版本；保存成功后跟随后台读回的规范化值，不在表单里推算下一版本。
export function useSettingsDraft<T extends { revision: number }>(saved: T) {
  const [draft, replace] = useState<T>()
  const update = (fields: Partial<T>) => replace(previous => ({ ...(previous ?? saved), ...fields }))
  return { value: draft ?? saved, replace, update, reset: () => replace(undefined) }
}

// 各编辑器保留自己的草稿和校验。窗口只接收导航标记和当前可执行的操作。
export function SettingsPane({ children, heading, headingClass = '', className = '', onSave, onBack, leavePage, ...status }: PaneStatus & {
  heading: ReactNode; headingClass?: string; className?: string; children: ReactNode
  onSave: () => void; onBack?: () => void; leavePage?: () => Promise<boolean>
}) {
  const { active, report, controls, close } = useContext(PaneContext)!
  const previous = useRef('')
  const lastField = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (!active || status.busy) return
    const field = lastField.current
    const focused = document.activeElement
    if (field?.checkVisibility() && (focused === document.body || !focused?.checkVisibility())) field.focus({ preventScroll: true })
  }, [active, status.busy])
  useLayoutEffect(() => {
    if (active) controls.current = { save: onSave, back: onBack, leavePage }
    const signature = JSON.stringify(status)
    if (signature !== previous.current) { previous.current = signature; report(status) }
  })
  return <fieldset hidden={!active} onFocusCapture={event => { lastField.current = event.target }} className={`settings-workspace ${className}`} aria-busy={status.busy} disabled={status.busy}>
    <header className={`settings-page-header ${headingClass}`}>
      {status.fullWidth && status.back && onBack && <IconButton className="settings-desktop-back" aria-label={status.back} title={status.back} onClick={onBack}><ArrowLeft size={16} /></IconButton>}
      <div className="settings-page-header-main">{heading}</div>
      {!status.back && <IconButton className="settings-desktop-close" aria-label={`关闭${status.title}`} title="关闭设置" onClick={close}><X size={18} /></IconButton>}
    </header>
    {children}
  </fieldset>
}

export function SettingsActions({ label, disabled, changed, submit, cancel }: {
  label: string; disabled: boolean; changed: boolean; submit: (finish: boolean) => void; cancel: () => void
}) {
  return <div className="settings-footer-actions">
    {changed && <Button variant="quiet" disabled={disabled} onClick={() => submit(false)}>保存并继续</Button>}
    <Button variant="secondary" onClick={cancel}>取消</Button>
    <Button disabled={disabled} onClick={() => submit(true)}>{label}</Button>
  </div>
}

export function SettingsDialog({ status, navigation, search, children, dismiss, onSave, onBack, location, focusContent }: {
  status: PaneStatus; navigation: ReactNode; search: ReactNode; children: ReactNode; location: object; focusContent: boolean
  dismiss: () => void; onSave: () => void; onBack: () => void
}) {
  const { title, category, busy, back, fullWidth, descriptionId } = status
  const narrow = useMediaQuery('(max-width: 759px)')
  const [expanded, expand] = useState(false)
  const show = !fullWidth && narrow && expanded
  const toggle = useRef<HTMLButtonElement>(null)
  const nav = useRef<HTMLElement>(null)
  const layout = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { expand(false) }, [location, narrow])
  useLayoutEffect(() => {
    const current = nav.current?.querySelector<HTMLElement>('[aria-current=page]')
    if (show) { current?.focus(); return }
    if (busy) return
    current?.scrollIntoView({ block: 'nearest' })
    const panel = layout.current?.querySelector<HTMLElement>('.settings-workspace:not([hidden])')
    const field = panel && [...panel.querySelectorAll<HTMLElement>('[data-settings-focus]')].find(el => el.checkVisibility())
    if (!focusContent && !narrow && document.activeElement === current) return
    if (field && !field.matches(':disabled')) {
      field.scrollIntoView({ block: 'nearest' }); field.focus({ preventScroll: true })
      return
    }
    const focused = document.activeElement
    if (focused === document.body || !focused?.checkVisibility() || (narrow && nav.current?.contains(focused))) {
      const fallback = narrow ? toggle.current : current
      fallback?.focus({ preventScroll: true })
    }
  }, [location, focusContent, show, narrow, busy])
  const exit = show ? { label: '返回当前设置', action: () => expand(false) } : back ? { label: back, action: onBack } : undefined
  return <Dialog title={title} bare className="settings-dialog" descriptionId={descriptionId} onSave={onSave}
    {...(exit ? { back: exit } : { onClose: dismiss, closeLabel: `关闭${title}` })}
    headerContent={!fullWidth && <button ref={toggle} type="button" className="settings-category-toggle" disabled={busy} aria-label="设置分类" aria-expanded={show}
      onClick={() => expand(!show)}><span className="truncate">{show ? '选择分类' : category}</span><ChevronDown size={14} aria-hidden="true" /></button>}>
    <div ref={layout} className="settings-layout" data-compact-nav={!show || undefined}>
      {!fullWidth && <nav className="settings-navigation" aria-label="设置分类" ref={nav} inert={busy}>
        <div className="settings-nav-header"><div className="settings-nav-bar">{back && <IconButton title={back} aria-label={back} className="settings-desktop-back" onClick={onBack}><ArrowLeft size={16} /></IconButton>}<span className="settings-nav-title">设置</span></div>{search}</div>
        <div className="settings-nav-scroll">{navigation}</div>
      </nav>}
      <div className="settings-panes">{children}</div>
    </div>
  </Dialog>
}
