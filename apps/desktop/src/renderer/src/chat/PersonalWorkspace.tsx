import { ArrowRight, BookOpen, ChevronRight, FileInput, GraduationCap, Plus, Sparkles, UsersRound } from 'lucide-react'
import type { ChatState, Entity, SessionSummary } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { EntityAvatar, imageUrl } from './Appearance'
import { SceneAvatar } from './SceneEditor'
import { availableMembers, sidebarEntities } from './entity-library'
import type { NavigationItem } from './WorkspaceNavigation'
import type { CreateSource } from './CreateEditor'
import { isPracticeEntity } from './practice-guide'

type Group = Exclude<NavigationItem, { issue: string }>
interface HomeSession { session: SessionSummary; group: Group }

export function resolvePersonalWorkspace(state: ChatState, items: NavigationItem[]) {
  const groups = new Map(items.filter((item): item is Group => !('issue' in item)).map(item => [item.id, item]))
  const practiceIds = new Set(state.entities.filter(isPracticeEntity).map(entity => entity.id))
  const personal = (id: string) => id !== state.guideEntityId && !practiceIds.has(id)
  const sidebar = sidebarEntities(state)
  const sessions: HomeSession[] = []
  for (const session of state.sessions) {
    const group = groups.get(session.sceneId)
    if (!group || (session.kind === 'direct' && !sidebar.has(group.id)) || !personal(group.id) || !session.memberIds.every(id => groups.has(id))) continue
    sessions.push({ session, group })
  }
  if (!sessions.length) return null
  // 没有访问记录的会话按创建顺序从新到旧排列，不推测访问时间。
  sessions.reverse().sort((a, b) => (b.session.lastOpenedAt ?? 0) - (a.session.lastOpenedAt ?? 0))
  const shortcuts = new Map<string, Entity>()
  const add = (id: string) => {
    const entity = groups.get(id)
    if (entity && !('scene' in entity) && personal(id) && sidebar.has(id) && shortcuts.size < 4) shortcuts.set(id, entity)
  }
  state.pinnedEntityIds.forEach(add)
  for (const { session } of sessions) {
    if (shortcuts.size === 4) break
    session.memberIds.forEach(add)
  }
  return { latest: sessions[0], recent: sessions.slice(1, 5), shortcuts: [...shortcuts.values()] }
}

function VisitTime({ timestamp }: { timestamp: number }) {
  const date = new Date(timestamp)
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const day = date.toDateString() === today.toDateString() ? '今天' : date.toDateString() === yesterday.toDateString() ? '昨天' : null
  const label = day ? `${day} ${date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
    : date.toLocaleDateString('zh-CN', { year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric', month: 'short', day: 'numeric' })
  return <time dateTime={date.toISOString()} title={`上次打开：${date.toLocaleString('zh-CN')}`}>{label}</time>
}

export function PersonalWorkspace({ home, state, busy, modelAlert, open, start, create, newScene, guide, practice, showGuide }: {
  home: NonNullable<ReturnType<typeof resolvePersonalWorkspace>>
  state: ChatState
  busy: boolean
  modelAlert: React.ReactNode
  open: (id: string) => void
  start: (entity: Entity) => void
  create: (source?: CreateSource) => void
  newScene: () => void
  guide: () => void
  practice: () => void
  showGuide: () => void
}) {
  const { latest: { session, group }, recent, shortcuts } = home
  const background = 'scene' in group ? null : group.appearance?.background
  const avatar = (item: HomeSession) => 'scene' in item.group
    ? <SceneAvatar ids={item.session.memberIds} entities={state.entities} /> : <EntityAvatar entity={item.group} />
  const activity = (id: string) => {
    const run = state.active.find(item => item.sessionId === id)
    if (run) return <span className={`ui-pill ${run.awaitingApproval ? 'is-warning' : ''}`}>{run.awaitingApproval ? '等待授权' : '生成中'}</span>
  }
  return <div className="personal-home">
    <header className="home-header">
      <h2>我的工作空间</h2>
      <div className="home-actions">
        <Button type="button" variant="quiet" disabled={busy} onClick={() => create({ kind: 'file' })}><FileInput size={15} />从文件导入</Button>
        <Button type="button" variant="secondary" className="home-create" disabled={busy} onClick={() => create()}><Plus size={15} />新建实体</Button>
      </div>
    </header>
    {modelAlert}
    <section className="home-resume" aria-label="继续上次对话">
      {background ? <div className="home-resume-image" style={{ backgroundImage: `url("${imageUrl(background)}")` }} />
        : <span aria-hidden="true" className="home-monogram">{Array.from(group.name)[0]}</span>}
      <div className="home-resume-meta">
        {avatar(home.latest)}<span className="truncate" title={group.name}>{group.name}</span>
        {session.lastOpenedAt === null ? <span className="home-created">最近创建</span> : <VisitTime timestamp={session.lastOpenedAt} />}
        {activity(session.id)}
      </div>
      <h3 id="home-resume-title" title={session.title}>{session.title}</h3>
      <Button type="button" aria-describedby="home-resume-title" disabled={busy} onClick={() => open(session.id)}>继续对话<ArrowRight size={15} /></Button>
    </section>
    {recent.length > 0 && <section className="home-section" aria-label="最近会话">
      <h3>最近会话</h3>
      <div className="home-recent">
        {recent.map(item => <button key={item.session.id} type="button" disabled={busy} onClick={() => open(item.session.id)}
          title={`${item.group.name} / ${item.session.title}`}>
          {avatar(item)}
          <span className="home-subject"><span className="truncate">{item.session.title}</span>{activity(item.session.id)}</span>
          <span className="home-group truncate">{item.group.name}</span>
          {item.session.lastOpenedAt === null ? <ChevronRight size={15} aria-hidden="true" /> : <VisitTime timestamp={item.session.lastOpenedAt} />}
        </button>)}
      </div>
    </section>}
    {shortcuts.length > 0 && <section className="home-section" aria-label="发起新对话">
      <div className="home-header">
        <h3>发起新对话</h3>
        {availableMembers(state).length > 1 && <button type="button" className="home-link" disabled={busy} onClick={newScene}><UsersRound size={15} />多人会话</button>}
      </div>
      <div className="home-shortcuts">
        {shortcuts.map(entity => <button type="button" key={entity.id} disabled={busy} aria-label={`为「${entity.name}」新建会话`}
          title={`为「${entity.name}」新建会话`} onClick={() => start(entity)}>
          <EntityAvatar entity={entity} /><span className="truncate">{entity.name}</span><Plus size={15} />
        </button>)}
      </div>
    </section>}
    <footer className="home-footer-head">
      <button type="button" className="home-guide-link" aria-label="问问 ChatsuPi 向导" title="AI 向导需要模型，操作练习无需模型" disabled={busy} onClick={guide}><Sparkles size={15} />问问 AI 向导</button>
      <div className="home-actions">
        <button type="button" className="home-link" disabled={busy} onClick={practice}><GraduationCap size={16} />操作练习</button>
        <button type="button" className="home-link" onClick={showGuide}><BookOpen size={15} />入门指引</button>
      </div>
    </footer>
  </div>
}
