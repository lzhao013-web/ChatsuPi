import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Search } from 'lucide-react'
import { sceneMember, type ChatCommand, type ChatState, type Entity, type Scene, type SessionChatState } from '@chatsupi/core/chat-contracts'
import type { WorldBookPreview } from '@chatsupi/core/world-books'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { PaneContext, SettingsDialog, type PaneControls, type PaneStatus } from '../components/ui/settings-dialog'
import { EntityAvatar } from './Appearance'
import { ManageDrawingPresets } from './IllustrationFields'
import { EntityEditor } from './EntityEditor'
import { GlobalSettings } from './GlobalSettings'
import { SceneEditor } from './SceneEditor'
import { SessionSettings } from './SessionSettings'
import type { useSessionVisuals } from './SessionVisuals'
import { searchSettings } from './settings-search'
import { globalPages } from './global-pages'
import { sceneLabel } from './entity-library'
import { ownerPages, scenePages, sessionPages, scopeKey, type SettingsTarget } from './settings-targets'
import { DeleteDialog, type DeleteTarget } from './DeleteDialog'

interface Props {
  initial: SettingsTarget; state: ChatState; close: () => void; returnLabel?: string
  save: (command: ChatCommand) => Promise<void>
  remove?: (command: ChatCommand) => Promise<void>; deleteScene?: (scene: Scene) => Promise<boolean>
  sessionVisuals?: ReturnType<typeof useSessionVisuals>; nextBooks?: WorldBookPreview | null; hasDraft?: boolean
}
export interface ScopeActions {
  editorId: string; navigate: (target: SettingsTarget, linked?: boolean) => void
  close: () => void; finish: () => void; exitAfterSwitch: () => void; blocked: boolean
}

export function SettingsWorkspace(props: Props) {
  const { initial, state } = props
  if (initial.kind === 'session-settings' && initial.sessionId && initial.sessionId !== state.session?.id) {
    return <OtherSession key={initial.sessionId} {...props} id={initial.sessionId} />
  }
  return <Workspace {...props} />
}

function OtherSession({ id, save, ...props }: Props & { id: string }) {
  const [state, setState] = useState<SessionChatState>()
  const [error, setError] = useState('')
  const load = async () => {
    const snapshot = await window.chatsupiChat.workspace(id)
    if (snapshot.selection !== 'session' || snapshot.session.id !== id) throw new Error('会话不可用。')
    setState(snapshot)
  }
  useEffect(() => { void load().catch((e: Error) => setError(e.message)) }, [id])
  if (!state) return <Dialog title="会话设置" onClose={props.close}>{error || '读取会话…'}</Dialog>
  return <Workspace {...props} state={state} sessionVisuals={undefined} nextBooks={state.worldBookPreview} hasDraft={false}
    save={async command => { await save(command); await load() }} />
}

type Item = { id: string; label: string; icon: ReactNode; target: SettingsTarget; keywords?: string; note?: string }
type Group = { key: string; label: string; items: Item[]; tabs?: boolean; collapsed?: boolean }
const defaultPage = (target: SettingsTarget) => target.kind === 'global' ? target.initialPage ?? 'models'
  : 'memberId' in target && target.memberId ? `member-${target.memberId}` : target.page ?? (target.kind === 'new-scene' ? 'roster' : 'basic')

function Workspace({ initial, state, save, close, returnLabel, remove, deleteScene, sessionVisuals, nextBooks, hasDraft }: Props) {
  const prefix = useId()
  const [target, setTarget] = useState(initial)
  const [history, setHistory] = useState<SettingsTarget[]>([])
  const origin = history.at(-1)
  const [visited, setVisited] = useState<Record<string, SettingsTarget>>({ [scopeKey(initial)]: initial })
  const [statuses, setStatuses] = useState<Record<string, PaneStatus>>({})
  const [query, setQuery] = useState('')
  const [folded, setFolded] = useState<Record<string, boolean>>({})
  const [deleting, setDeleting] = useState<DeleteTarget>()
  const controls = useRef<PaneControls | null>(null)
  const { discard, confirmDialog } = useConfirm()
  const active = scopeKey(target), page = defaultPage(target)
  const status = statuses[active]
  const changed = Object.keys(statuses).filter(key => statuses[key].modified.length)
  const dismiss = async () => {
    if (status?.busy) return
    if (!changed.length || await discard(`关闭后将放弃以下未保存的修改：${changed.map(key => statuses[key].title).join('、')}。已保存的内容不受影响。`)) close()
  }
  const navigate = async (next: SettingsTarget, linked = false) => {
    const key = scopeKey(next)
    const leaving = active !== key || page !== defaultPage(next)
    const guard = controls.current?.leavePage
    if (leaving && guard && !await guard()) return
    if (next === origin) setHistory(previous => previous.slice(0, -1))
    else if (linked && key !== active) setHistory(previous => [...previous, target])
    else if (key !== active) setHistory([])
    setQuery('')
    setVisited(previous => ({ ...previous, [key]: next }))
    setTarget(next)
    setFolded(prev => ({ ...prev, [key]: false, ...('memberId' in next && next.memberId ? { [`${key}-members`]: false } : {}) }))
  }
  const groups: Group[] = []
  const related = initial.kind === 'scene-settings' ? initial.scene.id === state.session?.scene?.id
    : initial.kind !== 'entity' || (state.session?.scene?.memberIds ?? [state.session?.entityId]).includes(initial.entity.id)
  const session = related ? state.session : null
  const names = new Map(state.entities.map(e => [e.id, e.name]))
  const standalone = !!returnLabel || initial.kind === 'new-scene'
  const sessionTarget = { kind: 'session-settings' as const, sessionId: initial.kind === 'session-settings' ? initial.sessionId : undefined }
  if (!standalone && session) groups.push({ key: scopeKey(sessionTarget), label: `会话 · ${session.title}`, tabs: true,
    items: sessionPages(!!session.scene).map(({ id, label, icon: Icon }) => ({ id, label, icon: <Icon size={15} />, target: { ...sessionTarget, page: id } })) })
  const scene = state.scenes.find(s => s.id === (initial.kind === 'scene-settings' ? initial.scene.id : session?.scene?.id))
  const room = initial.kind === 'new-scene' ? initial : !standalone && scene ? { kind: 'scene-settings' as const, scene } : undefined
  if (room) {
    const key = scopeKey(room)
    groups.push({ key, label: room.kind === 'new-scene' ? '新建多人会话' : `场景 · ${sceneLabel(room.scene, names)}`, tabs: true,
      items: scenePages.filter(p => p.id !== 'initial' || room.kind !== 'new-scene').map(({ id, label, icon: Icon }) => ({ id, label, icon: <Icon size={15} />, target: { ...room, memberId: undefined, page: id } })) })
    const roster = statuses[key]?.items ?? (room.kind === 'new-scene' ? [] : room.scene.memberIds.map(id => ({ id, name: room.scene.options?.members?.[id]?.name || names.get(id) || '' })))
    const present = room.kind === 'scene-settings' && session?.scene && session.scene.id === room.scene.id ? session.scene.memberIds : []
    const profiles = new Map(roster.map(m => [m.id, m]))
    const ids = [...new Set([...profiles.keys(), ...present])]
    if (ids.length) groups.push({ key: `${key}-members`, label: `场景成员 · ${ids.length}`, collapsed: ids.length > 6,
      items: ids.flatMap(id => {
        const entity = state.entities.find(e => e.id === id)
        if (!entity) return []
        const profile = profiles.get(id)
        return [{ id: `member-${id}`, label: profile?.name || entity.name, keywords: entity.name,
          note: !profile ? '临时 · 原实体' : !present.length ? undefined : present.includes(id) ? '在场' : '未在场',
          icon: <EntityAvatar entity={sceneMember(entity, room.kind === 'scene-settings' ? room.scene.options : undefined)} />,
          target: profile ? { ...room, memberId: id } : { kind: 'entity' as const, entity } }]
      }) })
  }
  const entities = new Map<string, Entity>()
  if (!standalone && session && !session.scene) {
    const owner = state.entities.find(e => e.id === session.entityId)
    if (owner) entities.set(owner.id, owner)
  }
  for (const saved of Object.values(visited)) if (saved.kind === 'entity') entities.set(saved.entity.id, state.entities.find(e => e.id === saved.entity.id) ?? saved.entity)
  for (const entity of entities.values()) groups.push({ key: scopeKey({ kind: 'entity', entity }), label: `实体 · ${entity.name}`, tabs: true,
    items: ownerPages.map(({ id, label, icon: Icon }) => ({ id, label, icon: <Icon size={15} />, target: { kind: 'entity', entity, page: id } })) })
  if (target.kind === 'global' || changed.includes('global')) {
    groups.push({ key: 'global', label: '全局设置', items: globalPages(state).all.map(({ id, label, icon: Icon, keywords }) => ({
      id, label, icon: <Icon size={15} />, keywords, target: { kind: 'global', initialPage: id },
    })) })
  }
  const words = query.toLowerCase().trim().split(/[\s的]+/).filter(Boolean)
  const hits = words.length ? searchSettings(state, query) : []
  const visible = groups.map(group => ({ ...group, items: group.items.flatMap(item => {
    if (!words.length) return [item]
    const match = hits.find(({ target }) => (target.kind === 'session-settings' && item.target.kind === 'session-settings' || scopeKey(target) === scopeKey(item.target)) && defaultPage(target) === item.id)
    const text = [group.label, item.label, item.keywords, item.note].join(' ').toLowerCase()
    if (words.every(word => text.includes(word))) return [item]
    return match ? [{ ...item, label: match.title, target: match.target.kind === 'session-settings' ? { ...match.target, ...sessionTarget } : match.target }] : []
  }) })).filter(group => group.items.length)
  const back = status?.back ?? (origin ? `返回${statuses[scopeKey(origin)]?.title ?? '设置'}` : returnLabel)
  const navigation = visible.map(group => {
    const selected = group.items.some(item => active === scopeKey(item.target) && page === item.id)
    const inScope = group.key === active || group.key === `${active}-members`
    const collapsible = groups.length > 1 && group.items.length > 1 && !words.length
    const expanded = !collapsible || !(folded[group.key] ?? (group.collapsed ? !selected : !inScope))
    const dirty = (item: Item) => statuses[scopeKey(item.target)]?.modified.includes(item.id)
    const dot = <span className="settings-nav-dot" aria-hidden="true" />
    const id = `${prefix}-nav-${group.key}`
    const categories = group.key === 'global' ? [
      { label: '应用设置', items: group.items.filter(item => !item.id.startsWith('module:')) },
      { label: '模块设置', items: group.items.filter(item => item.id.startsWith('module:')) },
    ] : [group]
    return <section key={id} className="settings-nav-section">
      {collapsible ? <button type="button" className="settings-nav-summary" aria-expanded={expanded} aria-controls={id} onClick={() => setFolded(prev => ({ ...prev, [group.key]: expanded }))}>
        <ChevronRight size={13} /><span className="truncate">{group.label}</span>{!expanded && group.items.some(dirty) && dot}
      </button> : groups.length > 1 && <h3 className="settings-nav-summary"><span className="truncate">{group.label}</span></h3>}
      <div id={id} hidden={!expanded}>
        {categories.map((category, part) => !!category.items.length && <div key={part} role={group.tabs ? 'tablist' : 'group'} aria-label={category.label} aria-orientation={group.tabs ? 'vertical' : undefined} className="settings-nav-group">
        {categories.length > 1 && <h3>{category.label}</h3>}
        {category.items.map((item, index) => {
          const key = scopeKey(item.target), current = key === active && page === item.id
          const panel = `${prefix}-${key}-${item.id}`
          return <button type="button" key={item.id} id={`${panel}-tab`} role={group.tabs ? 'tab' : undefined} aria-selected={group.tabs ? current : undefined}
            aria-description={dirty(item) ? '未保存' : undefined} aria-current={current ? 'page' : undefined} aria-controls={group.tabs && visited[key] ? panel : undefined}
            aria-label={item.id.startsWith('member-') ? `${item.note?.startsWith('临时') ? '编辑原实体' : '编辑成员'}：${item.label}` : undefined}
            title={dirty(item) ? `${item.label}（有未保存修改）` : item.label}
            tabIndex={!group.tabs || current || (!selected && !index) ? 0 : -1} onKeyDown={event => {
              if (!group.tabs) return
              const n = group.items.length
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? (index + n - 1) % n : ['ArrowDown', 'ArrowRight'].includes(event.key) ? (index + 1) % n : null
              if (next === null) return
              event.preventDefault(); (event.currentTarget.parentElement!.children[next] as HTMLElement).focus()
              void navigate(group.items[next].target)
            }} onClick={() => void navigate(item.target)}>
            {item.icon}<span className="truncate">{item.label}</span>{item.note && <small>{item.note}</small>}{dirty(item) && dot}
            {statuses[key]?.issue === item.id && <span className="settings-tag">请检查</span>}
          </button>
        })}
        </div>)}
      </div>
    </section>
  })
  const focusContent = ('focus' in target && !!target.focus) || ('instanceId' in target && !!target.instanceId)
  return <><SettingsDialog location={target} focusContent={focusContent} status={status ? { ...status, back } : { title: '设置', category: '', busy: false, modified: [] }} dismiss={() => void dismiss()}
    onBack={() => { if (status?.busy) return; if (controls.current?.back) controls.current.back(); else if (origin) void navigate(origin); else void dismiss() }}
    onSave={() => { if (!status?.busy) controls.current?.save() }}
    search={<label className="ui-search settings-nav-search"><Search size={13} aria-hidden="true" /><input type="search" aria-label="筛选设置" placeholder="筛选设置…" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing && visible[0]) {
        e.preventDefault()
        void navigate(visible[0].items[0].target)
      }
    }} /></label>}
    navigation={navigation.length ? navigation : <p className="settings-nav-empty">没有匹配的设置项</p>}>
    {Object.entries(visited).map(([key, route]) => {
      const other = changed.find(id => id !== key)
      const scope: ScopeActions = { editorId: `${prefix}-${key}`, navigate, blocked: !!other, close: () => void dismiss(), exitAfterSwitch: close,
        finish: () => { if (origin) void navigate(origin); else if (other) void navigate(visited[other]); else close() } }
      const props = { state, save, scope }
      let body: ReactNode
      if (route.kind === 'global') body = <GlobalSettings {...props} target={route} draftImages={Object.values(statuses).flatMap(s => s.draftImages ?? [])} />
      else if (route.kind === 'session-settings' && state.selection === 'session') body = <SessionSettings {...props} state={state} target={route} sessionVisuals={sessionVisuals} nextBooks={nextBooks} hasDraft={hasDraft} />
      else if (route.kind === 'entity') {
        const entity = entities.get(route.entity.id)!
        body = <EntityEditor {...props} target={route} entity={entity} remove={remove && (() => setDeleting({ kind: 'entity', entity, sessions: state.sessions.filter(s => s.sceneId === entity.id) }))} />
      } else if (route.kind === 'scene-settings' || route.kind === 'new-scene') body = <SceneEditor {...props} editor={route} deleteScene={deleteScene} />
      if (route.kind === 'entity' || route.kind === 'scene-settings' || route.kind === 'new-scene') {
        body = <ManageDrawingPresets.Provider value={createDrawingPreset => void navigate({ kind: 'global', initialPage: 'module:illustration', createDrawingPreset }, true)}>{body}</ManageDrawingPresets.Provider>
      }
      return <PaneContext.Provider key={key} value={{ active: active === key, controls, close: scope.close, report: value => setStatuses(prev => ({ ...prev, [key]: value })) }}>{body}</PaneContext.Provider>
    })}
  </SettingsDialog>
  {deleting && remove && <DeleteDialog target={deleting} initialSessions={state.initialSessions} remove={async c => { await remove(c); close() }} close={() => setDeleting(undefined)} />}
  {confirmDialog}</>
}
