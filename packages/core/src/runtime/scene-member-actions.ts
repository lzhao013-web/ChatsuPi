import { isDeepStrictEqual } from 'node:util'
import { sceneMember, type Entity, type HistoryAccess, type MemberProfile, type Scene, type SessionSummary } from '../contracts/chat'
import { sameIds } from '../contracts/configuration-impact'
import { ToolError, type ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'
import { validateSceneOptions } from './scene-configuration'
import type { Scenes } from './scenes'
import type { SessionTitles } from './session-titles'

// 来源由本次运行绑定，不从工具参数读取。完整版也只能对场景会话执行邀请。
type MemberScope = { sessionId: string; sceneId: string; inviteScope: 'roster' | 'general' }
export type MemberSource = MemberScope | { sessionId: string; inviteScope: 'all' }
type Action = { kind: 'invite'; history?: HistoryAccess } | { kind: 'leave' | 'speaker' }
type Step = { ids: string[]; history?: HistoryAccess; situation?: string } | { speakerId: string }
type SessionEdit = { title?: string; situation?: string; memberIds?: string[] }
interface Draft {
  scene: Scene
  originalIds: string[]
  originalTitle: string
  title?: string
  situation?: string
  ids: string[]
  steps: Step[]
  profiles: Map<string, MemberProfile>
  entities: Map<string, number>
}
const changed = () => new ToolError('场景、会话或成员已变化，请重新核对。', { code: 'version_conflict' })

/** 仅保存本次发言已批准的变更。本轮后续工具能看到待生效的成员，不改变冻结的发言视角。 */
export class SceneMemberActions {
  private readonly pending = new Map<string, Draft>()
  constructor(private readonly store: ChatStore, private readonly scenes: Scenes, private readonly registry: ModuleRegistry,
    private readonly active: (id: string) => boolean, private readonly titles: SessionTitles,
    private readonly deleteSession: (id: string, version: number) => void) {}

  private target(source: MemberSource, id: string) {
    const row = this.store.sessions().find(s => s.id === id && s.kind === 'group')
    if (!row || (source.inviteScope !== 'all' && row.sceneId !== source.sceneId)) throw new ToolError('请选择允许范围内的场景会话，不接受单聊。')
    if (source.sessionId !== id && this.active(id)) throw new ToolError('目标会话正在发言，请结束后再调整。', { code: 'unavailable' })
    return row
  }

  private sessionTarget(source: MemberSource, id: string) {
    const row = this.target(source, id), scene = this.store.scenes.group(row.sceneId)
    const check = () => {
      const latest = this.target(source, id)
      if (latest.version !== row.version || latest.title !== row.title || this.store.scenes.group(scene.id).revision !== scene.revision) throw changed()
    }
    return { row, scene, check }
  }

  private draft(row: SessionSummary, scene: Scene): Draft {
    return this.pending.get(row.id) ?? { scene, originalIds: row.memberIds, originalTitle: row.title, ids: row.memberIds, steps: [], profiles: new Map(), entities: new Map() }
  }

  private summaries(source: MemberScope) {
    const draft = this.pending.get(source.sessionId)
    return this.store.scenes.sessionSummaries(source.sceneId).map(s => s.id !== source.sessionId || !draft ? s : {
      ...s, title: draft.title ?? s.title, memberIds: draft.ids, situation: draft.situation ?? s.situation,
    })
  }

  listSessions(source: MemberScope) {
    const sessions = this.summaries(source), scene = this.store.scenes.group(source.sceneId)
    const draft = this.pending.get(source.sessionId)
    const ids = new Set(sessions.flatMap(s => s.memberIds))
    const members = [...ids].map(id => ({ id, name: draft?.profiles.get(id)?.name ?? scene.options?.members?.[id]?.name ?? this.store.configs.readEntity(id).name }))
    return { scene: scene.name, currentSessionId: source.sessionId, members, sessions }
  }

  list(source: MemberScope) {
    const scene = this.store.scenes.group(source.sceneId)
    const sessions = this.summaries(source)
    const draft = this.pending.get(source.sessionId)
    const roster = new Set(scene.memberIds)
    const candidates = scene.memberIds.map(id => this.store.configs.readEntity(id))
    if (source.inviteScope === 'general') {
      const library = this.store.library.entries()
      candidates.push(...this.store.entityCatalog().entities.filter(e => !roster.has(e.id) && !library[e.id]?.sceneId))
    }
    const members = candidates.map(({ id, name }) => {
      const profile = draft?.profiles.get(id) ?? scene.options?.members?.[id]
      return { id, name: profile?.name ?? name, role: profile?.role, inRoster: roster.has(id) }
    })
    return { scene: scene.name, currentSessionId: source.sessionId, members,
      sessions: sessions.map(({ id, title, memberIds }) => ({ id, title, memberIds })) }
  }

  private member(scene: Scene, entityId: string, scope: MemberSource['inviteScope']) {
    const owner = this.store.library.entries()[entityId]?.sceneId
    const allowed = scene.memberIds.includes(entityId) || scope === 'all' || (scope === 'general' && !owner)
    if (!allowed || (owner && owner !== scene.id)) throw new ToolError('该实体不在允许的名册范围内。')
    const entity = this.store.historicalEntity(entityId)
    if (!entity) throw new ToolError('找不到可用成员。', { code: 'target_not_found' })
    return entity
  }

  private stage(id: string, draft: Draft, entity?: Entity) {
    const previous = this.pending.get(id)
    if (previous && previous !== draft) throw changed()
    if (entity) {
      const revision = draft.entities.get(entity.id)
      if (revision !== undefined && revision !== entity.revision) throw changed()
      draft.entities.set(entity.id, entity.revision)
    }
    this.pending.set(id, draft)
  }

  prepareSession(source: MemberScope, id: string, { title, memberIds, situation }: SessionEdit) {
    const { row, scene, check } = this.sessionTarget(source, id)
    const current = source.sessionId === id, draft = this.draft(row, scene)
    const ids = draft.ids
    if (memberIds && !sameIds(ids, memberIds)) throw new ToolError('调整顺序必须列出全部在场成员且不重复。增减成员请另用邀请或离场工具。')
    const lines = [`场景「${scene.name}」 · 会话「${draft.title ?? row.title}」（${id}）`]
    if (title !== undefined) lines.push(`新标题：${title}`)
    if (memberIds) {
      lines.push('新的发言顺序：', ...memberIds.map(mid => `${draft.profiles.get(mid)?.name ?? scene.options?.members?.[mid]?.name ?? this.store.configs.readEntity(mid).name}（${mid}）`))
    }
    if (situation !== undefined) lines.push(`本场情况（所有在场成员可见）：\n${situation || '（清空）'}`)
    lines.push('不修改场景默认阵容或公共背景。', current ? '本次发言结束后生效。' : '批准后立即生效。')
    const step = memberIds || situation !== undefined ? { ids: memberIds ?? ids, situation } : undefined
    return { text: lines.join('\n'), apply: () => {
      check()
      if (!current) return this.store.transaction(() => {
        if (step) this.applyStep(id, step)
        if (title !== undefined) this.titles.rename(id, title)
      })
      if (draft.ids !== ids) throw changed()
      this.stage(id, draft)
      if (title !== undefined) draft.title = title
      if (situation !== undefined) draft.situation = situation
      if (step) { draft.ids = step.ids; draft.steps.push(step) }
    } }
  }

  prepareDelete(source: MemberScope, id: string) {
    if (source.sessionId === id) throw new ToolError('不能删除正在发言的当前会话。')
    const { row, scene, check } = this.sessionTarget(source, id)
    const text = [`场景「${scene.name}」 · 删除会话「${row.title}」（${id}）`,
      '会话内的消息、运行记录和请求快照将一并删除，无法撤销。', '保留成员、其他会话和已保存的初始会话。'].join('\n')
    return { text, apply: () => { check(); this.deleteSession(id, row.version) } }
  }

  prepare(source: MemberSource, id: string, entityId: string, action: Action) {
    const { row, scene, check } = this.sessionTarget(source, id)
    const current = source.sessionId === id
    const draft = this.draft(row, scene)
    const present = draft.ids.includes(entityId)
    if (action.kind === 'invite' ? present : !present) throw new ToolError(present ? '该成员已在场，无需重复邀请。' : '该成员不在本场。')
    if (action.kind === 'leave' && draft.ids.length === 1) throw new ToolError('会话至少保留一位成员。')
    const resolve = () => action.kind === 'invite' ? this.member(scene, entityId, source.inviteScope) : this.store.entity(entityId)
    const entity = resolve(), name = draft.profiles.get(entityId)?.name ?? sceneMember(entity, scene.options).name
    const history = action.kind === 'invite' ? action.history ?? scene.options?.history ?? 'all' : undefined
    const ids = action.kind === 'invite' ? [...draft.ids, entityId] : action.kind === 'leave' ? draft.ids.filter(i => i !== entityId) : draft.ids
    const step: Step = action.kind === 'speaker' ? { speakerId: entityId } : { ids, history }
    const effect = history ? `新成员可见历史：${history === 'all' ? '全部参与上下文的公共消息' : '仅在场期间的消息'}。公共背景、记忆和状态仍可见。`
      : action.kind === 'leave' ? '离场会撤销该成员在本会话的工具授权。' : '只指定下一位，不改变发言顺序。'
    const text = [`场景「${scene.name}」 · 会话「${draft.title ?? row.title}」（${id}）`, `成员「${name}」（${entityId}）`, effect,
      '不修改场景默认名册和本场情况。', current ? '本次发言结束后生效。' : '批准后立即生效。'].join('\n')
    const count = draft.steps.length
    return { text, apply: () => {
      check()
      if (resolve().revision !== entity.revision || draft.steps.length !== count) throw changed()
      if (!current) return this.applyStep(id, step)
      this.stage(id, draft, entity)
      draft.ids = ids
      draft.steps.push(step)
    } }
  }

  private checkOtherSession(id: string, other: string) {
    if (other !== id && this.active(other)) throw new ToolError('同场景其他会话正在发言，不能修改共享成员设置。')
  }

  prepareProfile(source: MemberScope, entityId: string, edit: (member: Entity, profile: MemberProfile) => { profile: MemberProfile; summary: string }) {
    const row = this.target(source, source.sessionId), scene = this.store.scenes.group(row.sceneId)
    const checkIdle = () => this.store.scenes.sessionIds(scene.id).forEach(other => this.checkOtherSession(row.id, other))
    checkIdle()
    const entity = this.member(scene, entityId, 'roster'), draft = this.draft(row, scene)
    const pending = draft.profiles.get(entityId)
    const before = pending ?? scene.options?.members?.[entityId] ?? {}
    const { profile, summary } = edit(entity, before)
    const global = this.store.configs.global()
    const options = { ...scene.options, members: { ...scene.options?.members, [entityId]: profile } }
    validateSceneOptions(this.registry.forGlobal(global), { memberIds: scene.memberIds, options }, global)
    const text = [`场景「${scene.name}」（${scene.id}） · 成员「${before.name ?? entity.name}」（${entityId}）`, summary,
      '发言结束后影响本场景的所有会话，不改原实体。', ...(!before.instances && profile.instances
        ? ['将复制成员装配并停止跟随原实体。不复制动态记忆和授权，撤销原有成员授权。'] : [])].join('\n')
    return { text, apply: () => {
      checkIdle()
      if (this.store.scenes.group(scene.id).revision !== scene.revision || this.member(scene, entityId, 'roster').revision !== entity.revision ||
          this.store.configs.global().revision !== global.revision || draft.profiles.get(entityId) !== pending) throw changed()
      this.stage(row.id, draft, entity)
      draft.profiles.set(entityId, profile)
    } }
  }

  private applyStep(id: string, step: Step) {
    const session = this.store.session(id)
    if ('speakerId' in step) this.scenes.chooseSpeaker(session, step.speakerId)
    else this.scenes.members(session, step.ids, this.store.configs.global(), step.situation, step.history)
  }

  finish(id: string, advancedBy?: string) {
    const draft = this.pending.get(id)
    if (!draft) return
    this.pending.delete(id)
    this.store.transaction(() => {
      const scene = this.store.scenes.group(draft.scene.id), session = this.store.session(id)
      // 同一发言可能又创建了专属实体，只允许默认名册末尾的追加。
      if (!isDeepStrictEqual(scene.options, draft.scene.options) || !draft.scene.memberIds.every((m, i) => m === scene.memberIds[i]) ||
          !isDeepStrictEqual(session.scene?.memberIds, draft.originalIds) || (draft.title !== undefined && session.title !== draft.originalTitle)) throw changed()
      for (const [member, revision] of draft.entities) if (this.store.historicalEntity(member)?.revision !== revision) throw changed()
      if (draft.profiles.size) {
        const members = { ...scene.options?.members, ...Object.fromEntries(draft.profiles) }
        this.scenes.save({ ...scene, type: 'scene.save', options: { ...scene.options, members } }, this.store.configs.global(), other => this.checkOtherSession(id, other))
      }
      for (const step of draft.steps) this.applyStep(id, step)
      // 正文提交时用的是原阵容。只有正常轮转且没有另行点名时，才按新阵容更新下一位。
      if (advancedBy && draft.ids.includes(advancedBy) && draft.steps.length && !draft.steps.some(s => 'speakerId' in s)) {
        this.store.scenes.advance(id, draft.ids[(draft.ids.indexOf(advancedBy) + 1) % draft.ids.length])
      }
      if (draft.title !== undefined) this.titles.rename(id, draft.title)
    })
  }
}
