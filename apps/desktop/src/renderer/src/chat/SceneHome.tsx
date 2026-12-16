import { useState } from 'react'
import { ChevronRight, Plus, Settings2 } from 'lucide-react'
import { sceneMember, type ChatState, type Scene, type SessionChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { EntityAvatar, AssetImage } from './Appearance'
import { PortraitLayer } from './PortraitLayer'
import { sceneFields } from './SceneConfiguration'
import { useMemberFilter } from './SceneMembers'
import { sceneLabel } from './entity-library'

export function SceneHome({ state, scene, busy, error, open, settings, start, create, library }: {
  create: () => void; library: () => void
  state: ChatState; scene: Scene; busy: boolean; error: string | null; open: (id: string) => void; settings: () => void; start: (ids?: string[]) => void
}) {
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
  const sessions = state.sessions.filter(s => s.sceneId === scene.id).reverse().sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
  const { appearance, instances = [] } = scene.options ?? {}
  const values = state.sceneStatus?.[scene.id] ?? {}
  const panels = sceneFields(state, instances).filter(p => values[p.instanceId])
  return <section className="scene-home" aria-label="场景主页"><div className="scene-home-inner">
    {appearance?.cover && <AssetImage id={appearance.cover} alt="场景封面" className="scene-home-cover" />}
    <header><h2>{sceneLabel(scene, new Map(members.map(m => [m.id, m.name])))}</h2>
      <Button variant="secondary" disabled={busy} onClick={settings}><Settings2 size={15} />场景设置</Button>
    </header>
    {scene.background && <p className="scene-intro">{scene.background}</p>}
    {panels.map(({ instanceId, fields, name }) => {
      const visible = fields.filter(f => Object.hasOwn(values[instanceId], f.id))
      return !!visible.length && <dl key={instanceId} className="scene-data" aria-label={`公共状态 · ${name}`}>{visible.map(({ id, label }) => {
        const value = values[instanceId][id]
        return <div key={id}><dt>{panels.length > 1 && `${name} · `}{label}</dt><dd>{Array.isArray(value) ? value.join('、') : String(value)}</dd></div>
      })}</dl>
    })}
    <header><h3>成员 <small>{members.length}</small></h3>
      <div className="scene-member-tools">
        <button type="button" className="text-button" disabled={busy} onClick={library}>本场实体</button>
        <button type="button" className="text-button" disabled={busy} onClick={create}>新建专属实体</button>
      </div>
      <Button disabled={busy || !members.length || (filtering && !selected.length)} onClick={() => start(selected.length ? selected : undefined)}><Plus size={14} />{selected.length ? `与选中的 ${selected.length} 人开始` : '开始新会话'}</Button>
    </header>
    {controls}
    {(filtering || !!selected.length) && <div className="scene-member-tools">
      {filtering && <button type="button" className="text-button" disabled={!visible.length} onClick={() => pick(visible.map(m => m.id))}>仅选筛选结果（{visible.length}）</button>}
      {!!selected.length && <button type="button" className="text-button" onClick={() => pick([])}>清空选择</button>}
      {hidden > 0 && <span className="hint">另选了未显示的 {hidden} 人</span>}
    </div>}
    <div className="scene-roster">{displayed.map(m => <button key={m.id} aria-pressed={selected.includes(m.id)} onClick={() => pick(selected.includes(m.id) ? selected.filter(i => i !== m.id) : [...selected, m.id])}>
      <EntityAvatar entity={m} /><span className="truncate">{m.name}{(scene.options?.members?.[m.id]?.role || scene.options?.members?.[m.id]?.group) && <small className="truncate">{scene.options.members[m.id].role || scene.options.members[m.id].group}</small>}</span>
    </button>)}</div>
    {compact && <button className="text-button mb-2" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起名册' : `展开全部 ${visible.length} 位成员`}</button>}
    <p className="hint">{filtering ? '请点选成员，或仅选筛选结果开始讨论。' : '点选成员可单独开始讨论。不选择时使用默认阵容。'}</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <header><h3>最近会话 <small>{sessions.length}</small></h3></header>
    {!sessions.length && <p className="hint">这个场景还没有会话。</p>}
    {sessions.map(item => <button key={item.id} className="scene-history" onClick={() => open(item.id)}>
      <span className="truncate">{item.title}</span><small>{item.memberIds.length} 人</small><ChevronRight size={14} />
    </button>)}
  </div></section>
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
