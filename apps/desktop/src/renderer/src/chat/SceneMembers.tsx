import { useState } from 'react'
import { sceneMember, type HistoryAccess, type SceneOptions, type ChatState } from '@chatsupi/core/chat-contracts'
import { DragHandle, OrderActions } from '../components/ui/settings'
import { reorderList, useListReorder } from '../components/ui/use-list-reorder'
import { EntityAvatar } from './Appearance'
import { availableMembers } from './entity-library'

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

export function SceneMembers({ state, sceneId, ids, change, requiredId, edit, roster, options, assign, batch, setBatch }: {
  batch?: string[]; setBatch?: (ids?: string[]) => void
  state: ChatState; sceneId?: string; ids: string[]; change: (ids: string[]) => void; requiredId?: string
  edit?: (id: string) => void; roster?: string[]; options?: SceneOptions; assign?: (ids: string[], group: string) => void
}) {
  const [group, setGroup] = useState('')
  const chosen = new Map(ids.map((id, i) => [id, i]))
  const candidates = availableMembers(state, sceneId).map(e => e.id).filter(id => !chosen.has(id))
  const { filtered, originals, groups, controls, filtering } = useMemberFilter(state, batch ? ids : [...ids, ...candidates], options)
  const selected = batch ?? ids
  const update = batch && setBatch ? setBatch : change
  const selectedIds = new Set(selected)
  const extra = filtered.filter(id => !selectedIds.has(id))
  const hidden = selectedIds.size - (filtered.length - extra.length)
  const canDragReorder = !batch && !filtering && ids.length > 1
  const reorder = useListReorder({
    enabled: canDragReorder,
    onReorder: (from, to, placement) => {
      const next = reorderList(ids, from, to, placement)
      if (next !== ids) change(next)
    },
  })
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
      const draggableRow = canDragReorder && index >= 0
      const temporary = roster && !roster.includes(id)
      return <div key={id} className="scene-member-row" {...(draggableRow ? reorder.rowProps(index) : {})}>
        {draggableRow && <DragHandle label={`按住拖动调整「${label}」的发言顺序`} />}
        <label>
        <input type="checkbox" aria-label={label} checked={selectedIds.has(id)} disabled={id === requiredId}
          onChange={event => update(event.target.checked ? [...selected, id] : selected.filter(item => item !== id))} />
        {member && <EntityAvatar entity={member} />}<span className="truncate">{label}</span>
        {options?.members?.[id]?.group && <small className="hint truncate">{options.members[id].group}</small>}
        {state.entityLibrary[id]?.sceneId && <small className="hint shrink-0">专属</small>}</label>
        {!batch && index >= 0 && member && edit && <button className="text-button" type="button" aria-label={`${temporary ? '编辑原实体' : '设置成员'}：${member.name}`} onClick={() => edit(id)}>{temporary ? '原实体' : '设置'}</button>}
        {!batch && index >= 0 && <><span className="hint tabular-nums">{index + 1}</span>
          {!filtering && <span className="order-actions-fallback"><OrderActions index={index} count={ids.length} name={label} move={direction => {
            const next = [...ids]; [next[index], next[index + direction]] = [next[index + direction], next[index]]; change(next)
          }} /></span>}</>}
      </div>
    })}
  </div>
}
