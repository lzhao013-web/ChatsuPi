import { Check, ChevronDown } from 'lucide-react'
import type { Entity, SceneSession } from '@chatsupi/core/chat-contracts'
import { useActionPopover } from '../components/ui/use-action-popover'
import { EntityAvatar } from './Appearance'

export function SceneSpeakerPicker({ scene, entities, activeId, disabled, choose }: {
  scene: SceneSession; entities: Entity[]; activeId?: string; disabled: boolean; choose: (id: string) => void
}) {
  const menu = useActionPopover()
  const label = `${activeId ? '正在发言' : '下一位'}：${scene.names[activeId ?? scene.nextSpeakerId]}`
  if (activeId || scene.memberIds.length === 1) return <p className="scene-turn scene-speaking hint truncate" title={label} role="status">{label}</p>
  return <div className="scene-turn">
    <button type="button" {...menu.triggerProps} className="composer-choice" aria-haspopup="menu" title={`${label} · 选择发言者`} disabled={disabled}>
      <span className="truncate">{label}</span><ChevronDown size={13} aria-hidden="true" />
    </button>
    <div {...menu.panelProps} className="scene-speaker-menu" role="menu" aria-label="选择下一位发言者">
      {scene.memberIds.map(id => {
        const member = entities.find(entity => entity.id === id), selected = id === scene.nextSpeakerId
        return <button key={id} type="button" role="menuitemradio" aria-label={scene.names[id]} aria-checked={selected} disabled={!member || disabled}
          onClick={() => menu.activate(() => choose(id))}>
          {member && <EntityAvatar entity={member} />}<span className="truncate">{scene.names[id]}</span>
          {selected && <Check size={14} className="ml-auto shrink-0" aria-hidden="true" />}
        </button>
      })}
    </div>
  </div>
}
