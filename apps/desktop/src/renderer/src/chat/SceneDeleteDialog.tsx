import { useState } from 'react'
import { UserRound } from 'lucide-react'
import type { ChatCommand, ChatState, Scene } from '@chatsupi/core/chat-contracts'
import { sceneDeletionImpact } from '@chatsupi/core/configuration-impact'
import { ConfirmDialog } from '../components/ui/confirm-dialog'
import { sceneLabel } from './entity-library'

export interface SceneDeletion {
  state: ChatState
  scene: Scene
  resolve: (command: Extract<ChatCommand, { type: 'scene.delete' }> | null) => void
}

export function SceneDeleteDialog({ state, scene, resolve }: SceneDeletion) {
  const [keep, setKeep] = useState(false)
  const { sessions, exclusiveIds, conflict } = sceneDeletionImpact(scene.id, state.entityLibrary, state.sessions)
  const names = new Map([...state.entities, ...state.unavailableEntities].map(e => [e.id, e.name]))
  const unavailable = state.unavailableEntities.find(e => state.entityLibrary[e.id]?.sceneId === scene.id)
  const blocked = !keep && (conflict || (unavailable && `「${unavailable.name}」配置异常。请先修复，或勾选「保留并转为通用实体」。`))
  const deleting = exclusiveIds.length > 0 && !keep
  const submit = () => {
    const revisions = new Map(state.entities.map(e => [e.id, e.revision]))
    resolve({ type: 'scene.delete', id: scene.id, revision: scene.revision, confirmedSessionIds: sessions.map(s => s.id),
      confirmedExclusiveRevisions: Object.fromEntries(exclusiveIds.map(id => [id, revisions.get(id) ?? null])), keepExclusiveEntities: keep })
  }
  return <ConfirmDialog onCancel={() => resolve(null)} onConfirm={submit} confirmDisabled={!!blocked} options={{
    title: '删除场景？', description: `将删除「${sceneLabel(scene, names)}」及其初始会话、场景状态和共享记忆。通用实体和其他会话不受影响。`,
    impact: sessions.length ? `以下 ${sessions.length} 个会话也将删除：` : '这个场景没有会话。',
    impactListLabel: '将删除的会话', impactItems: sessions.map(s => s.title),
    impactFooter: sessions.length ? '会话中的消息、运行记录和请求快照将一并删除。' : undefined,
    warning: '此操作无法撤销。', destructiveIcon: true,
    confirmLabel: deleting ? '删除场景和专属实体' : sessions.length ? '删除场景和会话' : '删除场景',
  }}>
    {exclusiveIds.length > 0 && <section className="delete-impact">
      <p aria-live="polite">{keep ? `将保留以下 ${exclusiveIds.length} 个场景专属实体：` : `将一并删除以下 ${exclusiveIds.length} 个场景专属实体及其配置、记忆和初始会话：`}</p>
      <ul className="delete-session-list" aria-label="场景专属实体">
        {exclusiveIds.map(id => <li key={id}><UserRound size={14} aria-hidden="true" /><span>{names.get(id)}</span></li>)}
      </ul>
      <label className="check-label mt-3"><input type="checkbox" checked={keep} onChange={e => setKeep(e.target.checked)} />保留并转为通用实体</label>
      {blocked && <p className="warning-box mt-3">{blocked}</p>}
    </section>}
  </ConfirmDialog>
}
