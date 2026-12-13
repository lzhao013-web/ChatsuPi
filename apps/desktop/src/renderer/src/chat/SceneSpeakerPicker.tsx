import { Check, ChevronDown } from 'lucide-react'
import { sceneMember, type Entity, type SceneSession, type SceneTurnActivity } from '@chatsupi/core/chat-contracts'
import { useActionPopover } from '../components/ui/use-action-popover'
import { EntityAvatar } from './Appearance'

export function SceneSpeakerPicker({ scene, entities, activeId, activity, modelChooses, disabled, choose }: {
  scene: SceneSession; entities: Entity[]; activeId?: string; activity: SceneTurnActivity | null; modelChooses: boolean; disabled: boolean; choose: (id: string | null) => void
}) {
  const menu = useActionPopover()
  const modelNext = modelChooses && !scene.speakerPinned
  const progress = activity?.kind === 'auto' ? `自动接话 ${activity.completed}/${activity.limit} · ` : ''
  const label = activeId ? `正在发言：${scene.names[activeId]}` : `下一位：${modelNext ? '由模型选择' : scene.names[scene.nextSpeakerId]}`
  if (activity || activeId || scene.memberIds.length === 1) {
    const status = progress + (activity?.phase === 'stopping' ? '正在停止…' : activity?.phase === 'selecting' ? '正在选人…' : activity && !activeId ? '正在准备发言…' : label)
    return <p className="scene-turn scene-speaking hint truncate" title={status} role="status">{status}</p>
  }
  return <div className="scene-turn">
    <button type="button" {...menu.triggerProps} className="composer-choice" aria-haspopup="menu" title={`${label} · 选择发言者`} disabled={disabled}>
      <span className="truncate">{label}</span><ChevronDown size={13} aria-hidden="true" />
    </button>
    <div {...menu.panelProps} className="scene-speaker-menu" role="menu" aria-label="选择下一位发言者">
      {modelChooses && <button type="button" role="menuitemradio" aria-checked={modelNext} disabled={disabled} onClick={() => menu.activate(() => choose(null))}>
        由模型选择{modelNext && <Check size={14} className="ml-auto shrink-0" aria-hidden="true" />}
      </button>}
      {scene.memberIds.map(id => {
        const member = entities.find(entity => entity.id === id), selected = !modelNext && id === scene.nextSpeakerId
        return <button key={id} type="button" role="menuitemradio" aria-label={scene.names[id]} aria-checked={selected} disabled={!member || disabled}
          onClick={() => menu.activate(() => choose(id))}>
          {member && <EntityAvatar entity={sceneMember(member, scene.options)} />}<span className="truncate">{scene.names[id]}</span>
          {selected && <Check size={14} className="ml-auto shrink-0" aria-hidden="true" />}
        </button>
      })}
    </div>
  </div>
}
