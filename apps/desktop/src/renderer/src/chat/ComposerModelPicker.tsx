import { useId } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'

export function ComposerModelPicker({ config, modelProfileId, disabled, onChange }: {
  config: GlobalConfiguration; modelProfileId: string; disabled: boolean; onChange: (id: string) => void
}) {
  const id = useId()
  const current = config.models.find((model) => model.id === modelProfileId)!
  return <div className="composer-model">
    <button type="button" className="composer-model-trigger" aria-label={`切换模型：${current.modelId}`} title={`当前模型：${current.modelId}`}
      aria-disabled={disabled || undefined} popoverTarget={disabled ? undefined : id}>
      <span className="truncate">{current.modelId}</span><ChevronDown size={12} aria-hidden="true" />
    </button>
    {!disabled && <div id={id} popover="auto" className="composer-model-popover" role="group" aria-label="选择会话模型"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        const items = [...event.currentTarget.querySelectorAll('button')]
        const index = items.findIndex((item) => item === event.target)
        const offset = event.key === 'ArrowDown' ? 1 : -1
        event.preventDefault()
        items[(index + offset + items.length) % items.length].focus()
      }}
      onToggle={(event) => {
        if (event.newState === 'open') event.currentTarget.querySelector<HTMLButtonElement>('[aria-current="true"]')!.focus()
      }}>
      {config.models.map((model) => <button key={model.id} type="button" aria-current={model.id === modelProfileId || undefined} onClick={(event) => {
        event.currentTarget.parentElement!.hidePopover()
        if (model.id !== modelProfileId) onChange(model.id)
      }}>
        <span><strong>{model.modelId}</strong><small>{config.connections.find((connection) => connection.id === model.connectionId)!.name}{model.name !== model.modelId && ` · ${model.name}`}</small></span>
        {model.id === modelProfileId && <Check size={14} aria-hidden="true" />}
      </button>)}
    </div>}
  </div>
}
