import { useState, type ReactNode } from 'react'
import { BookOpen, Copy, MessageSquarePlus, MessagesSquare, Pencil, Replace, Trash2 } from 'lucide-react'
import { sessionTitleMaxLength, type ChatCommand, type ChatState, type InitialSummary } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { OrderActions, ResourceItem, SettingsSection } from '../components/ui/settings'
import { ActionMenu } from './EntityActions'
import { useConfirm } from '../components/ui/confirm-dialog'

type Props = { state: ChatState; ownerId: string; save: (command: ChatCommand) => Promise<void>; close: () => void }
type Action = Extract<ChatCommand, { type: 'initial.manage' }>['action']

function InitialList({ state, ownerId, source, ...mode }: Pick<Props, 'state' | 'ownerId'> & { source?: string } & (
  { choose: (item: InitialSummary) => void } | { actions: (item: InitialSummary, index: number, count: number) => ReactNode }
)) {
  const items = state.initialSessions.filter(item => item.ownerId === ownerId)
  const titles = new Map(state.sessions.map(s => [s.id, s.title]))
  return <div className="settings-rows">{items.map((item, index) => {
    const title = item.sourceId && titles.get(item.sourceId)
    const summary = <>
      <strong>{item.title}{item.sourceId === source && <span className="ui-pill is-accent ml-2">所选来源</span>}</strong>
      <small>{item.messageCount} 条消息 · {title ? `关联会话：${title}` : '独立起点'}</small>
    </>
    return <div className="setting-row" key={item.id}>
      {'choose' in mode ? <ResourceItem onClick={() => mode.choose(item)}>{summary}</ResourceItem> : <>
        <div className="resource-item">{summary}</div>
        <div className="flex shrink-0 items-center">{mode.actions(item, index, items.length)}</div>
      </>}
    </div>
  })}</div>
}

export function InitialDialog(props: Props) {
  const name = props.state.scenes.find(s => s.id === props.ownerId)?.name ?? props.state.entities.find(e => e.id === props.ownerId)?.name
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const { state, ownerId, save, close } = props
  const start = async (item?: InitialSummary) => {
    setBusy(true); setError('')
    try {
      await save(item ? { type: 'initial.manage', ownerId, id: item.id, revision: item.revision, action: { kind: 'start' } }
        : state.scenes.some(s => s.id === ownerId) ? { type: 'scene.session', sceneId: ownerId } : { type: 'session.create', entityId: ownerId })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '新建会话失败') }
    finally { setBusy(false) }
  }
  return <Dialog title={`${name || '场景'} · 新建会话`} onClose={() => { if (!busy) close() }}>
    <fieldset disabled={busy} className="grid min-w-0 gap-3">
      <Button type="button" variant="secondary" onClick={() => void start()}>按默认设置新建会话</Button>
      <SettingsSection title="从初始会话开始">
        <InitialList state={state} ownerId={ownerId} choose={item => void start(item)} />
        <p className="hint">新会话独立保存，不会更改起点。</p>
      </SettingsSection>
      {error && <p className="error-box" role="alert">{error}</p>}
    </fieldset>
  </Dialog>
}

export function InitialSessions({ state, ownerId, save, close, sourceId, dirty, blocked }: Props & { sourceId?: string; dirty?: boolean; blocked: boolean }) {
  const items = state.initialSessions.filter(s => s.ownerId === ownerId)
  const sessions = state.sessions.filter(s => s.sceneId === ownerId)
  const [source, setSource] = useState(sourceId ?? '')
  const [edit, setEdit] = useState<{ item: InitialSummary; kind: 'rename' | 'copy'; title: string } | { kind: 'new'; title: string }>()
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const { ask, discard, confirmDialog } = useConfirm()
  const session = sessions.find(s => s.id === source)
  const linked = items.find(i => i.sourceId === source)
  const scene = state.scenes.some(s => s.id === ownerId)
  const exclusive = !!state.entityLibrary[ownerId]?.sceneId
  const run = async (command: ChatCommand, leave = false) => {
    setBusy(true); setError('')
    try { await save(command); setEdit(undefined); if (leave) close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败') }
    finally { setBusy(false) }
  }
  const manage = async (item: InitialSummary, action: Action) => {
    const convert = action.kind === 'convert'
    if ((convert || action.kind === 'delete') && !await ask({
      title: convert ? `将「${item.title}」转为普通会话？` : `删除初始会话「${item.title}」？`,
      description: convert ? item.sourceId ? '保留关联会话及其后续消息，移除已保存的起点。' : '从这个起点创建普通会话，然后移除起点。'
        : '只删除已保存的起点，不删除已经创建的会话。',
      impact: '以后导出时不再包含这个起点。', confirmLabel: convert ? '转为普通会话' : '删除起点',
    })) return
    await run({ type: 'initial.manage', ownerId, id: item.id, revision: item.revision, action }, convert || action.kind === 'start')
  }
  const submitTitle = () => {
    if (!edit?.title.trim() || busy) return
    if (edit.kind !== 'new') return manage(edit.item, { kind: edit.kind, title: edit.title })
    const input = { title: edit.title, asInitial: true as const }
    return run(scene ? { type: 'scene.session', sceneId: ownerId, ...input } : { type: 'session.create', entityId: ownerId, ...input }, true)
  }
  const sourceBusy = state.active.some(a => a.sessionId === source)
  const capture = async (replace?: InitialSummary) => {
    if (!session || !await ask({ title: replace ? `用「${session.title}」更新「${replace.title}」？` : `将「${session.title}」转为初始会话？`,
      description: `将保存当前消息正文、附图、上下文设置${scene ? '、本场情况和在场成员的配置' : ''}。后续聊天不会自动更新起点。`,
      warning: '导出时会分享这些内容，包括已排除的消息。请先检查私人信息。工具授权、执行记录和工作目录不会导出。',
      impact: replace ? '覆盖原起点，保留所有已有会话。' : undefined, tone: 'primary', confirmLabel: replace ? '更新初始会话' : '转为初始会话',
    })) return
    await run({ type: 'session.initial', sessionId: session.id, version: session.version, ...(replace && { replace: { id: replace.id, revision: replace.revision } }) })
  }
  return <>
    <fieldset disabled={busy || dirty} className="grid min-w-0 gap-4">
      <p className="hint">起点随{scene ? '场景' : '实体'}导出，继续聊天不会改变起点。这里的操作立即生效。</p>
      {blocked && <p className="hint">其他设置有未保存的修改，保存后才可从起点打开新会话。</p>}
      {dirty && <p className="warning-box">请先保存其他设置，再管理初始会话。</p>}
      <SettingsSection title="从已有会话保存起点">
        <div className="flex flex-wrap items-center gap-2">
          <select className="min-w-0 flex-1" aria-label="选择来源会话" value={source} onChange={e => setSource(e.target.value)}>
            <option value="">选择会话…</option>
            {sessions.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
          <Button variant="secondary" disabled={!session || sourceBusy} onClick={() => void capture(linked)}>{linked ? '更新初始会话' : '转为初始会话'}</Button>
        </div>
        {session && !linked && !!items.length && <p className="hint">也可以在下方起点的「⋯」中选择「用所选会话替换」。</p>}
      </SettingsSection>
      <SettingsSection title="已保存的起点" action={!exclusive && <Button disabled={blocked} variant="secondary" onClick={() => setEdit({ kind: 'new', title: '' })}><MessageSquarePlus size={14} />新建初始会话</Button>}>
        {!items.length ? <p className="hint">还没有保存起点。</p> : <InitialList state={state} ownerId={ownerId} source={source} actions={(item, index, count) => <>
          {count > 1 && <div className="order-actions-fallback"><OrderActions index={index} count={count} name={item.title} move={d => void manage(item, { kind: 'move', direction: d < 0 ? 'up' : 'down' })} /></div>}
          <ActionMenu label="起点" name={item.title} busy={busy || !!dirty}>{activate => <>
            <button type="button" role="menuitem" disabled={exclusive || blocked} onClick={() => activate(() => void manage(item, { kind: 'start' }))}><MessagesSquare size={14} />从这里新建会话</button>
            {session && !linked && <button type="button" role="menuitem" disabled={sourceBusy} onClick={() => activate(() => void capture(item))}><Replace size={14} />用所选会话替换</button>}
            <button type="button" role="menuitem" onClick={() => activate(() => setEdit({ item, kind: 'rename', title: item.title }))}><Pencil size={14} />改名</button>
            <button type="button" role="menuitem" onClick={() => activate(() => setEdit({ item, kind: 'copy', title: item.title.slice(0, sessionTitleMaxLength - 3) + ' 副本' }))}><Copy size={14} />复制</button>
            <button type="button" role="menuitem" disabled={blocked || (exclusive && !item.sourceId)} onClick={() => activate(() => void manage(item, { kind: 'convert' }))}><BookOpen size={14} />转为普通会话</button>
            <div className="entity-actions-divider" role="separator" />
            <button type="button" role="menuitem" className="danger-button" onClick={() => activate(() => void manage(item, { kind: 'delete' }))}><Trash2 size={14} />删除起点</button>
          </>}</ActionMenu>
        </>} />}
      </SettingsSection>
      {exclusive && <p className="hint">场景专属实体转为通用实体后才可以新建单聊。</p>}
      {error && !edit && <p className="error-box" role="alert">{error}</p>}
    </fieldset>
    {edit && <Dialog title={edit.kind === 'new' ? '新建初始会话' : edit.kind === 'copy' ? '复制初始会话' : '重命名初始会话'} onClose={async () => { if (!busy && (edit.title === (edit.kind === 'new' ? '' : edit.item.title) || await discard('关闭后不会保留输入的标题。'))) setEdit(undefined) }}
      footer={<div className="app-dialog-actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={async () => { if (!busy && (edit.title === (edit.kind === 'new' ? '' : edit.item.title) || await discard('关闭后不会保留输入的标题。'))) setEdit(undefined) }}>取消</Button>
        <Button type="button" disabled={busy || !edit.title.trim()} onClick={() => void submitTitle()}>{edit.kind === 'new' ? '创建并打开' : '保存'}</Button>
      </div>}>
      {edit.kind === 'new' && <p className="hint mb-3">默认开场和配置会随文件分享。编辑后，请在顶栏「⋯ → 管理初始会话」中更新起点。</p>}
      <label>初始会话名称<input value={edit.title} maxLength={sessionTitleMaxLength} onChange={event => setEdit({ ...edit, title: event.target.value })}/></label>
      {error && <p role="alert" className="error-box">{error}</p>}
    </Dialog>}
    {confirmDialog}
  </>
}
