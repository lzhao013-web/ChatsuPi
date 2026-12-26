import { Fragment, memo, useMemo, useState, type ReactNode } from 'react'
import { BookUser, ChevronDown, ChevronRight, CloudDownload, FileInput, PanelLeftClose, PanelsTopLeft, Pin, Plus, Search, Settings2, Sparkles, TriangleAlert, UsersRound, X } from 'lucide-react'
import { useActionPopover } from '../components/ui/use-action-popover'
import type { ChatState, ActiveRun, Scene, Entity, SessionSummary, UnavailableEntity } from '@chatsupi/core/chat-contracts'
import type { useChat } from './useChat'
import { isPracticeEntity, lastPracticeSession, PRACTICE_ENTITY_NAME } from './practice-guide'
import { NavigationActions } from './EntityActions'
import { sidebarEntities } from './entity-library'
import { SessionRow } from './SessionRow'
import { searchSettings } from './settings-search'
import { EntityAvatar } from './Appearance'
import { SceneAvatar } from './SceneEditor'
import { openNativeContextMenu } from '../lib/context-menu'
import { formatShortcut } from '../lib/shortcuts'
import { tooltipProps } from '../components/ui/tooltip'
import type { useWorkspaceDrawers } from './useWorkspaceDrawers'
import type { Editor, OpenGuide } from './WorkspaceDialogs'

export type NavigationItem = Entity | UnavailableEntity | { scene: Scene; id: string; name: string }
type NavigationEntry = { item: NavigationItem; matchedSessionIds: Set<string> | null; running: boolean }

interface Props {
  state: ChatState
  actions: Pick<ReturnType<typeof useChat>, 'busy' | 'send' | 'execute' | 'setError' | 'phases'>
  drawers: Pick<ReturnType<typeof useWorkspaceDrawers>, 'navigationOpen' | 'navigationCollapsed' | 'closeDrawer' | 'collapseNavigation' | 'desktopNavClose'>
  brand: ReactNode
  selectedGroupId: string | null
  sessionsByEntity: Map<string, SessionSummary[]>
  activeBySession: Map<string, ActiveRun>
  allEntities: NavigationItem[]
  setEntityId: (id: string) => void
  choose: (id: string | null) => void
  setEditor: (editor: Editor) => void
  openGuide: OpenGuide
  startSession: (ownerId: string) => void
  deleteScene: (scene: Scene) => Promise<boolean>
}

export function matchNavigationItem(
  item: NavigationItem,
  sessions: readonly Pick<SessionSummary, 'id' | 'title'>[],
  names: ReadonlyMap<string, string>,
  words: readonly string[],
  guideEntityId?: string | null,
): { matched: boolean; matchedSessionIds: Set<string> | null } {
  if (!words.length) return { matched: true, matchedSessionIds: null }
  const ownerTerms = [item.name]
  if (item.id === guideEntityId) ownerTerms.push('AI 向导', 'AI向导')
  if (!('scene' in item) && !('issue' in item) && isPracticeEntity(item)) ownerTerms.push('操作练习')
  if ('scene' in item) for (const id of item.scene.memberIds) {
    const alias = item.scene.options?.members?.[id]?.name
    const name = names.get(id)
    if (alias) ownerTerms.push(alias)
    if (name) ownerTerms.push(name)
  }
  const ownerMatched = words.every((word) => ownerTerms.some((term) => term.toLowerCase().includes(word)))
  const sessionMatches = sessions.filter((summary) => {
    const terms = [...ownerTerms, summary.title]
    return words.every((word) => terms.some((term) => term.toLowerCase().includes(word)))
  })
  if (ownerMatched) return { matched: true, matchedSessionIds: null }
  if (sessionMatches.length) return { matched: true, matchedSessionIds: new Set(sessionMatches.map((s) => s.id)) }
  return { matched: false, matchedSessionIds: null }
}

export const WorkspaceNavigation = memo(function WorkspaceNavigation({ state, actions, drawers, brand, selectedGroupId,
  sessionsByEntity, activeBySession, allEntities, setEntityId, choose, setEditor, openGuide, deleteScene, startSession }: Props) {
  const { navigationOpen, navigationCollapsed, closeDrawer, collapseNavigation, desktopNavClose } = drawers
  const { busy, send, setError } = actions
  const { session } = state
  const [entityQuery, setEntityQuery] = useState('')
  const [expanded, setExpanded] = useState(new Set<string>())
  const [collapsed, setCollapsed] = useState<string>()
  const [foldedSections, setFoldedSections] = useState<Record<string, boolean>>({})
  const createMenu = useActionPopover()
  const tasks = useMemo(() => searchSettings(state, entityQuery), [state, entityQuery])
  const pinOrder = useMemo(() => new Map(state.pinnedOwnerIds.map((id, index) => [id, index])), [state.pinnedOwnerIds])
  const entityFilterWords = useMemo(() => entityQuery.toLowerCase().trim().split(/\s+/).filter(Boolean), [entityQuery])
  const sidebar = useMemo(() => sidebarEntities(state), [state])
  const entries = useMemo(() => allEntities.filter(item => 'issue' in item || 'scene' in item || sidebar.has(item.id) || sessionsByEntity.get(item.id)?.some(s => activeBySession.has(s.id))), [allEntities, sidebar, sessionsByEntity, activeBySession])
  const names = useMemo(() => new Map(state.entities.map(e => [e.id, e.name])), [state.entities])
  const filtering = entityFilterWords.length > 0
  const sections = useMemo(() => {
    const pinned: NavigationEntry[] = []
    const scenes: NavigationEntry[] = []
    const entities: NavigationEntry[] = []
    for (const item of entries) {
      const sessions = sessionsByEntity.get(item.id) ?? []
      const { matched, matchedSessionIds } = matchNavigationItem(item, sessions, names, entityFilterWords, state.guideEntityId)
      if (!matched) continue
      const group = pinOrder.has(item.id) ? pinned : 'scene' in item ? scenes : entities
      group.push({ item, matchedSessionIds, running: sessions.some(s => activeBySession.has(s.id)) })
    }
    pinned.sort((a, b) => pinOrder.get(a.item.id)! - pinOrder.get(b.item.id)!)
    return [
      { id: 'pinned', label: '置顶', items: pinned },
      { id: 'scenes', label: '场景', items: scenes },
      { id: 'entities', label: '实体', items: entities },
    ].filter(section => section.items.length)
  }, [entries, sessionsByEntity, names, entityFilterWords, pinOrder, activeBySession, state.guideEntityId])
  const navFilterLabel = state.scenes.length ? '筛选实体、场景或会话' : '筛选实体或会话'
  const openOwner = (item: NavigationItem) => {
    setEntityId(item.id)
    setCollapsed(undefined)
    if (item.id === state.guideEntityId) void openGuide()
    else if (!('scene' in item) && !('issue' in item) && isPracticeEntity(item)) choose(lastPracticeSession(state, item.id)?.id ?? null)
    else choose(null)
  }
  const goTo = (target: Editor) => { setEntityQuery(''); setEditor(target) }

  function renderEntry({ item, matchedSessionIds, running: entityBusy }: NavigationEntry, pinned: boolean) {
    const allEntitySessions = sessionsByEntity.get(item.id) ?? []
    const entitySessions = matchedSessionIds ? allEntitySessions.filter((s) => matchedSessionIds.has(s.id)) : allEntitySessions
    const expandSessions = !!matchedSessionIds || expanded.has(item.id) || (selectedGroupId === item.id && collapsed !== item.id)
    if ('issue' in item) return <div key={item.id} className={`entity-group entity-row ${selectedGroupId === item.id ? 'selected' : ''}`}>
      <button type="button" className="entity-button" aria-pressed={selectedGroupId === item.id} title={item.name} onClick={() => {
        setEntityId(item.id); choose(entitySessions[0]?.id ?? null)
      }}><TriangleAlert className="shrink-0 text-warning" size={16} aria-hidden="true" /><span className="truncate">{item.name}</span><span className="ui-pill is-warning ml-auto shrink-0">配置异常</span></button>
    </div>
    const isGuide = item.id === state.guideEntityId
    const displayName = isGuide && item.name === 'ChatsuPi 向导' ? 'AI 向导'
      : !('scene' in item) && isPracticeEntity(item) ? item.name.replace(PRACTICE_ENTITY_NAME, '操作练习') : item.name
    const start = () => { setCollapsed(undefined); startSession(item.id) }
    const exportItem = () => {
      if ('scene' in item) {
        void window.chatsupiChat.exportNative({ format: 'chatsupi.scene', sceneId: item.id }).catch(cause => setError(cause instanceof Error ? cause.message : '导出场景失败'))
      } else {
        void window.chatsupiChat.exportNative({ format: 'chatsupi.entity', entityId: item.id }).catch(cause => setError(cause instanceof Error ? cause.message : '导出实体失败'))
      }
    }
    const editItem = () => 'scene' in item ? setEditor({ kind: 'scene-settings', scene: item.scene }) : setEditor({ kind: 'entity', entity: item })
    const guideItem = () => void openGuide({ target: { kind: 'scene' in item ? 'scene' : 'entity', id: item.id, label: item.name } })
    const deleteItem = () => {
      if ('scene' in item) void deleteScene(item.scene).catch(cause => setError(cause instanceof Error ? cause.message : '场景未删除'))
      else setEditor({ kind: 'delete', target: { kind: 'entity', entity: item, sessions: allEntitySessions } })
    }
    const itemLabel = 'scene' in item ? '场景' : '实体'
    const togglePin = () => send({ type: 'scene' in item ? 'scene.pin' : 'entity.pin', id: item.id, pinned: !pinned })
    return <section key={item.id} className="entity-group" data-pinned={pinned || undefined} data-guide={isGuide || undefined}>
      <div className={`entity-row ${selectedGroupId === item.id ? 'selected' : ''}`}
        onContextMenu={(event) => {
          void openNativeContextMenu(event, [
            { id: 'new-session', label: '新建会话', disabled: busy },
            { id: 'settings', label: `${itemLabel}设置`, disabled: busy },
            { id: 'pin', label: pinned ? '取消置顶' : `置顶${itemLabel}`, disabled: busy },
            { id: 'export', label: `导出${itemLabel}`, disabled: busy },
            { id: 'guide', label: `让助手调整此${itemLabel}`, disabled: busy },
            { type: 'separator' },
            { id: 'delete', label: `删除${itemLabel}`, danger: true, disabled: busy || entityBusy },
          ], {
            'new-session': start,
            settings: editItem,
            pin: togglePin,
            export: exportItem,
            guide: guideItem,
            delete: deleteItem,
          }, { allowOnEditable: true })
        }}>
        <button type="button" className="icon-button" disabled={!!matchedSessionIds} aria-label={`${expandSessions ? '收起' : '展开'}${displayName}的会话`}
          aria-controls={`entity-sessions-${item.id}`} aria-expanded={expandSessions} onClick={() => {
            const next = new Set(expanded)
            if (expandSessions) next.delete(item.id); else next.add(item.id)
            setExpanded(next)
            if (selectedGroupId === item.id) setCollapsed(expandSessions ? item.id : undefined)
          }}><ChevronRight className="entity-disclosure" size={13} aria-hidden="true" /></button>
        <button className="entity-button" aria-label={displayName} aria-description={pinned ? '已置顶' : undefined} onClick={() => openOwner(item)} aria-pressed={selectedGroupId === item.id} title={pinned ? `${displayName}（已置顶）` : displayName}>
          <span className="entity-avatar-slot">
            {'scene' in item ? <SceneAvatar options={item.scene.options} ids={item.scene.memberIds} entities={state.entities} />
              : <EntityAvatar entity={item} guide={isGuide} />}
            {pinned && <span className="entity-pin-badge" aria-hidden="true"><Pin size={8} className="entity-pin-mark" /></span>}
          </span>
          <span className="min-w-0"><span className="block truncate">{displayName}</span>{isGuide && pinned && <small className="guide-caption">用法与设置</small>}</span>
          {!expandSessions && entityBusy && <span className="activity-dot" role="status" aria-label="有会话正在生成" title="有会话正在生成" />}
        </button>
        <button className="icon-button entity-add-session" aria-label={`为${item.name}新建会话`} title={`为「${item.name}」新建会话`} disabled={busy} onClick={start}><Plus size={14} aria-hidden="true" /></button>
        <NavigationActions kind={'scene' in item ? 'scene' : 'entity'} name={item.name} pinned={pinned} busy={busy} deleteDisabled={busy || entityBusy}
          edit={editItem} download={exportItem} guide={guideItem} togglePin={togglePin} remove={deleteItem} />
      </div>
      <div id={`entity-sessions-${item.id}`} className="session-list" hidden={!expandSessions}>
        {expandSessions && entitySessions.map(summary => <SessionRow key={summary.id} {...{ summary, state, actions, activeBySession, setEditor }} choose={id => {
          setEntityId(item.id); setCollapsed(undefined); choose(id)
        }} />)}
        {expandSessions && !entitySessions.length && <p className="hint px-3 py-2">还没有会话</p>}
      </div>
    </section>
  }

  return <nav id="workspace-navigation" className={`navigation-panel ${navigationOpen ? 'is-open' : ''} ${navigationCollapsed ? 'is-collapsed' : ''}`} aria-label="实体和会话">
    <header className="navigation-header">
      {brand}
      <button ref={desktopNavClose} type="button" className="icon-button desktop-navigation-toggle" aria-label="收起导航" title={`收起导航（${formatShortcut(['mod', '\\'])} 切换专注模式）`} {...tooltipProps({ label: '收起导航', detail: '专注模式', shortcut: formatShortcut(['mod', '\\']), side: 'bottom' })} aria-expanded={!navigationCollapsed} aria-controls="workspace-navigation" onClick={collapseNavigation}><PanelLeftClose size={16} aria-hidden="true" /></button>
      <button type="button" className="icon-button mobile-navigation" aria-label="关闭导航" onClick={() => closeDrawer('navigation')}><X size={16} aria-hidden="true" /></button>
    </header>
    <div className="navigation-content">
      <label className="ui-search navigation-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" aria-label={navFilterLabel} placeholder="搜索会话、成员或设置" value={entityQuery} onChange={(event) => setEntityQuery(event.target.value)}
          onKeyDown={event => {
            if (!entityQuery.trim() || event.key !== 'Enter' || event.nativeEvent.isComposing) return
            const first = sections[0]?.items[0]
            if (!first && tasks[0]) goTo(tasks[0].target)
            else if (first) {
              const id = first.matchedSessionIds?.values().next().value
              if (id) { setEntityId(first.item.id); choose(id) }
              else openOwner(first.item)
              setEntityQuery('')
            }
          }} />
      </label>
      <div className={`navigation-create ${createMenu.open ? 'is-open' : ''}`} role="group" aria-label="新建与导入">
        <button type="button" className="navigation-create-primary" onClick={() => setEditor({ kind: 'create' })}><Plus size={15} aria-hidden="true" /><span>新建实体</span></button>
        <button type="button" {...createMenu.triggerProps} className="navigation-create-more" aria-label="更多新建与导入方式" title="新建多人会话或从文件导入" aria-haspopup="menu"><ChevronDown size={14} aria-hidden="true" /></button>
        <div {...createMenu.panelProps} role="menu" aria-label="更多新建与导入方式" className="navigation-create-popover">
          <button type="button" role="menuitem" onClick={() => createMenu.activate(() => setEditor({ kind: 'new-scene' }))}><UsersRound size={14} aria-hidden="true" />新建多人会话</button>
          <div className="entity-actions-divider" role="separator" />
          <button type="button" role="menuitem" onClick={() => createMenu.activate(() => setEditor({ kind: 'create', initialSource: { kind: 'file' } }))}><FileInput size={14} aria-hidden="true" />导入实体</button>
          <button type="button" role="menuitem" title="从 JSON 文件导入场景" onClick={() => createMenu.activate(() => setEditor({ kind: 'new-scene', importFile: true }))}><FileInput size={14} aria-hidden="true" />导入场景</button>
        </div>
      </div>
      <div className="navigation-resources" role="group" aria-label="资源管理">
        <button type="button" className="navigation-action" onClick={() => setEditor({ kind: 'library' })}><BookUser size={15} aria-hidden="true" /><span>实体库</span></button>
        <button type="button" className="navigation-action" onClick={() => setEditor({ kind: 'presets' })}><PanelsTopLeft size={15} aria-hidden="true" /><span>预设库</span></button>
        <button type="button" className="navigation-action" onClick={() => setEditor({ kind: 'official' })}><CloudDownload size={15} aria-hidden="true" /><span>官方资源</span></button>
      </div>
      <div className="navigation-list" role="region" aria-label="实体与会话列表">
        {sections.map(({ id, label, items }, index) => {
          const open = filtering || !foldedSections[id]
          const panelId = `navigation-${id}`
          return <Fragment key={id}>
            <div className={`navigation-section${sections[index - 1]?.id === 'pinned' ? ' entity-pin-divider' : ''}`}>
              <h2>{filtering ? label : <button type="button" className="navigation-section-toggle" aria-expanded={open} aria-controls={panelId}
                onClick={() => setFoldedSections(current => ({ ...current, [id]: !current[id] }))}>
                {label}<ChevronRight className="entity-disclosure" size={13} aria-hidden="true" />
                {!open && items.some(entry => entry.running) && <span className="activity-dot" role="status" aria-label="有会话正在生成" />}
              </button>}</h2>
            </div>
            <div id={panelId} hidden={!open}>{items.map(entry => renderEntry(entry, id === 'pinned'))}</div>
          </Fragment>
        })}
        {!!tasks.length && <><h2 className="navigation-section">设置</h2>{tasks.map(({ title, subtitle, target }, index) =>
          <button key={index} type="button" className="navigation-action w-full" onClick={() => goTo(target)}>
            <Settings2 size={14} className="shrink-0" /><span className="min-w-0"><span className="block truncate">{title}</span><small className="block truncate">{subtitle}</small></span>
          </button>)}</>}
        {!allEntities.length && <p className="hint mt-4">从预设创建后，指令与资料都可以继续增删和独立配置。</p>}
        {!!allEntities.length && !entries.length && <p className="hint mt-3 px-2">实体已收起，可在实体库中重新显示。</p>}
        {entries.length > 0 && sections.length === 0 && !tasks.length && <p className="hint mt-3 px-2">{state.scenes.length ? '没有匹配的实体、场景或会话。' : '没有匹配的实体或会话。'}<button type="button" className="text-button ml-1" onClick={() => setEntityQuery('')}>清空筛选</button></p>}
      </div>
    </div>
    <footer className="navigation-footer">
      <button type="button" aria-label="打开 ChatsuPi 向导" aria-description="查看操作指引，或继续上次的向导对话" aria-current={session && !session.scene && session.entityId === state.guideEntityId ? 'page' : undefined} disabled={busy} className="navigation-action" onClick={() => void openGuide()}><Sparkles size={14} aria-hidden="true" />AI 向导</button>
      <button className="navigation-action" aria-label="全局设置" title={`全局设置（${formatShortcut(['mod', ','])}）`} {...tooltipProps({ label: '全局设置', shortcut: formatShortcut(['mod', ',']), side: 'top' })} onClick={() => setEditor({ kind: 'global' })}><Settings2 size={14} aria-hidden="true" /><span>全局设置</span></button>
    </footer>
  </nav>
})
