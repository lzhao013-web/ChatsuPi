import type { Entity } from '@chatsupi/core/chat-contracts'
import { OrderActions } from '../components/ui/settings'
import { EntityAvatar } from './Appearance'

export function SceneMembers({ entities, ids, change, requiredId }: {
  entities: Entity[]; ids: string[]; change: (ids: string[]) => void; requiredId?: string
}) {
  const ordered = [...ids, ...entities.map(entity => entity.id).filter(id => !ids.includes(id))]
  return <div>{ordered.map(id => {
    const member = entities.find(entity => entity.id === id), index = ids.indexOf(id)
    const label = member?.name ?? '配置异常的实体'
    return <div key={id} className="scene-member-row"><label>
      <input type="checkbox" checked={index >= 0} disabled={id === requiredId}
        onChange={event => change(event.target.checked ? [...ids, id] : ids.filter(selected => selected !== id))} />
      {member && <EntityAvatar entity={member} />}<span className="truncate">{label}</span></label>
      {index >= 0 && <><span className="hint tabular-nums">{index + 1}</span>
        <OrderActions index={index} count={ids.length} name={label} move={direction => {
          const next = [...ids]; [next[index], next[index + direction]] = [next[index + direction], next[index]]; change(next)
        }} /></>}
    </div>
  })}</div>
}
