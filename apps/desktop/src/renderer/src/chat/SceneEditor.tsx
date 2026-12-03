import { useState } from 'react'
import type { ChatCommand, ChatState, Entity, Scene, Session } from '@chatsupi/core/chat-contracts'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import { SettingsSection } from '../components/ui/settings'
import { EntityAvatar } from './Appearance'
import { SceneMembers } from './SceneMembers'
import './scenes.css'

export type SceneEdit = { kind: 'new-scene' } | { kind: 'scene-settings'; scene: Scene } | { kind: 'invite'; session: Session }

export function SceneAvatar({ ids, entities }: { ids: string[]; entities: Entity[] }) {
  return <span className="scene-avatar" aria-hidden="true">{ids.slice(0, 2).map(id =>
    <EntityAvatar key={id} entity={entities.find(entity => entity.id === id) ?? { name: '？' }} />)}</span>
}

export function SceneEditor({ editor, state, save, deleteScene, close }: {
  editor: SceneEdit; state: ChatState; save: (command: ChatCommand) => Promise<void>; deleteScene: (scene: Scene) => Promise<boolean>; close: () => void
}) {
  const scene = editor.kind === 'scene-settings' ? editor.scene : null
  const session = editor.kind === 'invite' ? editor.session : null
  const initial = scene?.memberIds ?? (session ? [session.entityId] : [])
  const [ids, setIds] = useState(initial)
  const [name, setName] = useState(scene?.name ?? '')
  const [background, setBackground] = useState(scene?.background ?? '')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const { ask, confirmDialog } = useConfirm()
  const dirty = JSON.stringify(initial) !== JSON.stringify(ids) || name !== (scene?.name ?? '') || background !== (scene?.background ?? '')
  const cancel = async () => {
    if (busy) return
    if (!dirty || await ask({ title: '放弃未保存的修改？', description: '关闭后不会保留本次修改。', cancelLabel: '继续编辑', confirmLabel: '放弃修改' })) close()
  }
  const submit = async () => {
    setError(''); setBusy(true)
    try {
      if (session) await save({ type: 'session.members', sessionId: session.id, version: session.version, memberIds: ids })
      else if (scene) await save({ type: 'scene.save', id: scene.id, revision: scene.revision, name, background, memberIds: ids })
      else await save({ type: 'scene.create', memberIds: ids, name, background })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '未能保存场景') }
    finally { setBusy(false) }
  }
  const remove = async (scene: Scene) => {
    setBusy(true); setError('')
    try { if (await deleteScene(scene)) close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '场景未删除') }
    finally { setBusy(false) }
  }
  const title = scene ? '场景设置' : session ? '邀请成员' : '新建多人会话'
  return <><Dialog title={title} className="scene-editor" onClose={() => void cancel()} footer={<>
    {error && <p className="error-box" role="alert">{error}</p>}
    <div className="app-dialog-actions">
      {scene && <button type="button" className="text-button danger-button mr-auto" disabled={busy} onClick={() => void remove(scene)}>删除场景</button>}
      <Button variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
      <Button disabled={busy || ids.length < (scene ? 1 : 2)} onClick={() => void submit()}>{session ? '邀请加入' : scene ? '保存场景' : '开始聊天'}</Button></div>
  </>}>
    <fieldset disabled={busy}><SettingsSection title={scene ? '默认成员与发言顺序' : '成员与发言顺序'}>
      {scene && <p className="hint">默认成员和顺序用于新会话，不改变已开始的聊天。</p>}
      <SceneMembers entities={state.entities} ids={ids} change={setIds} requiredId={session?.entityId} />
      {session && ids.length > 1 && <p className="hint">新成员能看到本会话中参与上下文的公共发言。</p>}
    </SettingsSection>
    {!session && <details className="settings-disclosure mt-3" open={scene ? true : undefined}>
      <summary>场景名称与公共背景</summary><div className="grid gap-3 py-3">
        <label>场景名称<input value={name} maxLength={120} placeholder="留空则显示成员名称" onChange={event => setName(event.target.value)} /></label>
        <label>公共背景<textarea rows={3} value={background} placeholder="所有成员都知道什么？" onChange={event => setBackground(event.target.value)} /></label>
      </div></details>}</fieldset>
  </Dialog>{confirmDialog}</>
}
