import { useMemo, useState } from 'react'
import { Download, FolderInput, LayoutGrid, List, MessageCircle, Pin, Search, Settings2, Sparkles, Tags, Trash2 } from 'lucide-react'
import type { ChatCommand, ChatState, Entity, LibraryAction, SessionSummary } from '@chatsupi/core/chat-contracts'
import { Button, IconButton } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'
import { EntityAvatar } from './Appearance'
import { DeleteDialog, type DeleteTarget } from './DeleteDialog'
import { InitialDialog } from './InitialSessions'
import { SettingsWorkspace } from './SettingsWorkspace'
import { sceneLabel, sidebarEntities } from './entity-library'
import type { OpenGuide } from './WorkspaceDialogs'
import './entity-library.css'

function libraryItems(state: ChatState) {
  const names = new Map(state.entities.map(item => [item.id, item.name]))
  const scenes = state.scenes.map(s => ({ id: s.id, label: sceneLabel(s, names), members: new Set(s.memberIds), profiles: s.options?.members }))
  const byId = new Map(scenes.map(s => [s.id, s]))
  const direct = new Map<string, SessionSummary[]>()
  for (const session of state.sessions) {
    if (session.kind === 'group') {
      for (const id of session.memberIds) byId.get(session.sceneId)?.members.add(id)
    } else {
      const sessions = direct.get(session.entityId) ?? []
      sessions.push(session)
      direct.set(session.entityId, sessions)
    }
  }
  const sidebar = sidebarEntities(state)
  const items = state.entities.map(entity => {
    const { id } = entity
    const { folder = '', tags = [], sceneId } = state.entityLibrary[id] ?? {}
    const related = scenes.filter(s => s.id === sceneId || s.members.has(id))
    const search = [entity.name, folder, ...tags, ...related.flatMap(s => [s.label, s.profiles?.[id]?.name, s.profiles?.[id]?.group])].join(' ').toLowerCase()
    const sessions = direct.get(id) ?? []
    const latest = sessions.reverse().sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))[0]
    return { entity, folder, tags, sceneId, related, sessions, latest, search, visible: sidebar.has(id) }
  })
  return { items, scenes, folders: [...new Set(items.map(i => i.folder).filter(Boolean))].sort(), tags: [...new Set(items.flatMap(i => i.tags))].sort() }
}

type Task = 'folder' | 'addTags' | 'removeTags'
const tasks = { folder: '移动到文件夹', addTags: '添加标签', removeTags: '移除标签' }

export function EntityLibrary({ state, initialScene, close, save, remove, openSession, openScene, guide }: {
  state: ChatState; initialScene?: string; close: () => void; save: (c: ChatCommand) => Promise<void>; remove: (c: ChatCommand) => Promise<void>
  openSession: (id: string) => void; openScene: (id: string) => void; guide: OpenGuide
}) {
  const { items, scenes, folders, tags } = useMemo(() => libraryItems(state), [state])
  const [scope, setScope] = useState(initialScene ? 'all' : 'general')
  const [scene, setScene] = useState(initialScene ?? '')
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState(''), [tag, setTag] = useState('')
  const [list, setList] = useState(false)
  const [chosen, setChosen] = useState<string[]>([])
  const [task, setTask] = useState<Task>(), [value, setValue] = useState('')
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState('')
  const [startId, setStartId] = useState<string>()
  const [editing, edit] = useState<Entity>(), [deleting, setDeleting] = useState<DeleteTarget>()
  const { ask, confirmDialog } = useConfirm()
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const results = items.filter(item => {
    if (scope === 'general' && item.sceneId || scope === 'exclusive' && !item.sceneId || scope === 'hidden' && (item.sceneId || item.visible)) return false
    if (scene && !item.related.some(s => s.id === scene)) return false
    if (folder && folder !== `folder:${item.folder}` || tag && !item.tags.includes(tag)) return false
    return words.every(w => item.search.includes(w))
  })
  const checkedIds = new Set(chosen)
  const selection = results.filter(i => checkedIds.has(i.entity.id))
  const ids = selection.map(i => i.entity.id)
  const general = selection.every(i => !i.sceneId)
  const owner = selection[0]?.sceneId ?? null
  const sameOwner = selection.every(i => (i.sceneId ?? null) === owner)
  const all = !!ids.length && ids.length === results.length
  const pinned = ids.some(id => state.pinnedEntityIds.includes(id))
  const clear = () => { setChosen([]); setTask(undefined); setValue(''); setError(''); setNotice('') }
  const run = async (execute: () => Promise<string | void>) => {
    setBusy(true); setError(''); setNotice('')
    try {
      const message = await execute()
      if (message) { clear(); setNotice(message) }
    } catch (cause) { setError(cause instanceof Error ? cause.message : '整理失败') }
    finally { setBusy(false) }
  }
  const organize = (action: LibraryAction) => run(async () => {
    await save({ type: 'entity.organize', ids, action })
    if (action.kind === 'folder') setFolder('')
    if (action.kind === 'removeTags') setTag('')
    const message = `已更新 ${ids.length} 个实体。`
    if (action.kind === 'sidebar' || action.kind === 'makeGeneral' || action.kind === 'makeExclusive') return message
    setTask(undefined); setValue(''); setNotice(message)
  })
  const promote = async (sceneId: string) => {
    if (await ask({ title: '转为通用实体？', description: `所选 ${ids.length} 个实体将可以单聊、加入其他场景。原场景的名册和会话不变。`, confirmLabel: '转为通用实体', tone: 'primary' })) await organize({ kind: 'makeGeneral', sceneId })
  }
  const assign = async (sceneId: string) => {
    const target = state.scenes.find(s => s.id === sceneId)!
    const label = scenes.find(s => s.id === sceneId)!.label
    if (await ask({ title: `设为「${label}」专属实体？`, description: `所选 ${ids.length} 个实体将加入该场景的默认名册，只能在这里新建会话。已有会话和配置保留。${pinned ? '同时取消置顶。' : ''}不会自动移出其他场景的名册。`, confirmLabel: '确认归属', tone: 'primary' })) {
      await organize({ kind: 'makeExclusive', previousSceneId: owner, sceneId, revision: target.revision })
    }
  }
  const download = () => run(async () => {
    if (await window.chatsupiChat.exportNative({ format: 'chatsupi.entities', entityIds: ids })) return `已在所选位置新建文件夹，导出 ${ids.length} 个实体文件。`
  })
  const inputTags = value.split(/[,，、]/u).map(t => t.trim()).filter(Boolean)
  const begin = (next: Task) => { setTask(next); setValue(''); setError(''); setNotice('') }
  const exclusive = items.filter(i => i.sceneId).length
  return <>
    <Dialog title="实体库" className="entity-library" closeLabel="关闭实体库" onClose={() => { if (!busy) close() }}
      headerContent={<div className="ui-segments library-view" role="group" aria-label="展示方式">
        <button type="button" className="icon-button" aria-label="头像卡片" aria-pressed={!list} onClick={() => setList(false)}><LayoutGrid size={16} aria-hidden="true" /></button>
        <button type="button" className="icon-button" aria-label="紧凑列表" aria-pressed={list} onClick={() => setList(true)}><List size={16} aria-hidden="true" /></button>
      </div>}
      footer={<>{error && <p role="alert" className="error-box">{error}</p>}
        {notice && <p className="hint" role="status">{notice}</p>}
        {!ids.length ? !notice && <p className="hint">勾选实体可批量移动、整理标签、调整侧栏或导出。收纳信息不会随实体导出。</p> :
          <fieldset disabled={busy} className="library-batch"><strong>已选 {ids.length} 个</strong>
            {task ? <form onSubmit={e => { e.preventDefault(); void organize(task === 'folder' ? { kind: 'folder', name: value } : { kind: task, tags: inputTags }) }}>
              <input autoFocus aria-label={tasks[task]} list="library-suggestions" maxLength={task === 'folder' ? 80 : undefined} value={value} onChange={e => setValue(e.target.value)}
                placeholder={task === 'folder' ? '输入或选择文件夹，留空移回未分类' : '用逗号分隔，每个标签最多 40 字'} />
              <datalist id="library-suggestions">{(task === 'folder' ? folders : tags).map(name => <option key={name} value={name} />)}</datalist>
              <Button type="button" variant="secondary" onClick={() => setTask(undefined)}>取消</Button>
              <Button type="submit" disabled={task !== 'folder' && (!inputTags.length || inputTags.some(t => t.length > 40))}>{task === 'folder' && !value.trim() ? '移回未分类' : tasks[task]}</Button>
            </form> : <>
              <Button variant="secondary" onClick={() => begin('folder')}><FolderInput size={15} />移动</Button>
              <Button variant="secondary" onClick={() => begin('addTags')}><Tags size={15} />添加标签</Button>
              {selection.some(i => i.tags.length) && <Button variant="quiet" onClick={() => begin('removeTags')}>移除标签</Button>}
              {general && <select aria-label="调整侧栏" value="" onChange={e => { const v = e.target.value; if (v === 'show' || v === 'hide' || v === 'auto') void organize({ kind: 'sidebar', value: v }) }}>
                <option value="" disabled>调整侧栏</option><option value="show">显示在侧栏</option><option value="hide">从侧栏收起{pinned && '并取消置顶'}</option><option value="auto">恢复自动显示</option>
              </select>}
              {sameOwner && !ids.includes(state.guideEntityId ?? '') && scenes.some(s => s.id !== owner) && <select aria-label="设置所属场景" value="" onChange={e => void assign(e.target.value)}>
                <option disabled value="">{owner ? '更换所属场景' : '转为场景专属'}</option>
                {scenes.filter(s => s.id !== owner).map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>}
              {owner && sameOwner && <Button variant="secondary" onClick={() => void promote(owner)}>转为通用实体</Button>}
              <Button variant="secondary" onClick={() => void download()}><Download size={15} />导出</Button>
              <button type="button" className="text-button" onClick={clear}>清空选择</button>
            </>}
          </fieldset>}
      </>}>
      <fieldset disabled={busy} className="library-body">
        <div className="library-controls">
          <div className="ui-segments library-scopes" role="group" aria-label="实体范围">{[['general', `通用实体 ${items.length - exclusive}`], ['exclusive', `场景专属 ${exclusive}`], ['hidden', '侧栏已收起'], ['all', '全部']].map(([key, title]) =>
            <button type="button" key={key} aria-pressed={scope === key} onClick={() => { clear(); setScope(key) }}>{title}</button>)}</div>
          <div className="library-filters">
            <label className="ui-search"><Search size={15} /><input type="search" aria-label="搜索实体库" placeholder="查找名称、别名、标签、场景…" value={query} onChange={e => { clear(); setQuery(e.target.value) }} /></label>
            <select aria-label="筛选文件夹" value={folder} onChange={e => { clear(); setFolder(e.target.value) }}><option value="">全部文件夹</option><option value="folder:">未分类</option>{folders.map(f => <option key={f} value={`folder:${f}`}>{f}</option>)}</select>
            {tags.length > 0 && <select aria-label="筛选标签" value={tag} onChange={e => { clear(); setTag(e.target.value) }}><option value="">全部标签</option>{tags.map(t => <option key={t}>{t}</option>)}</select>}
            {scenes.length > 0 && <select aria-label="筛选所属或参与场景" value={scene} onChange={e => { clear(); setScene(e.target.value) }}><option value="">全部场景</option>{scenes.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select>}
          </div>
          <label className="check-label library-select"><input type="checkbox" checked={all} disabled={!results.length} onChange={e => { clear(); if (e.target.checked) setChosen(results.map(i => i.entity.id)) }} />全选当前结果 · {results.length}</label>
        </div>
        {!results.length && <div className="library-empty"><p>{scope === 'exclusive' && !exclusive ? '在场景主页点「新建专属实体」，成员就会出现在这里。' : '没有符合条件的实体。'}</p>
          <button type="button" className="text-button" onClick={() => { clear(); setScope('all'); setQuery(''); setScene(''); setTag(''); setFolder('') }}>查看全部实体</button></div>}
        <div className={`library-items ${list ? 'is-list' : ''}`}>{results.map(({ entity, folder, tags, sceneId, related, visible, sessions, latest }) => {
          const { id, name } = entity
          const checked = checkedIds.has(id)
          const open = () => {
            if (id === state.guideEntityId) void guide()
            else if (latest) openSession(latest.id)
            else if (state.initialSessions.some(i => i.ownerId === id)) setStartId(id)
            else void run(async () => { await save({ type: 'session.create', entityId: id }); close() })
          }
          return <article className="library-item" key={id} data-selected={checked}>
            <input type="checkbox" aria-label={`选择实体：${name}`} checked={checked} onChange={() => { setChosen(checked ? ids.filter(item => item !== id) : [...ids, id]); setNotice(''); if (checked && ids.length === 1) setTask(undefined) }} />
            <button className="library-identity" onClick={() => edit(entity)} title={`编辑实体：${name}`}>
              <EntityAvatar entity={entity} /><span><strong className="truncate">{state.pinnedEntityIds.includes(id) && <Pin size={12} />}{name}</strong>
              <small className="truncate">{sceneId ? '场景专属' : !visible ? '已收起' : ''}{(sceneId || !visible) && ' · '}{folder || '未分类'}</small></span>
            </button>
            <div className="library-meta">
              {tags.length > 0 && <div className="library-tags">{tags.map(t => <span key={t}>{t}</span>)}</div>}
              {related.map(s => <button key={s.id} className="library-scene truncate" title={s.label} onClick={() => openScene(s.id)}>{s.label}{s.profiles?.[id]?.name && ` · ${s.profiles[id].name}`}</button>)}
            </div>
            <div className="library-actions">
              {sceneId && sessions.length > 0 && <select aria-label={`打开历史单聊：${name}`} value="" onChange={e => openSession(e.target.value)}>
                <option disabled value="">历史单聊</option>
                {sessions.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
              </select>}
              {!sceneId && <button className="text-button" type="button" onClick={open}><MessageCircle size={13} />{latest ? '继续对话' : '开始单聊'}</button>}
              <IconButton title="实体设置" aria-label={`实体设置：${name}`} onClick={() => edit(entity)}><Settings2 size={15} /></IconButton>
              <IconButton title="让助手调整此实体" aria-label={`让助手调整实体：${name}`} onClick={() => void guide({ target: { kind: 'entity', id, label: name } })}><Sparkles size={15} /></IconButton>
              <IconButton tone="danger" title="删除实体" aria-label={`删除实体：${name}`} onClick={() => setDeleting({ kind: 'entity', entity, sessions })}><Trash2 size={14} /></IconButton>
            </div>
          </article>
        })}</div>
      </fieldset>
    </Dialog>
    {startId && <InitialDialog state={state} ownerId={startId} save={async command => { await save(command); close() }} close={() => setStartId(undefined)} />}
    {editing && <SettingsWorkspace state={state} initial={{ kind: 'entity', entity: editing }} remove={remove} save={save} returnLabel="返回实体库" close={() => edit(undefined)} />}
    {deleting && <DeleteDialog target={deleting} initialSessions={state.initialSessions} remove={remove} close={() => setDeleting(undefined)} />}
    {confirmDialog}
  </>
}
