import { Fragment, memo, useMemo, useState, type ReactNode } from 'react'
import { BookUser, UsersRound, TriangleAlert, ChevronRight, PanelLeftClose, PanelsTopLeft, Pencil, Pin, Plus, Search, Settings2, Sparkles, Trash2, X } from 'lucide-react'
import type { ChatState, ActiveRun, Scene, Entity, SessionSummary, UnavailableEntity } from '@chatsupi/core/chat-contracts'
import type { useChat } from './useChat'
import { NavigationActions } from './EntityActions'
import { sidebarEntities } from './entity-library'
import { SessionTitleLabel, SessionTitleStatus } from './SessionTitleMotion'
import { phaseLabels, SessionRunIndicator } from './GenerationStatus'
import { EntityAvatar } from './Appearance'
import { SceneAvatar } from './SceneEditor'
import { openNativeContextMenu } from '../lib/context-menu'
import { formatShortcut, isMacPlatform } from '../lib/shortcuts'
import { tooltipProps } from '../components/ui/tooltip'
import type { useWorkspaceDrawers } from './useWorkspaceDrawers'
import type { Editor, OpenGuide } from './WorkspaceDialogs'

export type NavigationItem = Entity | UnavailableEntity | { scene: Scene; id: string; name: string }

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
  deleteScene: (scene: Scene) => Promise<boolean>
}

export function matchNavigationItem(
  item: NavigationItem,
  sessions: readonly Pick<SessionSummary, 'id' | 'title'>[],
  names: ReadonlyMap<string, string>,
  words: readonly string[],
): { matched: boolean; matchedSessionIds: Set<string> | null } {
  if (!words.length) return { matched: true, matchedSessionIds: null }
  const ownerTerms = [item.name]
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

export const WorkspaceNavigation = memo(function WorkspaceNavigation({ state, actions: { busy, send, execute, setError, phases }, drawers, brand, selectedGroupId,
  sessionsByEntity, activeBySession, allEntities, setEntityId, choose, setEditor, openGuide, deleteScene }: Props) {
  const { navigationOpen, navigationCollapsed, closeDrawer, collapseNavigation, desktopNavClose } = drawers
  const { session } = state
  const [entityQuery, setEntityQuery] = useState('')
  const [requestedTitles, setRequestedTitles] = useState<string[]>([])
  const generateTitle = async (id: string) => {
    if (requestedTitles.includes(id)) return
    setRequestedTitles((current) => [...current, id])
    try { await execute({ type: 'session.generate-title', sessionId: id }) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '会话标题未更改。') }
    finally { setRequestedTitles((current) => current.filter((sessionId) => sessionId !== id)) }
  }
  const pinnedEntityIds = useMemo(() => new Set(state.pinnedEntityIds), [state.pinnedEntityIds])
  const entityFilterWords = useMemo(() => entityQuery.toLowerCase().trim().split(/\s+/).filter(Boolean), [entityQuery])
  const sidebar = useMemo(() => sidebarEntities(state), [state])
  const entries = useMemo(() => allEntities.filter(item => 'issue' in item || 'scene' in item || sidebar.has(item.id) || sessionsByEntity.get(item.id)?.some(s => activeBySession.has(s.id))), [allEntities, sidebar, sessionsByEntity, activeBySession])
  const names = useMemo(() => new Map(state.entities.map(e => [e.id, e.name])), [state.entities])
  const visibleItems = useMemo(() => {
    const result: { item: NavigationItem; matchedSessionIds: Set<string> | null }[] = []
    for (const item of entries) {
      const entitySessions = sessionsByEntity.get(item.id) ?? []
      const match = matchNavigationItem(item, entitySessions, names, entityFilterWords)
      if (match.matched) result.push({ item, matchedSessionIds: match.matchedSessionIds })
    }
    return result
  }, [entries, sessionsByEntity, names, entityFilterWords])
  const navFilterLabel = state.scenes.length ? '筛选实体、场景或会话' : '筛选实体或会话'
  const showEntitySearch = allEntities.length >= 6 || state.sessions.length >= 6 || entityQuery.length > 0
  return <nav id="workspace-navigation" className={`navigation-panel ${navigationOpen ? 'is-open' : ''} ${navigationCollapsed ? 'is-collapsed' : ''}`} aria-label="实体和会话">
    <header className="navigation-header">
      {brand}
      <button ref={desktopNavClose} type="button" className="icon-button desktop-navigation-toggle" aria-label="收起导航" title={`收起导航（${formatShortcut(['mod', '\\'])} 切换专注模式）`} {...tooltipProps({ label: '收起导航', detail: '专注模式', shortcut: formatShortcut(['mod', '\\']), side: 'bottom' })} aria-expanded={!navigationCollapsed} aria-controls="workspace-navigation" onClick={collapseNavigation}><PanelLeftClose size={16} aria-hidden="true" /></button>
      <button type="button" className="icon-button mobile-navigation" aria-label="关闭导航" onClick={() => closeDrawer('navigation')}><X size={16} aria-hidden="true" /></button>
    </header>
    <div className="navigation-content">
      <div className="navigation-create">
        <button className="navigation-create-button" onClick={() => setEditor({ kind: 'create' })}><Plus size={13} aria-hidden="true" />新建实体</button>
        <button className="navigation-action" onClick={() => setEditor({ kind: 'library' })}><BookUser size={15} aria-hidden="true" />实体库</button>
        <button className="navigation-action preset-library-link" onClick={() => setEditor({ kind: 'presets' })}><PanelsTopLeft size={15} aria-hidden="true" /><span>预设库</span></button>
      </div>
      <div className="flex items-center justify-between pr-2"><p className="hint navigation-label">你的对话</p><button className="icon-button" title="新建多人会话" {...tooltipProps({ label: '新建多人会话', side: 'bottom' })} aria-label="新建多人会话" onClick={()=>setEditor({kind:'new-scene'})}><UsersRound size={15}/></button></div>
      {showEntitySearch && <label className="ui-search navigation-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" aria-label={navFilterLabel} placeholder={`${navFilterLabel}…`} value={entityQuery} onChange={(event) => setEntityQuery(event.target.value)} />
      </label>}
      <div className="navigation-list" role="region" aria-label="实体与会话列表">
        {visibleItems.map(({ item, matchedSessionIds }, index) => {
          const allEntitySessions = sessionsByEntity.get(item.id) ?? []
          const entitySessions = matchedSessionIds ? allEntitySessions.filter((s) => matchedSessionIds.has(s.id)) : allEntitySessions
          const entityBusy = allEntitySessions.some((summary) => activeBySession.has(summary.id))
          const pinned = pinnedEntityIds.has(item.id)
          const nextEntity = visibleItems[index + 1]?.item
          const showPinDivider = pinned && !!nextEntity && !pinnedEntityIds.has(nextEntity.id)
          const divider = showPinDivider && <div className="entity-pin-divider" role="separator" aria-label="置顶实体分隔线" />
          const expandSessions = selectedGroupId === item.id || !!matchedSessionIds
          if ('issue' in item) return <Fragment key={item.id}><div className={`entity-group entity-row ${selectedGroupId === item.id ? 'selected' : ''}`}>
            <button type="button" className="entity-button" aria-pressed={selectedGroupId === item.id} title={item.name} onClick={() => {
              setEntityId(item.id); choose(entitySessions[0]?.id ?? null)
            }}><TriangleAlert className="shrink-0 text-warning" size={16} aria-hidden="true" /><span className="truncate">{item.name}</span><span className="ui-pill is-warning ml-auto shrink-0">配置异常</span></button>
          </div>{divider}</Fragment>
          const startSession = () => state.initialSessions.some(s => s.ownerId === item.id)
            ? setEditor({ kind: 'initial', ownerId: item.id })
            : send('scene' in item ? { type: 'scene.session', sceneId: item.id } : { type: 'session.create', entityId: item.id })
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
            else setEditor({ kind: 'delete', target: { kind: 'entity', entity: item, sessions: entitySessions } })
          }
          const itemLabel = 'scene' in item ? '场景' : '实体'
          return <Fragment key={item.id}><section className="entity-group" data-pinned={pinned ? 'true' : undefined}>
            <div className={`entity-row ${selectedGroupId === item.id ? 'selected' : ''}`}
              onContextMenu={(event) => {
                void openNativeContextMenu(event, [
                  { id: 'new-session', label: '新建会话', disabled: busy },
                  { id: 'settings', label: `${itemLabel}设置`, disabled: busy },
                  ...('scene' in item ? [] : [{ id: 'pin', label: pinned ? '取消置顶' : '置顶实体', disabled: busy }]),
                  { id: 'export', label: `导出${itemLabel}`, disabled: busy },
                  { id: 'guide', label: `让助手调整此${itemLabel}`, disabled: busy },
                  { type: 'separator' },
                  { id: 'delete', label: `删除${itemLabel}`, danger: true, disabled: busy || entityBusy },
                ], {
                  'new-session': startSession,
                  settings: editItem,
                  pin: () => send({ type: 'entity.pin', id: item.id, pinned: !pinned }),
                  export: exportItem,
                  guide: guideItem,
                  delete: deleteItem,
                }, { allowOnEditable: true })
              }}>
              <button className="entity-button" aria-label={item.name} aria-description={pinned ? '已置顶' : undefined} onClick={() => {
                setEntityId(item.id)
                if (item.id === state.guideEntityId) void openGuide()
                else choose('scene' in item ? null : entitySessions[0]?.id ?? null)
              }} aria-pressed={selectedGroupId === item.id} aria-expanded={selectedGroupId === item.id} aria-controls={`entity-sessions-${item.id}`} title={pinned ? `${item.name}（已置顶）` : item.name}><ChevronRight className="entity-disclosure" size={12} aria-hidden="true" /><span className="entity-avatar-slot">{'scene' in item ? <SceneAvatar options={item.scene.options} ids={item.scene.memberIds} entities={state.entities} /> : <EntityAvatar entity={item} />}{pinned && <span className="entity-pin-badge" aria-hidden="true"><Pin size={8} className="entity-pin-mark" /></span>}</span><span className="truncate">{item.name}</span>{selectedGroupId !== item.id && entityBusy && <span className="activity-dot" role="status" aria-label="有会话正在生成" title="有会话正在生成" />}</button>
              {selectedGroupId === item.id && <button className="icon-button" aria-label="新建会话" title={`为「${item.name}」新建会话`} disabled={busy} onClick={startSession}><Plus size={14} aria-hidden="true" /></button>}
              {'scene' in item ? <NavigationActions kind="scene" name={item.name} busy={busy} deleteDisabled={busy || entityBusy}
                guide={guideItem}
                download={exportItem}
                edit={editItem}
                remove={deleteItem} /> : <NavigationActions kind="entity" name={item.name} pinned={pinned} busy={busy} deleteDisabled={busy || entityBusy}
                edit={editItem}
                download={exportItem}
                guide={guideItem}
                togglePin={() => send({ type: 'entity.pin', id: item.id, pinned: !pinned })}
                remove={deleteItem} />}
            </div>
            <div id={`entity-sessions-${item.id}`} className="session-list" hidden={!expandSessions}>{entitySessions.map((summary) => {
              const run = activeBySession.get(summary.id)
              const phase = run && (run.awaitingApproval ? 'approval' : phases[run.runId] ?? run.phase)
              return <div className={`session-row ${session?.id === summary.id ? 'selected' : ''}`} key={summary.id}
                onContextMenu={(event) => {
                  void openNativeContextMenu(event, [
                    { id: 'open', label: '打开会话' },
                    { id: 'rename', label: '重命名会话' },
                    { id: 'generate-title', label: '重新生成标题', disabled: requestedTitles.includes(summary.id) },
                    { type: 'separator' },
                    { id: 'delete', label: '删除会话', danger: true, disabled: busy || !!run },
                  ], {
                    open: () => { setEntityId(item.id); choose(summary.id) },
                    rename: () => setEditor({ kind: 'session-title', session: summary }),
                    'generate-title': () => void generateTitle(summary.id),
                    delete: () => setEditor({ kind: 'delete', target: { kind: 'session', session: summary } }),
                  }, { allowOnEditable: true })
                }}>
                <button className="session-link" title={summary.title} aria-description={phase && phaseLabels[phase]} aria-current={session?.id === summary.id ? 'page' : undefined} onClick={() => { setEntityId(item.id); choose(summary.id) }}>
                  {state.initialSessions.some(s => s.sourceId === summary.id) && <span className="ui-pill shrink-0" title="已保存独立起点，后续聊天不会自动分享">初始</span>}
                  <SessionTitleLabel title={summary.title} generating={state.generatingTitles.includes(summary.id)} />
                  {phase && <SessionRunIndicator phase={phase} />}
                </button>
                {state.generatingTitles.includes(summary.id) && <SessionTitleStatus />}
                <button type="button" className="icon-button navigation-rename" aria-label={`重命名会话${summary.title}`}
                  title={`重命名会话 · ${isMacPlatform() ? '⌘' : 'Ctrl'}＋点击重新生成标题`}
                  onClick={(event) => {
                    if (event.ctrlKey || event.metaKey) void generateTitle(summary.id)
                    else setEditor({ kind: 'session-title', session: summary })
                  }}><Pencil size={13} aria-hidden="true" /></button>
                <button className="icon-button navigation-delete" aria-label={`删除会话${summary.title}`} disabled={busy || !!run} onClick={() => {
                  setEditor({ kind: 'delete', target: { kind: 'session', session: summary } })
                }}><Trash2 size={13} /></button>
              </div>
            })}</div>
          </section>{divider}</Fragment>
        })}
        {!allEntities.length && <p className="hint mt-4">从预设创建后，指令与资料都可以继续增删和独立配置。</p>}
        {!!allEntities.length && !entries.length && <p className="hint mt-3 px-2">实体已收起，可在实体库中重新显示。</p>}
        {entries.length > 0 && visibleItems.length === 0 && <p className="hint mt-3 px-2">{state.scenes.length ? '没有匹配的实体、场景或会话。' : '没有匹配的实体或会话。'}<button type="button" className="text-button ml-1" onClick={() => setEntityQuery('')}>清空筛选</button></p>}
      </div>
    </div>
    <footer className="navigation-footer">
      <button type="button" aria-label="打开 ChatsuPi 向导" aria-current={session && !session.scene && session.entityId === state.guideEntityId ? 'page' : undefined} disabled={busy} className="navigation-action" onClick={() => void openGuide()}><Sparkles size={14} aria-hidden="true" />ChatsuPi 向导</button>
      <button className="navigation-action" aria-label="全局设置" title={`全局设置（${formatShortcut(['mod', ','])}）`} {...tooltipProps({ label: '全局设置', shortcut: formatShortcut(['mod', ',']), side: 'top' })} onClick={() => setEditor({ kind: 'global' })}><Settings2 size={14} aria-hidden="true" /><span>全局设置</span></button>
    </footer>
  </nav>
})
