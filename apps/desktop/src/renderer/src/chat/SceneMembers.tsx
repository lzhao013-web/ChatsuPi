import { useState, type ReactNode } from 'react'
import { ArrowUpRight, UserRoundPlus, X } from 'lucide-react'
import { sceneMember, type HistoryAccess, type Scene, type SceneOptions, type ChatState } from '@chatsupi/core/chat-contracts'
import { Button, IconButton } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { DragHandle, OrderActions, SettingsSection } from '../components/ui/settings'
import { reorderList, useListReorder } from '../components/ui/use-list-reorder'
import { EntityAvatar } from './Appearance'
import { availableMembers } from './entity-library'
import { memberSettings, type SettingsTarget } from './settings-targets'

export function HistoryChoice({ value, change }: { value: HistoryAccess; change: (v: HistoryAccess) => void }) {
  return <div><label>新加入成员可见历史<select value={value} onChange={e => change(e.target.value as HistoryAccess)}>
    <option value="all">全部参与上下文的公共消息</option><option value="present">仅在场期间的消息</option>
  </select></label>
    {value === 'present' && <p className="hint">只限制消息历史。公共背景、本场情况、共享记忆和公共状态仍对成员可见。</p>}
  </div>
}

export function useMemberFilter(state: ChatState, ids: string[], options?: SceneOptions) {
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState<string>()
  const originals = new Map(state.entities.map(entity => [entity.id, entity]))
  const groups = new Map<string, number>()
  const byGroup = (id: string) => options?.members?.[id]?.group ?? ''
  for (const id of ids) {
    const key = byGroup(id)
    groups.set(key, (groups.get(key) ?? 0) + 1)
  }
  const current = group !== undefined && groups.has(group) ? group : undefined
  const text = query.trim().toLowerCase()
  const filtered = ids.filter(id => {
    if (current !== undefined && byGroup(id) !== current) return false
    const item = state.entityLibrary[id], profile = options?.members?.[id]
    return !text || [originals.get(id)?.name, profile?.name, profile?.group, item?.folder, ...item?.tags ?? []].some(v => v?.toLowerCase().includes(text))
  })
  const controls = (ids.length >= 6 || query || groups.size > 1 || !groups.has('')) && <div className="scene-member-filters">
    <input type="search" aria-label="查找成员" placeholder="查找成员、分组、标签…" value={query} onChange={e => setQuery(e.target.value)} />
    {(groups.size > 1 || !groups.has('')) && <select aria-label="筛选成员分组" value={current === undefined ? 'all' : `group:${current}`} onChange={e => setGroup(e.target.value === 'all' ? undefined : e.target.value.slice(6))}>
      <option value="all">全部分组 · {ids.length}</option>
      {[...groups].map(([key, count]) => <option key={key} value={`group:${key}`}>{key || '未分组'} · {count}</option>)}
    </select>}
  </div>
  return { controls, filtered, originals, groups, filtering: !!text || current !== undefined }
}

type MemberList = { ids: string[]; change: (ids: string[]) => void }

function useMemberOrder({ ids, change }: MemberList, enabled: boolean) {
  const sortable = enabled && ids.length > 1
  const reorder = useListReorder({
    enabled: sortable,
    onReorder: (from, to, placement) => {
      const next = reorderList(ids, from, to, placement)
      if (next !== ids) change(next)
    },
  })
  const actions = (index: number, name: string) => sortable && <span className="order-actions-fallback">
    <OrderActions index={index} count={ids.length} name={name} keepFocus
      move={direction => change(reorderList(ids, index, index + direction, direction < 0 ? 'before' : 'after'))} />
  </span>
  return { sortable, rowProps: reorder.rowProps, actions }
}

export function SessionMembers({ state, scene, ids, change, modelId, open, disabled, children }: MemberList & {
  state: ChatState; scene: Scene; modelId: string; open: (target: SettingsTarget) => void; disabled: boolean; children: ReactNode
}) {
  const [adding, select] = useState<string[]>()
  const candidates = availableMembers(state, scene.id).map(entity => entity.id).filter(id => !ids.includes(id))
  const { filtered, originals, filtering, controls } = useMemberFilter(state, ids, scene.options)
  const order = useMemberOrder({ ids, change }, !disabled && !filtering)
  const invite = () => {
    if (!adding?.length) return
    change([...ids, ...adding])
    select(undefined)
  }
  return <SettingsSection title={`在场成员（${ids.length}）`} action={candidates.length > 0 &&
    <Button size="sm" variant="tinted" onClick={() => select([])}><UserRoundPlus size={14} />邀请成员</Button>}>
    <div>
      {ids.length > 0 && controls}
      {!ids.length && <p role="alert" className="error-box">至少需要一位在场成员。</p>}
      {ids.length > 0 && !filtered.length && <p className="hint">没有匹配的成员。</p>}
      {filtered.map(id => {
        const index = ids.indexOf(id), original = originals.get(id)
        const member = original && sceneMember(original, scene.options)
        const name = member?.name ?? '配置异常的实体'
        const target = memberSettings(state, scene, id)
        const permanent = target?.kind === 'scene-settings'
        const profile = scene.options?.members?.[id]
        const override = permanent && profile?.modelProfileId
        const model = state.global.models.find(item => item.id === (override || modelId))
        const label = `${override ? '场景指定' : '跟随会话'} · ${model?.name ?? (override || modelId ? '模型已移除' : '未选择模型')}`
        return <div key={id} className="scene-member-row session-member" {...(order.sortable && order.rowProps(index))}>
          {order.sortable && <DragHandle label={`拖动调整${name}的发言顺序`} />}
          <span className="hint tabular-nums">{index + 1}</span>
          {member && <EntityAvatar entity={member} />}
          <div className="session-member-profile">
            <div className="flex min-w-0 items-center gap-2">
              <strong className="truncate" title={name}>{name}</strong>
              {permanent ? <span className="hint truncate member-role" title={profile?.role}>{profile?.role}</span> : member && <span className="hint shrink-0">临时</span>}
            </div>
            {permanent ? <button className="text-button settings-manage-link" title={label} aria-label={`修改${name}的发言模型`} aria-description={label}
              onClick={() => open({ ...target, focus: 'model' })}><span className="truncate">{label}</span><ArrowUpRight size={13} /></button>
              : member && <span className="hint truncate" title={label}>{label}</span>}
          </div>
          {target && <button type="button" className="text-button shrink-0" aria-label={`${permanent ? '设置成员' : '编辑原实体'}：${name}`}
            onClick={() => open(target)}>{permanent ? <><span className="member-role">成员</span>设置</> : '原实体'}</button>}
          {order.actions(index, name)}
          <IconButton aria-label={`让${name}离场`} title="从本场移除" onClick={() => change(ids.filter(item => item !== id))}><X size={15} /></IconButton>
        </div>
      })}
    </div>
    {ids.length > 0 && <p className="hint">调整顺序只影响本场。单独指定的发言模型对整个场景生效。{ids.some(id => !scene.memberIds.includes(id)) && '临时成员跟随会话模型，加入场景默认阵容后才能单独指定。'}</p>}
    {children}
    {adding && <Dialog title="邀请成员" back={{ label: '返回成员与发言', action: () => select(undefined) }} onSave={invite}
      footer={<div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => select(undefined)}>取消</Button>
        <Button disabled={!adding.length} onClick={invite}>{adding.length ? `加入本场（${adding.length}）` : '加入本场'}</Button></div>}>
      <p className="hint mb-2">只加入这段会话，不改场景的默认阵容。</p>
      <SceneMembers state={state} candidates={candidates} options={scene.options} ids={adding} change={select} />
    </Dialog>}
  </SettingsSection>
}

export function SceneMembers({ state, sceneId, ids, change, requiredId, edit, candidates, options, assign, batch, setBatch }: MemberList & {
  batch?: string[]; setBatch?: (ids?: string[]) => void
  state: ChatState; sceneId?: string; candidates?: string[]; requiredId?: string
  edit?: (id: string) => void; options?: SceneOptions; assign?: (ids: string[], group: string) => void
}) {
  const [group, setGroup] = useState('')
  const chosen = new Map(ids.map((id, i) => [id, i]))
  const available = candidates ?? availableMembers(state, sceneId).map(e => e.id)
  const { filtered, originals, groups, controls, filtering } = useMemberFilter(state, batch ? ids : [...ids, ...available.filter(id => !chosen.has(id))], options)
  const selected = batch ?? ids
  const update = batch && setBatch ? setBatch : change
  const selectedIds = new Set(selected)
  const extra = filtered.filter(id => !selectedIds.has(id))
  const hidden = selectedIds.size - (filtered.length - extra.length)
  const order = useMemberOrder({ ids, change }, !batch && !filtering)
  return <div>
    {controls}
    <div className="scene-member-tools">
      {setBatch && ids.length > 0 && !batch && <button className="text-button" type="button" onClick={() => { setBatch([]); setGroup('') }}>批量分组</button>}
      {(filtering || batch) && extra.length > 0 && <button className="text-button" type="button" onClick={() => update([...selected, ...extra])}>{batch ? '选择' : '加入'}筛选结果（{extra.length}）</button>}
      {filtering && <span className="hint">已选 {selected.length} 人{hidden > 0 && `，其中 ${hidden} 人未显示`}</span>}
    </div>
    {batch && setBatch && assign && <div className="scene-member-tools">
      <input list="batch-member-groups" aria-label="目标分组" maxLength={60} value={group} onChange={e => setGroup(e.target.value)} placeholder="输入或选择组名，留空移出分组" />
      <datalist id="batch-member-groups">{[...groups.keys()].filter(Boolean).map(key => <option key={key} value={key} />)}</datalist>
      <button type="button" className="text-button" disabled={!batch.length} onClick={() => { assign(batch, group.trim()); setBatch(undefined) }}>应用到 {batch.length} 人</button>
      <button type="button" className="text-button" onClick={() => setBatch(undefined)}>取消分组操作</button>
    </div>}
    {!filtered.length && <p className="hint">没有匹配的成员。</p>}
    {filtered.map(id => {
      const original = originals.get(id), index = chosen.get(id) ?? -1
      const member = original && sceneMember(original, options)
      const label = member?.name ?? '配置异常的实体'
      const draggableRow = order.sortable && index >= 0
      return <div key={id} className="scene-member-row" {...(draggableRow && order.rowProps(index))}>
        {draggableRow && <DragHandle label={`按住拖动调整「${label}」的发言顺序`} />}
        <label>
        <input type="checkbox" aria-label={label} checked={selectedIds.has(id)} disabled={id === requiredId}
          onChange={event => update(event.target.checked ? [...selected, id] : selected.filter(item => item !== id))} />
        {member && <EntityAvatar entity={member} />}<span className="truncate">{label}</span>
        {options?.members?.[id]?.group && <small className="hint truncate">{options.members[id].group}</small>}
        {state.entityLibrary[id]?.sceneId && <small className="hint shrink-0">专属</small>}</label>
        {!batch && index >= 0 && member && edit && <button className="text-button" type="button" aria-label={`设置成员：${member.name}`} onClick={() => edit(id)}>设置</button>}
        {!batch && index >= 0 && <><span className="hint tabular-nums">{index + 1}</span>
          {order.actions(index, label)}</>}
      </div>
    })}
  </div>
}
