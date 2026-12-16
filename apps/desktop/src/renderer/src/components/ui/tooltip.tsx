import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export type TooltipSide = 'top' | 'bottom'

export interface TooltipOptions {
  label: string
  detail?: string
  shortcut?: string
  side?: TooltipSide
}

interface TooltipData {
  label: string
  detail?: string
  shortcut?: string
  side: TooltipSide
}

interface TooltipRect {
  left: number
  top: number
  width: number
  height: number
}

interface TooltipSize {
  width: number
  height: number
}

interface ViewportSize {
  width: number
  height: number
}

export interface TooltipPosition {
  left: number
  top: number
  side: TooltipSide
}

const GAP = 8
const VIEWPORT_PADDING = 8
const SHOW_DELAY_MS = 280
const WARM_WINDOW_MS = 450

/** 为触发元素生成统一的自定义 Tooltip 数据属性（不引入额外包装 DOM，保留原生 title 兼容性）。 */
export function tooltipProps(options: TooltipOptions | null | undefined): Record<string, string | undefined> {
  if (!options?.label) return {}
  return {
    'data-tooltip': options.label,
    ...(options.detail ? { 'data-tooltip-detail': options.detail } : {}),
    ...(options.shortcut ? { 'data-tooltip-shortcut': options.shortcut } : {}),
    ...(options.side ? { 'data-tooltip-side': options.side } : {}),
  }
}

/** 计算浮层位置：默认按期望方向居中对齐，超出视口边缘时自动翻转并水平夹紧。 */
export function computeTooltipPosition(
  anchor: TooltipRect,
  tip: TooltipSize,
  viewport: ViewportSize,
  preferred: TooltipSide = 'bottom',
): TooltipPosition {
  const bottomTop = anchor.top + anchor.height + GAP
  const topTop = anchor.top - tip.height - GAP
  const fitsBottom = bottomTop + tip.height <= viewport.height - VIEWPORT_PADDING
  const fitsTop = topTop >= VIEWPORT_PADDING

  let side: TooltipSide = preferred
  if (preferred === 'bottom' && !fitsBottom && fitsTop) side = 'top'
  else if (preferred === 'top' && !fitsTop && fitsBottom) side = 'bottom'

  const rawTop = side === 'bottom' ? bottomTop : topTop
  const maxTop = Math.max(VIEWPORT_PADDING, viewport.height - tip.height - VIEWPORT_PADDING)
  const top = Math.min(Math.max(VIEWPORT_PADDING, rawTop), maxTop)

  const centeredLeft = anchor.left + anchor.width / 2 - tip.width / 2
  const maxLeft = Math.max(VIEWPORT_PADDING, viewport.width - tip.width - VIEWPORT_PADDING)
  const left = Math.min(Math.max(VIEWPORT_PADDING, centeredLeft), maxLeft)

  return { left: Math.round(left), top: Math.round(top), side }
}

function readTooltipData(target: HTMLElement): TooltipData | null {
  const label = target.getAttribute('data-tooltip')?.trim()
  if (!label) return null
  const detail = target.getAttribute('data-tooltip-detail')?.trim() || undefined
  const shortcut = target.getAttribute('data-tooltip-shortcut')?.trim() || undefined
  const side = target.getAttribute('data-tooltip-side') === 'top' ? 'top' : 'bottom'
  return { label, detail, shortcut, side }
}

function isUnavailableTarget(target: HTMLElement): boolean {
  if (!target.isConnected) return true
  if (target.matches(':disabled') || target.getAttribute('aria-disabled') === 'true') return true
  if (target.getAttribute('aria-expanded') === 'true') return true
  return false
}

/** 挂载在工作区内的轻量 Tooltip 浮层，支持同组瞬切、键盘焦点即显与原生 title 防重影。 */
export function TooltipLayer() {
  const [active, setActive] = useState<{ target: HTMLElement; data: TooltipData } | null>(null)
  const [position, setPosition] = useState<TooltipPosition | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const activeTargetRef = useRef<HTMLElement | null>(null)
  const pendingTargetRef = useRef<HTMLElement | null>(null)
  const timerRef = useRef<number | null>(null)
  const warmUntilRef = useRef(0)
  const stashedTitlesRef = useRef(new WeakMap<HTMLElement, string>())
  const hoveredTargetRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      pendingTargetRef.current = null
    }

    const restoreTitle = (el: HTMLElement | null) => {
      if (!el) return
      const saved = stashedTitlesRef.current.get(el)
      if (saved !== undefined) {
        stashedTitlesRef.current.delete(el)
        if (!el.hasAttribute('title')) el.setAttribute('title', saved)
      }
    }

    const suppressTitle = (el: HTMLElement) => {
      const current = el.getAttribute('title')
      if (current !== null) {
        stashedTitlesRef.current.set(el, current)
        el.removeAttribute('title')
      }
    }

    const hide = (markWarm: boolean) => {
      clearTimer()
      if (activeTargetRef.current !== null && markWarm) {
        warmUntilRef.current = Date.now() + WARM_WINDOW_MS
      }
      activeTargetRef.current = null
      setActive(null)
      setPosition(null)
    }

    const openTarget = (target: HTMLElement, immediate: boolean) => {
      if (isUnavailableTarget(target)) {
        hide(false)
        return
      }
      const data = readTooltipData(target)
      if (!data) {
        hide(false)
        return
      }
      clearTimer()
      const commit = () => {
        if (isUnavailableTarget(target)) {
          hide(false)
          return
        }
        const latest = readTooltipData(target)
        if (!latest) {
          hide(false)
          return
        }
        activeTargetRef.current = target
        warmUntilRef.current = Date.now() + WARM_WINDOW_MS
        setActive({ target, data: latest })
      }
      if (immediate || activeTargetRef.current !== null || Date.now() < warmUntilRef.current) {
        commit()
      } else {
        pendingTargetRef.current = target
        timerRef.current = window.setTimeout(commit, SHOW_DELAY_MS)
      }
    }

    const findTrigger = (node: EventTarget | null): HTMLElement | null => {
      return node instanceof Element ? node.closest<HTMLElement>('[data-tooltip]') : null
    }

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const trigger = findTrigger(event.target)
      if (!trigger) return
      if (hoveredTargetRef.current && hoveredTargetRef.current !== trigger) {
        restoreTitle(hoveredTargetRef.current)
      }
      hoveredTargetRef.current = trigger
      suppressTitle(trigger)
      if (activeTargetRef.current === trigger || pendingTargetRef.current === trigger) return
      openTarget(trigger, false)
    }

    const onPointerOut = (event: PointerEvent) => {
      const trigger = findTrigger(event.target)
      if (!trigger) return
      const next = findTrigger(event.relatedTarget)
      if (next === trigger) return
      restoreTitle(trigger)
      if (hoveredTargetRef.current === trigger) hoveredTargetRef.current = null
      if (activeTargetRef.current === trigger || pendingTargetRef.current === trigger) {
        hide(true)
      }
    }

    const onFocusIn = (event: FocusEvent) => {
      const trigger = findTrigger(event.target)
      if (!trigger) return
      if (!trigger.matches(':focus-visible')) return
      openTarget(trigger, true)
    }

    const onFocusOut = (event: FocusEvent) => {
      const trigger = findTrigger(event.target)
      if (!trigger) return
      if (activeTargetRef.current === trigger || pendingTargetRef.current === trigger) {
        hide(false)
      }
    }

    const onPointerDown = () => {
      restoreTitle(hoveredTargetRef.current)
      hoveredTargetRef.current = null
      hide(false)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide(false)
    }

    const onScrollOrResize = () => {
      if (activeTargetRef.current || pendingTargetRef.current) hide(false)
    }

    const onWindowBlur = () => {
      restoreTitle(hoveredTargetRef.current)
      hoveredTargetRef.current = null
      hide(false)
    }

    document.addEventListener('pointerover', onPointerOver, true)
    document.addEventListener('pointerout', onPointerOut, true)
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', onFocusOut, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)
    window.addEventListener('blur', onWindowBlur)

    return () => {
      clearTimer()
      restoreTitle(hoveredTargetRef.current)
      hoveredTargetRef.current = null
      document.removeEventListener('pointerover', onPointerOver, true)
      document.removeEventListener('pointerout', onPointerOut, true)
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('focusout', onFocusOut, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [])

  useLayoutEffect(() => {
    if (!active || !tipRef.current) return
    if (isUnavailableTarget(active.target)) {
      activeTargetRef.current = null
      setActive(null)
      setPosition(null)
      return
    }
    const anchor = active.target.getBoundingClientRect()
    const tip = { width: tipRef.current.offsetWidth, height: tipRef.current.offsetHeight }
    setPosition(computeTooltipPosition(anchor, tip, { width: window.innerWidth, height: window.innerHeight }, active.data.side))
  }, [active])

  if (!active) return null
  return <div
    ref={tipRef}
    role="tooltip"
    className="ui-tooltip"
    data-side={position?.side ?? active.data.side}
    data-positioned={position ? 'true' : undefined}
    style={position ? { left: `${position.left}px`, top: `${position.top}px` } : { left: '-9999px', top: '-9999px' }}
  >
    <span className="ui-tooltip-label">{active.data.label}</span>
    {active.data.detail && <span className="ui-tooltip-detail">· {active.data.detail}</span>}
    {active.data.shortcut && <kbd className="ui-tooltip-kbd">{active.data.shortcut}</kbd>}
  </div>
}
