import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import type { GlobalConfiguration, SessionSettings } from '@chatsupi/core/configuration'
import type { SessionThinkingLevel, SessionThinkingState, ThinkingCapabilityInfo } from '@chatsupi/core/model'
import { modelPickerDetail, modelPickerItems, modelPickerName } from './model-picker-items'
import {
  describeThinkingOverride, showComposerThinking,
  thinkingDefaultSummary, thinkingLevelCompact, thinkingLevelLabel,
} from './thinking'

type ThumbState = { left: number; width: number; visible: boolean; animated: boolean }

export function ComposerModelPicker({ config, showToolNotice, modelProfileId, sessionThinkingLevels, modelThinking, thinking, busy, locked, onChange, onChangeThinking, openSettings }: {
  openSettings: () => void
  config: GlobalConfiguration
  showToolNotice: boolean
  modelProfileId: string
  sessionThinkingLevels: SessionSettings['thinkingLevels']
  modelThinking: Record<string, ThinkingCapabilityInfo>
  thinking: SessionThinkingState | null
  busy: boolean
  locked: boolean
  onChange: (id: string) => Promise<void>
  onChangeThinking: (level: SessionThinkingLevel | undefined, modelProfileId: string) => Promise<void>
}) {
  const id = useId()
  const moreId = `${id}-more`
  const disabled = busy || locked
  const popoverRef = useRef<HTMLDivElement>(null)
  const morePopover = useRef<HTMLDivElement>(null)
  const moreTrigger = useRef<HTMLButtonElement>(null)
  const segmentRef = useRef<HTMLDivElement>(null)
  const focusPicked = useRef(false)
  const openRef = useRef(false)
  const thumbReadyRef = useRef(false)
  const modelTokenRef = useRef(0)
  const thinkingTokensRef = useRef<Record<string, number>>({})
  const [moreOpen, setMoreOpen] = useState(false)
  const [pendingModelId, setPendingModelId] = useState<string | null>(null)
  const [pendingOverrides, setPendingOverrides] = useState<Record<string, SessionThinkingLevel | null>>({})
  const [thumb, setThumb] = useState<ThumbState>({ left: 0, width: 0, visible: false, animated: false })

  const displayModelId = pendingModelId ?? modelProfileId
  const current = config.models.find((model) => model.id === displayModelId)
    ?? config.models.find((model) => model.id === modelProfileId)
  const currentName = current ? modelPickerName(current) : '选择模型'
  const currentLabel = !current || currentName === current.modelId ? currentName : `${currentName}（${current.modelId}）`
  const items = modelPickerItems(config)
  const direct = items.filter(({ folded, model }) => !folded || model.id === displayModelId)
  const more = items.filter(({ folded, model }) => folded && model.id !== displayModelId)
  const isOptimisticModel = displayModelId !== modelProfileId
  const hasPendingOverride = Object.prototype.hasOwnProperty.call(pendingOverrides, displayModelId)
  const savedOverride = isOptimisticModel
    ? (sessionThinkingLevels?.[displayModelId] ?? null)
    : (thinking?.sessionOverride ?? null)
  const activeOverride = hasPendingOverride ? pendingOverrides[displayModelId] : savedOverride
  const capability = isOptimisticModel ? (modelThinking[displayModelId] ?? null) : (thinking?.capability ?? null)
  const modelDefault = isOptimisticModel ? (current?.thinkingLevel ?? null) : (thinking?.modelDefault ?? null)
  const effectiveLevel = activeOverride === 'auto' ? null : activeOverride ?? modelDefault
  const optimisticConflict = isOptimisticModel && capability !== null && effectiveLevel !== null
    && (!capability.supported || !capability.levels.includes(effectiveLevel))
  const issue = isOptimisticModel ? (optimisticConflict ? '' : null) : (thinking?.issue ?? null)
  const displayThinking: SessionThinkingState | null = capability ? {
    capability,
    modelDefault,
    sessionOverride: activeOverride,
    effective: effectiveLevel,
    issue,
  } : null

  const hasThinking = showComposerThinking(displayThinking) && displayThinking !== null
  const hasIssue = issue !== null
  const thinkingSuffix = !hasThinking ? null : hasIssue ? '冲突'
    : effectiveLevel === null ? null : thinkingLevelCompact(effectiveLevel, displayThinking.capability.mode)
  const thinkingStatus = !hasThinking ? null : hasIssue ? (issue ? `思考设置冲突：${issue}` : '思考设置冲突')
    : thinkingSuffix || activeOverride !== null
      ? `思考强度：${describeThinkingOverride(activeOverride, modelDefault, displayThinking.capability.mode)}`
      : null
  const showAutoOption = hasThinking && (modelDefault !== null || activeOverride === 'auto')
  const levels = hasThinking && displayThinking.capability.supported ? displayThinking.capability.levels : []
  const prevModelRef = useRef(displayModelId)

  const syncThumb = useCallback((animate: boolean) => {
    const segment = segmentRef.current
    if (!segment || !openRef.current) return
    const active = segment.querySelector<HTMLButtonElement>('[aria-current="true"]')
    if (!active) {
      thumbReadyRef.current = false
      setThumb((prev) => (prev.visible ? { ...prev, visible: false, animated: false } : prev))
      return
    }
    const left = active.offsetLeft
    const width = active.offsetWidth
    if (width === 0) return
    const shouldAnimate = animate && thumbReadyRef.current
    thumbReadyRef.current = true
    setThumb((prev) => (prev.left === left && prev.width === width && prev.visible && prev.animated === shouldAnimate
      ? prev : { left, width, visible: true, animated: shouldAnimate }))
  }, [])

  useLayoutEffect(() => {
    const modelChanged = prevModelRef.current !== displayModelId
    prevModelRef.current = displayModelId
    if (!openRef.current) return
    if (modelChanged) {
      if (focusPicked.current) popoverRef.current?.querySelector<HTMLButtonElement>('.composer-model-list > [aria-current="true"]')?.focus()
      focusPicked.current = false
      thumbReadyRef.current = false
      syncThumb(false)
      return
    }
    syncThumb(true)
  }, [activeOverride, displayModelId, hasThinking, levels.length, showAutoOption, syncThumb])

  useEffect(() => {
    const segment = segmentRef.current
    if (!segment || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (openRef.current) syncThumb(false)
    })
    observer.observe(segment)
    return () => observer.disconnect()
  }, [hasThinking, levels.length, showAutoOption, syncThumb])

  useEffect(() => {
    if (locked && popoverRef.current?.matches(':popover-open')) popoverRef.current.hidePopover()
  }, [locked])

  const moveFocus = (container: HTMLElement, target: EventTarget, offset: number) => {
    const items = [...container.querySelectorAll<HTMLButtonElement>('button')]
    if (!items.length) return
    const index = items.findIndex((item) => item === target)
    if (index < 0) return
    items[(index + offset + items.length) % items.length].focus()
  }

  const pickModel = (nextModelId: string, fromMore: boolean) => {
    if (locked || nextModelId === displayModelId) return
    if (fromMore) {
      morePopover.current?.hidePopover()
      setMoreOpen(false)
    }
    focusPicked.current = true
    const token = ++modelTokenRef.current
    setPendingModelId(nextModelId)
    void onChange(nextModelId).finally(() => {
      if (modelTokenRef.current === token) setPendingModelId(null)
    })
  }

  const pickThinking = (next: SessionThinkingLevel | undefined) => {
    if (locked) return
    const normalized = next ?? null
    if (normalized === activeOverride) return
    const targetModelId = displayModelId
    const token = (thinkingTokensRef.current[targetModelId] ?? 0) + 1
    thinkingTokensRef.current[targetModelId] = token
    setPendingOverrides((prev) => ({ ...prev, [targetModelId]: normalized }))
    void onChangeThinking(next, targetModelId).finally(() => {
      if (thinkingTokensRef.current[targetModelId] !== token) return
      setPendingOverrides((prev) => {
        if (!Object.prototype.hasOwnProperty.call(prev, targetModelId)) return prev
        const rest = { ...prev }
        delete rest[targetModelId]
        return rest
      })
    })
  }

  const modelRow = ({ model, connectionName }: (typeof items)[number], fromMore = false) => <button key={model.id} type="button"
    className="composer-model-option" aria-current={model.id === displayModelId || undefined} onClick={() => pickModel(model.id, fromMore)}>
    <span><strong>{modelPickerName(model)}</strong><small>{modelPickerDetail(model, connectionName)}</small></span>
    {model.id === displayModelId && <Check size={14} aria-hidden="true" />}
  </button>

  return <div className="composer-model">
    <button type="button" className="composer-choice composer-model-trigger" data-issue={hasIssue ? 'true' : undefined}
      aria-label={!current ? currentName : thinkingSuffix ? `切换模型：${currentName}，思考强度：${thinkingSuffix}` : `切换模型：${currentName}`}
      title={!current ? '为当前会话选择模型' : thinkingStatus ? `当前模型：${currentLabel} · ${thinkingStatus}` : `当前模型：${currentLabel}`}
      aria-disabled={disabled || undefined} popoverTarget={disabled ? undefined : id}>
      <span className="truncate">{currentName}</span>
      {thinkingSuffix && <>
        <span className="composer-model-sep" aria-hidden="true">·</span>
        <span className="composer-model-thinking" data-issue={hasIssue ? 'true' : undefined}>{thinkingSuffix}</span>
      </>}
      <ChevronDown size={12} aria-hidden="true" />
    </button>
    {!locked && <div ref={popoverRef} id={id} popover="auto" className="composer-model-popover" role="group" aria-label="选择会话模型"
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.newState === 'open') {
          openRef.current = true
          thumbReadyRef.current = false
          syncThumb(false)
          const target = event.currentTarget.querySelector<HTMLButtonElement>('.composer-model-list [aria-current="true"]')
            ?? event.currentTarget.querySelector<HTMLButtonElement>('button')
          target?.focus()
        } else {
          openRef.current = false
          thumbReadyRef.current = false
          setMoreOpen(false)
          setThumb((prev) => (prev.animated ? { ...prev, animated: false } : prev))
        }
      }}>
      {showToolNotice && <p className="hint px-3 py-2">授权按连接隔离。切换连接不会排除参与上下文的工具历史。</p>}
      <div className="composer-model-list" onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        moveFocus(event.currentTarget, event.target, event.key === 'ArrowDown' ? 1 : -1)
      }}>
        {direct.map((item) => modelRow(item))}
        {more.length > 0 && <button ref={moreTrigger} type="button" className="composer-model-more"
          popoverTarget={moreId} aria-controls={moreId} aria-expanded={moreOpen} onKeyDown={(event) => {
            if (event.key !== 'ArrowRight') return
            event.preventDefault()
            if (!moreOpen) event.currentTarget.click()
          }}>
          <strong>更多模型</strong>
          <span className="composer-model-more-meta"><small>{more.length}</small><ChevronRight size={14} aria-hidden="true" /></span>
        </button>}
      </div>
      {more.length > 0 && <div ref={morePopover} id={moreId} popover="auto" className="composer-model-list composer-model-submenu"
        role="group" aria-label="更多模型" onToggle={(event) => {
          const open = event.newState === 'open'
          setMoreOpen(open)
          if (open) event.currentTarget.querySelector('button')?.focus()
        }} onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'Escape') {
            event.preventDefault()
            event.currentTarget.hidePopover()
            moreTrigger.current?.focus()
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            moveFocus(event.currentTarget, event.target, event.key === 'ArrowDown' ? 1 : -1)
          }
        }}>
        {more.map((item) => modelRow(item, true))}
      </div>}
      {hasThinking && <div className="composer-thinking-section" role="group" aria-label="选择会话思考强度"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
          event.preventDefault()
          moveFocus(event.currentTarget, event.target, event.key === 'ArrowRight' ? 1 : -1)
        }}>
        <div className="composer-thinking-header">
          <span>思考强度</span>
          {showAutoOption && <div className="composer-thinking-defaults">
            <button type="button" aria-current={activeOverride === null || undefined}
              title={`跟随模型默认（当前默认：${thinkingDefaultSummary(modelDefault, displayThinking.capability.mode)}）`}
              onClick={() => pickThinking(undefined)}>
              {modelDefault ? `模型默认（${thinkingLevelCompact(modelDefault, displayThinking.capability.mode)}）` : '模型默认'}
            </button>
            <button type="button" aria-current={activeOverride === 'auto' || undefined}
              title="跟随服务端默认（不发送思考控制参数）"
              onClick={() => pickThinking('auto')}>服务端默认</button>
          </div>}
        </div>
        {levels.length > 0 ? <div ref={segmentRef} className="composer-thinking-segment" data-thumb={thumb.visible ? 'true' : undefined}>
          <span className="composer-thinking-thumb" aria-hidden="true"
            data-visible={thumb.visible ? 'true' : undefined}
            data-animated={thumb.animated ? 'true' : undefined}
            style={{ transform: `translate3d(${thumb.left}px, 0, 0)`, width: `${thumb.width}px` }} />
          {!showAutoOption && <button type="button" aria-current={activeOverride === null || undefined}
            title={`跟随模型默认（当前默认：${thinkingDefaultSummary(modelDefault, displayThinking.capability.mode)}）`}
            onClick={() => pickThinking(undefined)}>默认</button>}
          {levels.map((level) => <button key={level} type="button"
            aria-current={activeOverride === level || undefined}
            onClick={() => pickThinking(level)}>
            {thinkingLevelLabel(level, displayThinking.capability.mode)}
          </button>)}
        </div> : !showAutoOption && <div className="composer-thinking-segment">
          <button type="button" aria-current={activeOverride === null || undefined}
            onClick={() => pickThinking(undefined)}>恢复跟随模型默认</button>
        </div>}
        {issue && <p className="composer-thinking-meta">{issue}</p>}
      </div>}
      <button type="button" className="text-button mx-3 my-2" onClick={() => { popoverRef.current?.hidePopover(); openSettings() }}>会话模型与人设</button>
    </div>}
  </div>
}
