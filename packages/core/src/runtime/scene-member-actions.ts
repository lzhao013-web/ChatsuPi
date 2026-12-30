import { isDeepStrictEqual } from 'node:util'
import type { EntityManagement } from './entity-management'
import { speechPresetBindings, speechVoiceBindings } from '../contracts/speech'
import { memberProfileSchema, sceneMember, type Entity, type HistoryAccess, type MemberProfile, type Scene, type SessionSummary } from '../contracts/chat'
import { sameIds } from '../contracts/configuration-impact'
import { ToolError, type ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'
import { validateSceneOptions } from './scene-configuration'
import type { Scenes } from './scenes'
import type { SessionTitles } from './session-titles'

// 来源由本次运行绑定，不从工具参数读取。完整版也只能对场景会话执行邀请。
export type MemberScope = { sessionId: string; sceneId: string; inviteScope: 'roster' | 'general' }
export type MemberSource = MemberScope | { sessionId: string; inviteScope: 'all' }
type Action = { kind: 'invite'; history?: HistoryAccess } | { kind: 'leave' }
type Step = { ids: string[]; history?: HistoryAccess; situation?: string }
type SessionEdit = { title?: string; situation?: string; memberIds?: string[] }
interface Draft {
  scene: Scene
  originalIds: string[]
  originalTitle: string
  title?: string
  situation?: string
  ids: string[]
  steps: Step[]
  globalRevision?: number
  originals: Map<string, Entity>
  deletions: Set<string>
  profiles: Map<string, MemberProfile>
  entities: Map<string, number>
}
const changed = () => new ToolError('场景、会话或成员已变化，请重新核对。', { code: 'version_conflict' })

/** 仅保存本次发言已批准的变更。本轮后续工具能看到待生效的成员，不改变冻结的发言视角。 */
export class SceneMemberActions {
  private readonly pending = new Map<string, Draft>()
  constructor(private readonly store: ChatStore, private readonly scenes: Scenes, private readonly entities: EntityManagement, private readonly registry: ModuleRegistry,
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
    return this.pending.get(row.id) ?? { scene, originalIds: row.memberIds, originalTitle: row.title, ids: row.memberIds, steps: [], originals: new Map(), deletions: new Set(), profiles: new Map(), entities: new Map() }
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
    const members = [...ids].map(id => ({ id, name: draft?.profiles.get(id)?.name ?? scene.options?.members?.[id]?.name ?? draft?.originals.get(id)?.name ?? this.store.configs.readEntity(id).name }))
    return { scene: scene.name, currentSessionId: source.sessionId, members, sessions }
  }

  list(source: MemberScope, includeExclusive = false) {
    const scene = this.store.scenes.group(source.sceneId)
    const sessions = this.summaries(source)
    const draft = this.pending.get(source.sessionId)
    const library = this.store.library.entries()
    const roster = new Set(scene.memberIds)
    const ids = new Set(roster)
    if (includeExclusive) for (const id of Object.keys(library)) if (library[id].sceneId === scene.id) ids.add(id)
    const candidates = [...ids].map(id => draft?.originals.get(id) ?? this.store.configs.readEntity(id))
    if (source.inviteScope === 'general') {
      candidates.push(...this.store.entityCatalog().entities.filter(e => !roster.has(e.id) && !library[e.id]?.sceneId))
    }
    const members = candidates.map(({ id, name }) => {
      const profile = draft?.profiles.get(id) ?? scene.options?.members?.[id]
      return { id, name: profile?.name ?? name, role: profile?.role, inRoster: roster.has(id), exclusive: library[id]?.sceneId === scene.id, pendingDeletion: draft?.deletions.has(id) }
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
    if (this.pending.get(source.sessionId)?.deletions.has(entityId)) throw new ToolError('该实体已安排删除。')
    const present = draft.ids.includes(entityId)
    if (action.kind === 'invite' ? present : !present) throw new ToolError(present ? '该成员已在场，无需重复邀请。' : '该成员不在本场。')
    if (action.kind === 'leave' && draft.ids.length === 1) throw new ToolError('会话至少保留一位成员。')
    const resolve = () => action.kind === 'invite' ? this.member(scene, entityId, source.inviteScope) : this.store.entity(entityId)
    const entity = resolve(), name = draft.profiles.get(entityId)?.name ?? sceneMember(entity, scene.options).name
    const history = action.kind === 'invite' ? action.history ?? scene.options?.history ?? 'all' : undefined
    const ids = action.kind === 'invite' ? [...draft.ids, entityId] : draft.ids.filter(i => i !== entityId)
    const step: Step = { ids, history }
    const effect = history ? `新成员可见历史：${history === 'all' ? '全部参与上下文的公共消息' : '仅在场期间的消息'}。公共背景、记忆和状态仍可见。`
      : '离场会撤销该成员在本会话的工具授权。'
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

  private editable(source: MemberScope, entityId: string) {
    const { row, scene, check } = this.sessionTarget(source, source.sessionId)
    const draft = this.draft(row, scene)
    const exclusive = this.store.library.entries()[entityId]?.sceneId === scene.id
    const entity = this.member(scene, entityId, exclusive ? 'all' : 'roster')
    if (draft.deletions.has(entityId)) throw new ToolError('该专属实体已安排删除。')
    const original = draft.originals.get(entityId) ?? entity
    if (entity.revision !== original.revision) throw changed()
    const profile = draft.profiles.get(entityId) ?? scene.options?.members?.[entityId] ?? {}
    const global = this.store.configs.global()
    const ensure = () => {
      check()
      if (draft.globalRevision !== undefined && draft.globalRevision !== global.revision) throw changed()
      if (this.store.configs.global().revision !== global.revision || this.store.historicalEntity(entityId)?.revision !== entity.revision ||
          exclusive !== (this.store.library.entries()[entityId]?.sceneId === scene.id) || draft.deletions.has(entityId)) throw changed()
      for (const other of this.store.scenes.sessionIds(scene.id)) this.checkOtherSession(row.id, other)
    }
    return { row, scene, draft, exclusive, original, profile, global, ensure }
  }

  inspectMember(source: MemberScope, entityId: string) {
    const { exclusive, original, profile, global } = this.editable(source, entityId)
    const member = sceneMember(original, { members: { [entityId]: profile } })
    const linked = member.instances.flatMap(instance => {
      const id = this.registry.characterProfileId(instance)
      const binding = id && global.characterProfiles?.find(item => item.id === id)
      return binding ? [{ instanceId: instance.instanceId, config: binding.config }] : []
    })
    return { exclusive, member, linked, overrides: Object.keys(profile), role: profile.role, group: profile.group,
      modelProfileId: profile.modelProfileId, ...(exclusive && { original }) }
  }

  memberCatalog(source: MemberScope) {
    this.target(source, source.sessionId)
    const models = this.store.configs.global().models.map(({ id, name }) => ({ id, name }))
    return { models, modules: this.registry.list().filter(m => m.scenePolicy !== 'only') }
  }

  prepareProfile(source: MemberScope, entityId: string,
    edit: (member: Entity, before: MemberProfile) => { profile: MemberProfile; summary: string },
    target: 'scene' | 'entity' | 'auto' = 'scene') {
    const { row, scene, draft, exclusive, original, profile, global, ensure } = this.editable(source, entityId)
    const direct = target === 'entity' || (target === 'auto' && exclusive)
    if (direct && !exclusive) throw new ToolError('通用实体只允许修改本场景覆盖，不能修改原实体。')
    if (!direct && !scene.memberIds.includes(entityId)) throw new ToolError('只有名册成员可以设置本场景覆盖。')
    ensure()
    const before: MemberProfile = direct ? { name: original.name, instances: original.instances, replyDisplayMode: original.replyDisplayMode,
      avatar: original.appearance?.avatar, portrait: original.appearance?.portrait, background: original.appearance?.background,
      imageLibrary: original.imageLibrary } : profile
    const change = edit(original, before)
    const next = memberProfileSchema.parse(change.profile)
    for (const key of Object.keys(next) as (keyof MemberProfile)[]) if (next[key] === undefined) delete next[key]
    if (direct && (next.role !== undefined || next.group !== undefined || next.modelProfileId !== undefined)) throw new ToolError('身份、分组和发言模型只适用于场景覆盖。')
    const registry = this.registry.forGlobal(global)
    if (!direct) {
      const options = { ...scene.options, members: { ...scene.options?.members, [entityId]: next } }
      validateSceneOptions(registry, { memberIds: scene.memberIds, options }, global)
    } else if (next.instances) registry.validate(next.instances)
    const removed = before.instances?.filter(i => !next.instances?.some(n => n.instanceId === i.instanceId)) ?? []
    if (removed.length && direct && this.store.sessions().some(s => s.sceneId !== scene.id && s.contextOwnerIds.includes(entityId))) {
      throw new ToolError('卸载会影响本场景以外的会话，请在实体设置中操作。')
    }
    if (next.instances && !isDeepStrictEqual(before.instances, next.instances)) {
      const voices = new Set(global.voiceLibrary?.map(v => v.id))
      if (speechPresetBindings(next.instances).some(id => !global.speechPresets?.some(p => p.id === id))) throw new ToolError('成员引用的语音预设不存在。')
      if (speechVoiceBindings(next.instances, '').some(v => !voices.has(v.voiceId))) throw new ToolError('成员引用的音色不存在。')
      for (const i of next.instances) {
        const previous = before.instances?.find(old => old.instanceId === i.instanceId)
        if (previous && registry.tableConfig(previous)?.scope !== registry.tableConfig(i)?.scope) throw new ToolError('既有数据表不能改变保存范围。')
        if (previous && registry.memoryConfig(previous)?.scope !== registry.memoryConfig(i)?.scope) throw new ToolError('既有记忆本不能改变作用域。')
      }
    }
    const text = [`场景「${scene.name}」 · 成员「${profile.name ?? original.name}」（${entityId}）`, change.summary,
      direct ? '发言结束后修改本场景专属实体原件。已有场景覆盖仍优先。新增模块不会自动纳入已有会话。' : '发言结束后影响本场景的所有会话，不改原实体。',
      ...(!before.instances && next.instances ? ['将复制成员装配并停止跟随原实体。不复制动态记忆、数据表记录和授权，撤销原有成员授权。'] : []),
      ...(removed.length ? [`移除模块「${removed.map(i => i.name).join('、')}」及相关会话覆盖、记忆、数据表记录和授权。`] : [])].join('\n')
    const pending = draft.profiles.get(entityId), staged = draft.originals.get(entityId)
    return { text, apply: () => {
      ensure()
      if (draft.profiles.get(entityId) !== pending || draft.originals.get(entityId) !== staged) throw changed()
      this.stage(row.id, draft, original)
      draft.globalRevision = global.revision
      if (!direct) draft.profiles.set(entityId, next)
      else {
        const { name, instances, imageLibrary, replyDisplayMode, avatar, portrait, background } = next
        const appearance = avatar !== before.avatar || portrait !== before.portrait || background !== before.background
          ? { cover: null, ...original.appearance, avatar: avatar ?? null, portrait, background } : original.appearance
        draft.originals.set(entityId, { ...original, name: name ?? original.name, instances: instances ?? original.instances,
          imageLibrary, replyDisplayMode, appearance })
      }
    } }
  }

  prepareCopy(source: MemberScope, entityId: string, name: string, omitModules: readonly string[]) {
    const { scene, original, profile, ensure } = this.editable(source, entityId)
    const member = sceneMember(original, { members: { [entityId]: profile } })
    const instances = member.instances.filter(i => !omitModules.includes(i.moduleId))
    const text = [`从「${member.name}」（${entityId}）复制到「${scene.name}」，新专属实体：${name}。`,
      `复制本场生效的图片和模块：${instances.map(i => i.name).join('、') || '无'}。`,
      '不复制管理工具、聊天记录、动态记忆或授权。加入默认名册，不进入已有会话。'].join('\n')
    return { text, apply: () => {
      ensure()
      return this.entities.copySceneMember({ ...member, instances }, name, { sceneId: scene.id, revision: scene.revision }, source.sessionId)
    } }
  }

  prepareDeleteMember(source: MemberScope, entityId: string) {
    const { scene, draft, exclusive, original, ensure } = this.editable(source, entityId)
    if (!exclusive) throw new ToolError('不能删除通用实体。')
    const check = () => {
      ensure()
      if (!scene.memberIds.some(id => id !== entityId && !draft.deletions.has(id))) throw new ToolError('场景名册至少保留一位成员。')
      if (draft.ids.includes(entityId) || this.store.sessions().some(s => s.id !== source.sessionId && s.memberIds.includes(entityId))) {
        throw new ToolError('请先让该成员从所有会话离场。不能连带删除其他会话。')
      }
      if (this.store.initial.summaries(entityId).length) throw new ToolError('该实体仍有初始会话，请先处理。')
    }
    check()
    const text = `删除场景「${scene.name}」专属实体「${original.name}」（${entityId}）及其场景覆盖、配置和记忆，无法撤销。不删除场景会话。`
    return { text, apply: () => {
      check()
      this.stage(source.sessionId, draft, original)
      draft.deletions.add(entityId)
      draft.originals.delete(entityId)
      draft.profiles.delete(entityId)
    } }
  }

  private applyStep(id: string, step: Step, staged?: ReadonlyMap<string, Entity>) {
    const session = this.store.session(id)
    this.scenes.members(session, step.ids, this.store.configs.global(), step.situation, step.history, staged)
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
      const global = this.store.configs.global()
      if (draft.globalRevision !== undefined && draft.globalRevision !== global.revision) throw changed()
      if (draft.originals.size) for (const other of this.store.scenes.sessionIds(scene.id)) this.checkOtherSession(id, other)
      if (draft.deletions.size) {
        const owners = this.store.library.entries()
        for (const member of draft.deletions) if (owners[member]?.sceneId !== scene.id) throw changed()
      }
      if (draft.profiles.size || draft.deletions.size) {
        const members = { ...scene.options?.members, ...Object.fromEntries(draft.profiles) }
        for (const member of draft.deletions) delete members[member]
        const memberIds = scene.memberIds.filter(mid => !draft.deletions.has(mid))
        this.scenes.save({ ...scene, memberIds, type: 'scene.save', options: { ...scene.options, members } }, global, other => this.checkOtherSession(id, other))
      }
      for (const member of draft.originals.values()) this.entities.saveSceneMember(scene.id, id, member)
      for (const step of draft.steps) this.applyStep(id, step, draft.originals)
      for (const member of draft.deletions) {
        if (this.store.initial.summaries(member).length) throw changed()
        this.entities.command({ type: 'entity.delete', id: member, revision: draft.entities.get(member)!, confirmedSessionIds: [] }, global)
      }
      // 正文提交时用的是原阵容。只有正常轮转时，才按新阵容更新下一位。
      if (advancedBy && draft.ids.includes(advancedBy) && draft.steps.length) {
        this.store.scenes.advance(id, draft.ids[(draft.ids.indexOf(advancedBy) + 1) % draft.ids.length])
      }
      if (draft.title !== undefined) this.titles.rename(id, draft.title)
    })
  }
}
