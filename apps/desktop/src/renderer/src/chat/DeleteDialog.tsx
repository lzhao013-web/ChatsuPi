import { useEffect, useId, useRef, useState } from 'react'
import { MessageSquare, Trash2 } from 'lucide-react'
import type { ChatCommand, Entity, InitialSummary, SessionSummary } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'

export type DeleteTarget = { kind: 'entity'; entity: Entity; sessions: SessionSummary[] } | { kind: 'session'; session: SessionSummary }

export function DeleteDialog({ target, initialSessions, remove, close }: {
  target: DeleteTarget; initialSessions: InitialSummary[]; remove: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const descriptionId = useId()
  const cancelButton = useRef<HTMLButtonElement>(null)
  useEffect(() => { cancelButton.current!.focus() }, [])
  const isEntity = target.kind === 'entity'
  const name = isEntity ? target.entity.name : target.session.title
  const label = isEntity ? '删除实体' : '删除会话'
  const cancel = () => { if (!busy) close() }
  const submit = async () => {
    setBusy(true); setError('')
    try {
      await remove(target.kind === 'entity'
        ? { type: 'entity.delete', id: target.entity.id, revision: target.entity.revision, confirmedSessionIds: target.sessions.map((session) => session.id) }
        : { type: 'session.delete', sessionId: target.session.id, version: target.session.version })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '删除失败') }
    finally { setBusy(false) }
  }
  return <Dialog title={`${label}？`} role="alertdialog" className="delete-confirmation" descriptionId={descriptionId} closeLabel="关闭确认弹窗" onClose={cancel}
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      <div className="app-dialog-actions" aria-busy={busy}>
        <Button type="button" variant="secondary" ref={cancelButton} disabled={busy} onClick={cancel}>取消</Button>
        <Button type="button" variant="danger" disabled={busy} onClick={() => void submit()}><Trash2 size={15} aria-hidden="true" />{busy ? '正在删除…' : label}</Button>
      </div>
    </>}>
    <div id={descriptionId} className="delete-description">
      <p>确定删除{isEntity ? '实体' : '会话'} <strong>“{name}”</strong> 吗？</p>
      <section className="delete-impact">
        {target.kind === 'entity' ? <>
          <p>{target.sessions.length ? `将一并删除 ${target.sessions.length} 个关联会话：` : '此实体没有关联会话。'}</p>
          {target.sessions.length > 0 && <>
            <ul className="delete-session-list" aria-label="关联会话">{target.sessions.map((session) => <li key={session.id}><MessageSquare size={14} aria-hidden="true" /><span>{session.title}</span></li>)}</ul>
            <p className="mt-3">会话内的消息、运行记录和请求快照也会删除。</p>
          </>}
        </> : <p>会话内的消息、运行记录和请求快照将一并删除，实体和其他会话不受影响。</p>}
      </section>
      {target.kind === 'session' && initialSessions.some(i => i.sourceId === target.session.id) && <p className="warning-box">已保存的初始会话仍会保留并随文件导出。要停止分享，请在「初始会话」中删除起点。</p>}
      {target.kind === 'entity' && initialSessions.some(i => i.ownerId === target.entity.id) && <p>该实体的初始会话也会删除。</p>}
      <p className="delete-warning">此操作无法撤销。</p>
    </div>
  </Dialog>
}
