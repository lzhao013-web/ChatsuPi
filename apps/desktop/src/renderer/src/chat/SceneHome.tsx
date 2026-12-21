import { useState } from 'react'
import { ArrowLeft, ArrowUpRight, ChevronRight, Layers3, Pencil, Plus, Search, Settings2 } from 'lucide-react'
import { sceneMember, type ChatState, type Entity, type Scene, type SessionChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { EntityAvatar, AssetImage } from './Appearance'
import { PortraitLayer } from './PortraitLayer'
import { sceneFields } from './SceneConfiguration'
import { SceneAvatar } from './SceneEditor'
import { useMemberFilter } from './SceneMembers'
import { SessionRow, type SessionActions } from './SessionRow'
import type { Editor } from './WorkspaceDialogs'
import { sceneLabel } from './entity-library'

interface HomeProps extends SessionActions {
  owner: Entity | Scene
  previous?: string
  error: string | null
  start: (ids?: string[]) => void
}

export function OwnerHome({ owner, previous, error, start, ...props }: HomeProps) {
  const { state, actions: { busy }, choose, setEditor } = props
  const [filter, setFilter] = useState('')
  const isScene = 'memberIds' in owner
  const scene = isScene ? owner : undefined
  const label = isScene ? '场景' : '实体'
  const name = isScene ? sceneLabel(owner, new Map(state.entities.map(e => [e.id, e.name]))) : owner.name
  const settings = isScene ? { kind: 'scene-settings', scene: owner } as const : { kind: 'entity', entity: owner } as const
  const config = isScene ? owner.options : owner
  const cover = config?.appearance?.cover
  const instances = config?.instances ?? []
  const exclusive = !isScene && state.entityLibrary[owner.id]?.sceneId
  const sessions = state.sessions.filter(item => item.sceneId === owner.id).sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
  const visible = sessions.filter(item => item.title.toLowerCase().includes(filter.trim().toLowerCase()))
  const last = state.sessions.find(item => item.id === previous)
  return <section className="scene-home" aria-label={`${label}主页`}><div className="scene-home-inner">
    <header>
      {last && <button type="button" className="text-button flex min-w-0 items-center gap-2" onClick={() => choose(last.id)}><ArrowLeft size={14} /><span className="truncate">返回 {last.title}</span></button>}
      <Button variant="quiet" className="ml-auto" disabled={busy} onClick={() => setEditor(settings)}><Settings2 size={15} />{label}设置</Button>
    </header>
    {cover && <AssetImage id={cover} alt={`${label}封面`} className="scene-home-cover" />}
    <header>
      <button type="button" className="owner-heading" disabled={busy} title={`编辑${label}资料`} onClick={() => setEditor({ ...settings, page: 'basic' })}>
        {isScene ? <SceneAvatar ids={owner.memberIds} options={owner.options} entities={state.entities} /> : <EntityAvatar entity={owner} />}
        <div><small>{label}主页</small><h2>{name}</h2></div>
      </button>
      {exclusive ? <span className="hint">场景专属实体，不能新建单聊</span> : <Button disabled={busy} onClick={() => start()}><Plus size={14} />开始新会话</Button>}
    </header>
    {scene && <SceneIntroduction scene={scene} state={state} setEditor={setEditor} />}
    {error && <p role="alert" className="error-box">{error}</p>}
    <header><h3>会话 <small>{sessions.length}</small></h3>
      {!!sessions.length && <label className="ui-search"><Search size={14} /><input type="search" aria-label="查找会话" placeholder="查找会话" value={filter} onChange={e => setFilter(e.target.value)} /></label>}
    </header>
    {!visible.length && <p className="hint">{sessions.length ? '没有匹配的会话。' : `这个${label}还没有会话。`}</p>}
    {visible.map(summary => <SessionRow key={summary.id} {...props} summary={summary} detailed />)}
    {scene && <SceneRoster {...{ state, scene, setEditor, busy, start }} />}
    <header><h3>{scene ? '共享模块' : '实体模块'} <small>{instances.length}</small></h3>
      <button className="text-button" disabled={busy} onClick={() => setEditor({ ...settings, page: 'modules' })}>模块装配</button>
    </header>
    {instances.map(({ name, enabled, instanceId }) => <button key={instanceId} type="button" className="scene-history" onClick={() => setEditor({ ...settings, page: 'modules', instanceId })}>
      <Layers3 size={15} /><span className="truncate">{name}</span><small>{enabled ? '默认启用' : '默认停用'}</small><ArrowUpRight size={14} />
    </button>)}
  </div></section>
}

type SceneProps = { scene: Scene; state: ChatState; setEditor: (editor: Editor) => void }

function SceneIntroduction({ scene, state, setEditor }: SceneProps) {
  const instances = scene.options?.instances ?? []
  const values = state.sceneStatus?.[scene.id] ?? {}
  const panels = sceneFields(state, instances).filter(p => values[p.instanceId])
  return <>
    <p className="scene-intro">{scene.background} <button type="button" className="text-button" aria-label="编辑公共背景" onClick={() => setEditor({ kind: 'scene-settings', scene, focus: 'background' })}><Pencil size={14} />{!scene.background && '添加公共背景'}</button></p>
    {panels.map(({ instanceId, fields, name }) => {
      const visible = fields.filter(f => Object.hasOwn(values[instanceId], f.id))
      return !!visible.length && <dl key={instanceId} className="scene-data" aria-label={`公共状态 · ${name}`}>{visible.map(({ id, label }) => {
        const value = values[instanceId][id]
        return <div key={id}><dt>{panels.length > 1 && `${name} · `}{label}</dt><dd>{Array.isArray(value) ? value.join('、') : String(value)}</dd></div>
      })}</dl>
    })}
  </>
}

function SceneRoster({ scene, state, setEditor, busy, start }: SceneProps & Pick<HomeProps, 'start'> & { busy: boolean }) {
  const [selecting, setSelecting] = useState(false)
  const [picked, pick] = useState<string[]>([])
  const [expanded, setExpanded] = useState(false)
  const { filtered, originals, controls, filtering } = useMemberFilter(state, scene.memberIds, scene.options)
  const members = scene.memberIds.flatMap(id => {
    const entity = originals.get(id)
    return entity ? [sceneMember(entity, scene.options)] : []
  })
  const selected = picked.filter(id => scene.memberIds.includes(id))
  const matches = new Set(filtered)
  const visible = members.filter(member => matches.has(member.id))
  const compact = !filtering && visible.length > 12
  const displayed = compact && !expanded ? visible.slice(0, 12) : visible
  const hidden = selected.length - displayed.filter(m => selected.includes(m.id)).length
  return <>
    <header><h3>场景成员 <small>{members.length}</small></h3>
      <div className="scene-member-tools">
        <button type="button" className="text-button" disabled={busy} onClick={() => setEditor({ kind: 'scene-settings', scene, page: 'roster' })}>调整默认阵容</button>
        <button type="button" className="text-button" disabled={busy} onClick={() => setEditor({ kind: 'library', sceneId: scene.id })}>本场实体</button>
        <button type="button" className="text-button" disabled={busy} onClick={() => setEditor({ kind: 'create', scene })}>新建专属实体</button>
        <Button variant="secondary" size="sm" onClick={() => { setSelecting(!selecting); pick([]) }}>{selecting ? '取消选择' : '选人开聊'}</Button>
        {selecting && <Button disabled={busy || !selected.length} onClick={() => start(selected)}>与选中的 {selected.length} 人开始</Button>}
      </div>
    </header>
    {controls}
    {selecting && (filtering || !!selected.length) && <div className="scene-member-tools">
      {filtering && <button type="button" className="text-button" disabled={!visible.length} onClick={() => pick(visible.map(m => m.id))}>仅选筛选结果（{visible.length}）</button>}
      {!!selected.length && <button type="button" className="text-button" onClick={() => pick([])}>清空选择</button>}
      {hidden > 0 && <span className="hint">另选了未显示的 {hidden} 人</span>}
    </div>}
    <div className="scene-roster">{displayed.map(m => {
      const profile = scene.options?.members?.[m.id]
      const model = state.global.models.find(item => item.id === profile?.modelProfileId)
      return <button key={m.id} aria-pressed={selecting ? selected.includes(m.id) : undefined} onClick={() => {
        if (selecting) pick(selected.includes(m.id) ? selected.filter(i => i !== m.id) : [...selected, m.id])
        else setEditor({ kind: 'scene-settings', scene, memberId: m.id })
      }}>
        <EntityAvatar entity={m} /><span className="truncate">{m.name}<small className="truncate">{profile?.role || profile?.group || model?.name || '跟随会话模型'}</small></span>
        {!selecting && <ChevronRight className="ml-auto shrink-0" size={14} />}
      </button>
    })}</div>
    {compact && <button className="text-button mb-2" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起名册' : `展开全部 ${visible.length} 位成员`}</button>}
  </>
}

export function SceneStage({ state, speaking }: { state: SessionChatState; speaking?: string }) {
  const { scene, messages } = state.session
  const mode = scene?.options?.stage
  if (!scene || !mode || mode === 'off') return null
  const focus = speaking ?? messages.findLast(m => m.speaker && m.status === 'complete' && scene.memberIds.includes(m.speaker.id))?.speaker?.id ?? scene.memberIds[0]
  const cast = scene.memberIds.flatMap(id => {
    const member = state.memberViews?.[id]
    const image = member?.look?.portrait?.$image ?? member?.entity?.appearance?.portrait
    return image && (mode !== 'focus' || id === focus) ? [{ id, image, motion: member?.look?.motion }] : []
  })
  if (!cast.length) return null
  return <>{(['left', 'right'] as const).map(side => {
    const group = cast.filter((_, n) => (mode === 'focus' || n % 2 ? 'right' : 'left') === side)
    if (!group.length) return null
    return <div key={side} aria-hidden="true" className="scene-wing" data-side={side}>{group.map(({ id, image, motion }) =>
      <PortraitLayer key={id} id={image} motion={motion} layout={{ mode: 'pinned', side, width: 100, opacity: id === focus ? 100 : 65 }} />)}</div>
  })}</>
}
