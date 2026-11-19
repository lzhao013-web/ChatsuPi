import { useId } from 'react'
import { Brain, Check, ChevronDown } from 'lucide-react'
import type { SessionThinkingLevel, SessionThinkingState } from '@chatsupi/core/model'
import {
  describeThinkingOverride, thinkingCapabilityShortMeta, thinkingDefaultSummary,
  thinkingLevelCompact, thinkingLevelLabel,
} from './thinking'

export function ComposerThinkingPicker({ thinking, disabled, onChange }: {
  thinking: SessionThinkingState; disabled: boolean; onChange: (level: SessionThinkingLevel | undefined) => void
}) {
  const id = useId()
  const { capability, modelDefault, sessionOverride, effective, issue } = thinking
  const compact = issue ? '冲突' : thinkingLevelCompact(effective, capability.mode)
  const status = issue ? `思考设置冲突：${issue}` : describeThinkingOverride(sessionOverride, modelDefault, capability.mode)
  const triggerText = issue ? '思考冲突' : `思考：${compact}`
  const showAutoOption = modelDefault !== null || sessionOverride === 'auto'
  return <div className="composer-thinking">
    <button type="button" className="composer-thinking-trigger" data-issue={issue ? 'true' : undefined}
      aria-label={`切换思考强度：${issue ? '冲突' : compact}`} title={`思考强度：${status}`}
      aria-disabled={disabled || undefined} popoverTarget={disabled ? undefined : id}>
      <Brain size={13} aria-hidden="true" /><span className="truncate">{triggerText}</span><ChevronDown size={12} aria-hidden="true" />
    </button>
    {!disabled && <div id={id} popover="auto" className="composer-thinking-popover" role="group" aria-label="选择会话思考强度"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        const items = [...event.currentTarget.querySelectorAll('button')]
        if (!items.length) return
        const index = items.findIndex((item) => item === event.target)
        const offset = event.key === 'ArrowDown' ? 1 : -1
        event.preventDefault()
        items[(index + offset + items.length) % items.length].focus()
      }}
      onToggle={(event) => {
        if (event.newState !== 'open') return
        const target = event.currentTarget.querySelector<HTMLButtonElement>('[aria-current="true"]')
          ?? event.currentTarget.querySelector<HTMLButtonElement>('button')
        target?.focus()
      }}>
      <button type="button" aria-current={sessionOverride === null || undefined} onClick={(event) => {
        event.currentTarget.parentElement!.hidePopover()
        if (sessionOverride !== null) onChange(undefined)
      }}>
        <span><strong>跟随模型默认</strong><small>当前默认：{thinkingDefaultSummary(modelDefault, capability.mode)}</small></span>
        {sessionOverride === null && <Check size={14} aria-hidden="true" />}
      </button>
      {showAutoOption && <button type="button" aria-current={sessionOverride === 'auto' || undefined} onClick={(event) => {
        event.currentTarget.parentElement!.hidePopover()
        if (sessionOverride !== 'auto') onChange('auto')
      }}>
        <span><strong>跟随服务端默认</strong><small>不发送思考控制参数</small></span>
        {sessionOverride === 'auto' && <Check size={14} aria-hidden="true" />}
      </button>}
      {capability.supported && capability.levels.length > 0 && <>
        <div className="composer-thinking-divider" role="separator" />
        {capability.levels.map((level) => <button key={level} type="button" aria-current={sessionOverride === level || undefined} onClick={(event) => {
          event.currentTarget.parentElement!.hidePopover()
          if (sessionOverride !== level) onChange(level)
        }}>
          <span><strong>{thinkingLevelLabel(level, capability.mode)}</strong></span>
          {sessionOverride === level && <Check size={14} aria-hidden="true" />}
        </button>)}
      </>}
      <p className="composer-thinking-meta">{issue ?? thinkingCapabilityShortMeta(capability)}</p>
    </div>}
  </div>
}
