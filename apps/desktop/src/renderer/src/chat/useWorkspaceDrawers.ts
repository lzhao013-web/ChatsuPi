import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMediaQuery } from '../lib/use-media-query'

type Drawer = 'navigation' | 'context' | 'portrait'

function drawerTabStops(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>('button, input, select, summary, [tabindex]')].filter((item) =>
    item.tabIndex >= 0 && !item.matches(':disabled') && item.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true }),
  )
}

export function useWorkspaceDrawers(hasSession: boolean, hasPortrait: boolean, blockedByEditor: boolean, immersive: boolean) {
  const [contextOpen, setContextOpen] = useState(false)
  const [portraitOpen, setPortraitOpen] = useState(false)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const [navigationCollapsed, setNavigationCollapsed] = useState(false)
  const zenSnapshot = useRef<{ nav: boolean; context: boolean; portrait: boolean } | null>(null)
  const narrowNavigation = useMediaQuery('(max-width: 759px)')
  const narrowContext = useMediaQuery('(max-width: 1199px)')
  const showingPortrait = portraitOpen && hasPortrait && hasSession
  const activeDrawer: Drawer | null = immersive ? null : narrowNavigation && navigationOpen
    ? 'navigation'
    : narrowContext && contextOpen && hasSession
      ? 'context'
      : narrowContext && showingPortrait
        ? 'portrait'
        : null
  const contextTrigger = useRef<HTMLButtonElement>(null)
  const portraitTrigger = useRef<HTMLButtonElement>(null)
  const mobileNavTrigger = useRef<HTMLButtonElement>(null)
  const navigationDrawer = useRef<HTMLDivElement>(null)
  const contextDrawer = useRef<HTMLDivElement>(null)
  const portraitDrawer = useRef<HTMLDivElement>(null)
  const drawerReturnFocus = useRef<Drawer | null>(null)
  const contextJump = useRef<{ entryId?: string } | null>(null)
  const desktopNavClose = useRef<HTMLButtonElement>(null)
  const desktopNavOpen = useRef<HTMLButtonElement>(null)
  const pendingNavFocus = useRef<'open' | 'close' | null>(null)
  useEffect(() => {
    const target = pendingNavFocus.current
    if (!target) return
    pendingNavFocus.current = null
    if (target === 'open') desktopNavOpen.current?.focus()
    else desktopNavClose.current?.focus()
  }, [navigationCollapsed])
  const closeDrawer = useCallback((drawer: Drawer) => {
    drawerReturnFocus.current = drawer
    if (drawer === 'navigation') setNavigationOpen(false)
    else if (drawer === 'context') setContextOpen(false)
    else setPortraitOpen(false)
  }, [])
  useLayoutEffect(() => {
    const pending = drawerReturnFocus.current
    drawerReturnFocus.current = null
    if (blockedByEditor || document.querySelector('dialog[open]')) return
    const jump = contextJump.current
    if (jump && contextDrawer.current) {
      contextJump.current = null
      const entry = jump.entryId && contextDrawer.current.querySelector<HTMLDetailsElement>(`[data-entry-id="${CSS.escape(jump.entryId)}"] > details`)
      if (entry) {
        entry.open = true
        const heading = entry.querySelector('summary')!
        heading.focus({ preventScroll: true })
        heading.scrollIntoView({ block: 'nearest' })
      } else drawerTabStops(contextDrawer.current)[0]?.focus()
      return
    }
    if (activeDrawer) {
      const panel = activeDrawer === 'navigation' ? navigationDrawer.current! : activeDrawer === 'context' ? contextDrawer.current! : portraitDrawer.current!
      if (!panel.contains(document.activeElement)) drawerTabStops(panel)[0]?.focus()
    } else if (pending) {
      (pending === 'navigation' ? mobileNavTrigger : pending === 'context' ? contextTrigger : portraitTrigger).current?.focus()
    }
  }, [activeDrawer, blockedByEditor, navigationOpen, contextOpen, portraitOpen])
  const collapseNavigation = useCallback(() => {
    pendingNavFocus.current = 'open'
    setNavigationCollapsed(true)
  }, [])
  const expandNavigation = () => {
    pendingNavFocus.current = 'close'
    setNavigationCollapsed(false)
  }
  useEffect(() => {
    if (!activeDrawer) return
    const panel = activeDrawer === 'navigation' ? navigationDrawer.current! : activeDrawer === 'context' ? contextDrawer.current! : portraitDrawer.current!
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (event.key !== 'Escape' && event.key !== 'Tab')) return
      if (document.querySelector('dialog[open]')) return
      if (event.key === 'Escape') {
        if (document.querySelector(':popover-open')) return
        event.preventDefault(); closeDrawer(activeDrawer); return
      }
      const stops = drawerTabStops(panel)
      const edge = event.shiftKey ? stops[0] : stops.at(-1)
      if (document.activeElement === edge || !panel.contains(document.activeElement)) {
        event.preventDefault()
        const next = event.shiftKey ? stops.at(-1) : stops[0]
        next?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeDrawer, closeDrawer])
  const toggleZenMode = useCallback(() => {
    const anyOpen = !navigationCollapsed || contextOpen || portraitOpen
    if (anyOpen) {
      zenSnapshot.current = { nav: navigationCollapsed, context: contextOpen, portrait: portraitOpen }
      setNavigationCollapsed(true)
      setContextOpen(false)
      setPortraitOpen(false)
    } else if (zenSnapshot.current) {
      const snap = zenSnapshot.current
      zenSnapshot.current = null
      setNavigationCollapsed(snap.nav)
      setContextOpen(snap.context)
      setPortraitOpen(snap.portrait)
    } else {
      setNavigationCollapsed(false)
    }
  }, [navigationCollapsed, contextOpen, portraitOpen])
  return { contextOpen, setContextOpen, portraitOpen, setPortraitOpen, showingPortrait,
    navigationOpen, setNavigationOpen, navigationCollapsed, activeDrawer, closeDrawer,
    mobileNavTrigger, desktopNavOpen, desktopNavClose, navigationDrawer, contextDrawer, portraitDrawer,
    contextTrigger, portraitTrigger, contextJump, expandNavigation, collapseNavigation, toggleZenMode }
}
