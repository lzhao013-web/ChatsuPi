import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import type { ToolCall } from '@earendil-works/pi-ai'
import { createHarness } from '../../core/test-fixtures/chat-service'
import { assistant, responseStream } from '../../core/test-fixtures/pi'
import type { ConfigurationActions } from './configuration-tools'
import { character } from './character'
import { contextText } from './context-text'
import { sceneMemberManagement } from './scene-member-tools'

type Call = [name: string, args: ToolCall['arguments']]
async function room(config?: Record<string, unknown>, drawing?: string) {
  const { service, registry, setStream, sessionId: direct, events } = await createHarness()
  registry.register(character)
  registry.register(contextText)
  const mod = sceneMemberManagement({ members: service.memberActions,
    create: service.entities.createConfiguredEntity.bind(service.entities), scene: service.entities.configurationScene.bind(service.entities),
    validateModuleAssembly: registry.validateModuleAssembly.bind(registry),
  } as unknown as ConfigurationActions)
  registry.register(mod)
  if (drawing) registry.register({ ...contextText, moduleId: 'test-illustration', contributeTools: () => [{
    toolId: 'draw', scope: async () => '为角色绘制立绘', tool: { name: 'draw', label: '绘图', description: '绘图', parameters: { type: 'object', properties: {} },
      execute: async () => ({ content: [{ type: 'text', text: '绘图完成' }], details: undefined,
        resources: [{ label: '立绘', content: { kind: 'image', value: drawing } }] }) },
  }] })
  const peer = service.query.settingsSession(direct).entityId
  const manager = await service.command({ type: 'entity.create', name: '主持人', presetId: null })
  if (manager.kind !== 'entity') throw new Error('未创建主持人')
  const host = manager.id
  await service.command({ type: 'entity.save', id: host, name: '主持人', revision: 1, confirmedRemovedIds: [], confirmedSessionIds: [],
    instances: [{ moduleId: mod.moduleId, instanceId: randomUUID(), name: mod.name, enabled: true, configVersion: 1,
      config: config ?? { ...mod.defaultConfig, deleteSession: true, deleteMember: true } }, ...drawing ? [{ moduleId: 'test-illustration', instanceId: randomUUID(), name: '绘图', enabled: true,
      configVersion: 1, config: contextText.defaultConfig }] : []] })
  const first = await service.command({ type: 'scene.create', name: '书房', memberIds: [host, peer], background: '每周选书' })
  if (first.kind !== 'session' || !first.sceneId) throw new Error('未创建场景')
  const current = await service.command({ type: 'scene.session', sceneId: first.sceneId, memberIds: [host], title: '备课', situation: '准备材料' })
  const outside = await service.command({ type: 'scene.create', name: '书房', memberIds: [peer], background: '其他场景' })
  if (current.kind !== 'session' || outside.kind !== 'session') throw new Error('未创建会话')
  const id = current.id
  const session = (target: string) => service.query.settingsSession(target)
  async function start(calls: (Call | ((result: string) => Call))[], owner = id) {
    let index = 0
    setStream((_, context) => {
      const step = calls[index++]
      const call = typeof step === 'function' ? step(JSON.stringify(context.messages.at(-1))) : step
      if (!call) return responseStream()
      const message = assistant('')
      message.content = [{ type: 'toolCall', id: randomUUID(), name: call[0], arguments: call[1] }]
      message.stopReason = 'toolUse'
      return responseStream(message)
    })
    const run = await service.command({ type: 'send', text: '安排读书会', sessionId: owner, version: session(owner).version })
    if (run.kind !== 'run') throw new Error('未开始生成')
    return run.id
  }
  const pending = (runId: string, owner = id) => vi.waitFor(async () => {
    const call = (await service.load(owner)).toolCalls.find(c => c.runId === runId && c.approval)
    expect(call).toBeDefined()
    return call!
  })
  const decide = async (runId: string, decision: 'once' | 'deny' = 'once', owner = id, imageChoice?: string) => {
    const call = await pending(runId, owner)
    await service.command({ type: 'tool.approve', sessionId: owner, runId, callId: call.callId, approvalId: call.approval!.id, decision, imageChoice })
    return call
  }
  const finish = (runId: string, owner = id) => vi.waitFor(async () => {
    const view = await service.load(owner)
    expect(view.active.some(r => r.runId === runId)).toBe(false)
    return view.toolCalls.filter(c => c.runId === runId)
  })
  const exclusive = async (target = id) => {
    const group = (await service.load(target)).scenes.find(s => s.id === session(target).scene!.id)!
    const member = await service.command({ type: 'entity.scene', name: '小林', sceneId: group.id, revision: group.revision, source: { preset: null } })
    if (member.kind !== 'entity') throw new Error('未创建场景专属实体')
    return member.id
  }
  return { service, events, id, exclusive, first: first.id, outside: outside.id, direct, host, peer, session, start, pending, decide, finish }
}

it('旧装配不自动获得会话详情和写入权限，原名册查询不含本场情况', async () => {
  const { service, id, start, decide, finish } = await room({ list: true, invite: false, inviteScope: 'roster',
    leave: false, speaker: true, create: false, editRole: false, attach: false })
  expect((await service.load(id)).tools.map(t => t.name)).toEqual(['list_scene_members'])
  const run = await start([['list_scene_members', {}]])
  await decide(run)
  const [call] = await finish(run)
  expect(call.result).toContain('备课')
  expect(call.result).not.toContain('准备材料')
})

it('本场先邀请再调序，查询可见待生效的修改，但读不到聊天或其他场景', async () => {
  const { service, id, host, peer, first, outside, direct, session, start, pending, decide, finish } = await room()
  await service.command({ type: 'message.insert', sessionId: first, version: session(first).version, text: '不可披露正文', role: 'user' })
  const memberIds = [peer, host]
  const run = await start([['invite_scene_member', { entityId: peer }], ['edit_scene_session', { title: '集体备课', situation: '', memberIds }], ['list_scene_sessions', {}]])
  await decide(run)
  expect((await decide(run)).changePreview?.text).toContain('本次发言结束后生效')
  expect((await pending(run)).scope).toContain('本场情况')
  expect(session(id)).toMatchObject({ title: '备课', scene: { situation: '准备材料', memberIds: [host] } })
  await decide(run)
  const calls = await finish(run)
  const result = calls.at(-1)!.result
  for (const hidden of [outside, direct, '不可披露正文', '初始偏好']) expect(result).not.toContain(hidden)
  const details = JSON.parse(JSON.parse(result).content[0].text)
  expect(details.sessions).toEqual([{ id: first, title: session(first).title, situation: '', memberIds: [host, peer] },
    { id, title: '集体备课', situation: '', memberIds }])
  expect(session(id)).toMatchObject({ title: '集体备课', scene: { memberIds, situation: '', nextSpeakerId: peer, background: '每周选书' } })
})

it('发言结束前用户另行改名，不覆盖新标题，也不部分提交同一提案', async () => {
  const { service, id, events, session, start, pending, decide, finish } = await room()
  const run = await start([['edit_scene_session', { title: '自动改名', situation: '改写情况' }], ['list_scene_sessions', {}]])
  await decide(run)
  await pending(run)
  await service.command({ type: 'session.rename', sessionId: id, title: '用户的标题' })
  await decide(run, 'deny'); await finish(run)
  expect(session(id)).toMatchObject({ title: '用户的标题', scene: { situation: '准备材料' } })
  expect(events).toContainEqual({ type: 'scene.turn.changed', sessionId: id, notice: expect.stringContaining('未生效') })
})

it('只重排同场景在场成员，不借编辑增减、重复成员或访问单聊和其他场景', async () => {
  const { first, host, peer, id, outside, direct, session, start, decide, finish } = await room()
  const before = session(first)
  const invalid: Call[] = [
    ...[direct, outside].flatMap((sessionId): Call[] => [['edit_scene_session', { sessionId, title: '越界' }], ['delete_scene_session', { sessionId }]]),
    ['delete_scene_session', { sessionId: id }], ['edit_scene_session', { memberIds: [host, peer] }],
    ['edit_scene_session', { sessionId: first, memberIds: [host] }], ['edit_scene_session', { sessionId: first, memberIds: [peer, peer] }],
  ]
  for (const call of invalid) {
    const [rejected] = await finish(await start([call]))
    expect(rejected.status).toBe('failed')
    expect(rejected.changePreview).toBeUndefined()
  }
  expect(session(first)).toEqual(before)
  const edit: Call = ['edit_scene_session', { sessionId: first, title: '夜读', memberIds: [peer, host], situation: '选书' }]
  const denied = await start([edit])
  await decide(denied, 'deny'); await finish(denied)
  expect(session(first)).toEqual(before)
  const run = await start([edit])
  await decide(run); await finish(run)
  expect(session(first)).toMatchObject({ title: '夜读', scene: { memberIds: [peer, host], situation: '选书', nextSpeakerId: host } })
})

it('删除拒绝、目标被改名或正在发言时保留会话，成功删除才通知工作区', async () => {
  const { service, first, session, events, start, pending, decide, finish } = await room()
  const remove: Call = ['delete_scene_session', { sessionId: first }]
  const rejected = await start([remove])
  await decide(rejected, 'deny'); await finish(rejected)
  const stale = await start([remove])
  await pending(stale)
  await service.command({ type: 'session.rename', sessionId: first, title: '保留' })
  await decide(stale)
  expect((await finish(stale))[0].status).toBe('failed')
  expect(session(first).title).toBe('保留')
  const busy = await start([['list_scene_sessions', {}]], first)
  await pending(busy, first)
  const [blocked] = await finish(await start([remove]))
  expect(blocked.result).toContain('正在发言')
  await decide(busy, 'deny', first); await finish(busy, first)
  expect(events.some(e => e.type === 'session.deleted')).toBe(false)
  const run = await start([remove])
  await decide(run); await finish(run)
  expect(events).toContainEqual({ type: 'session.deleted', sessionId: first })
  expect((await service.load(null)).sessions.some(s => s.id === first)).toBe(false)
})

it('通用成员的图片、素材、名称、模型和模块只写本场覆盖，能清空和恢复跟随', async () => {
  const { service, session, id, peer, outside, start, decide, finish } = await room()
  const before = service.entities.configurationEntity(peer), other = session(outside)
  const image = randomUUID(), modelProfileId = session(id).settings.modelProfileId
  const run = await start([
    ['edit_scene_member_image_library', { entityId: peer, action: 'add', name: '封面' }],
    ['set_scene_member_image', { entityId: peer, imageField: 'background', assetId: image }],
    ['configure_scene_member', { entityId: peer, name: '主编', group: '编辑部', modelProfileId }],
    ['manage_scene_member_module', { entityId: peer, action: 'update', instanceId: before.instances[0].instanceId, name: '记录', enabled: false }],
    ['inspect_scene_member', { entityId: peer }],
  ])
  await decide(run, 'once', id, image)
  expect((await decide(run)).changePreview).toMatchObject({ image: { id: image } })
  expect((await decide(run)).changePreview).toMatchObject({ image: { id: image, shape: 'background' } })
  await decide(run); await decide(run); await decide(run)
  const calls = await finish(run)
  expect(calls.at(-1)?.result).toContain('主编')
  const member = () => session(id).scene!.options!.members![peer]
  expect(member()).toMatchObject({ name: '主编', group: '编辑部', modelProfileId, background: image, imageLibrary: [{ id: image, name: '封面' }] })
  expect(member().instances![0]).toMatchObject({ name: '记录', enabled: false })
  expect(member().instances![0].instanceId).not.toBe(before.instances[0].instanceId)
  const reset = await start([
    ['set_scene_member_image', { entityId: peer, imageField: 'background', action: 'clear' }],
    ['edit_scene_member_image_library', { entityId: peer, action: 'update', assetId: image, name: '书房', tags: ['夜间'] }],
  ])
  await decide(reset); await decide(reset); await finish(reset)
  expect(member()).toMatchObject({ background: null, imageLibrary: [{ name: '书房', tags: ['夜间'] }] })
  const follow = await start([
    ['set_scene_member_image', { entityId: peer, imageField: 'background', action: 'follow' }],
    ['edit_scene_member_image_library', { entityId: peer, action: 'follow' }],
    ['manage_scene_member_module', { entityId: peer, action: 'follow' }],
  ])
  await decide(follow); await decide(follow); await decide(follow); await finish(follow)
  expect(member()).toEqual({ name: '主编', group: '编辑部', modelProfileId })
  expect(service.entities.configurationEntity(peer)).toEqual(before)
  expect(session(outside)).toEqual(other)
})

it('专属实体可以直接改原件，先装配再邀请，新成员可以使用新增模块', async () => {
  const { service, id, exclusive, start, decide, finish, session } = await room()
  const entityId = await exclusive(), image = randomUUID()
  const run = await start([
    ['configure_scene_member', { entityId, name: '林博士', replyDisplayMode: 'compact' }],
    ['set_scene_member_image', { entityId, imageField: 'avatar' }],
    ['manage_scene_member_module', { entityId, action: 'add', moduleId: 'context-text', name: '课堂', config: { text: '讲授力学' } }],
    ['invite_scene_member', { entityId }],
  ])
  await decide(run); await decide(run, 'once', id, image)
  const proposal = await decide(run)
  expect(proposal.changePreview).toMatchObject({ image: { shape: 'avatar', id: image } })
  await decide(run); await decide(run); await finish(run)
  const saved = service.entities.configurationEntity(entityId)
  expect(saved).toMatchObject({ name: '林博士', replyDisplayMode: 'compact', appearance: { avatar: image }, instances: [{ name: '课堂', config: { text: '讲授力学' } }] })
  expect(session(id).scene?.nextSpeakerId).toBe(entityId)
  const input = await service.previewInput({ type: 'generate', sessionId: id, version: session(id).version })
  expect(JSON.stringify(input)).toContain('讲授力学')
})

it('复制为独立的专属实体，换用新模块 ID，拒绝删除后保留，再确认才删除', async () => {
  const { service, id, peer, start, decide, finish, session } = await room()
  const before = service.entities.configurationEntity(peer)
  const run = await start([['copy_scene_member', { entityId: peer, name: '副本' }]])
  await decide(run); await finish(run)
  const state = await service.load(id), copy = state.entities.find(e => e.name === '副本')!
  expect(state.entityLibrary[copy.id].sceneId).toBe(session(id).scene!.id)
  expect(copy.instances[0].instanceId).not.toBe(before.instances[0].instanceId)
  const remove: Call = ['delete_scene_member', { entityId: copy.id }]
  const denied = await start([remove])
  expect((await decide(denied, 'deny')).changePreview).toMatchObject({ confirmOnce: '确认删除专属实体' })
  await finish(denied)
  expect(service.entities.configurationEntity(copy.id)).toEqual(copy)
  const accepted = await start([remove])
  await decide(accepted); await finish(accepted)
  const final = await service.load(id)
  expect(final.entities.some(e => e.id === copy.id)).toBe(false)
  expect(final.scenes.find(s => s.id === session(id).scene!.id)?.memberIds).not.toContain(copy.id)
  expect(service.entities.configurationEntity(peer)).toEqual(before)
})

it('不能指定通用原件、他场专属实体、外部素材或转授管理能力', async () => {
  const { service, id, outside, peer, start, finish, exclusive } = await room()
  const other = await exclusive(outside), before = await service.load(id)
  const invalid: Call[] = [
    ['configure_scene_member', { entityId: peer, target: 'entity', name: '越界' }],
    ['set_scene_member_image', { entityId: peer, target: 'entity', imageField: 'portrait' }],
    ['set_scene_member_image', { entityId: peer, imageField: 'avatar', assetId: randomUUID() }],
    ['manage_scene_member_module', { entityId: peer, action: 'add', moduleId: 'scene-member-management' }],
    ['manage_scene_member_module', { entityId: peer, action: 'add', moduleId: 'configuration-tools' }],
    ['delete_scene_member', { entityId: peer }],
    ['copy_scene_member', { entityId: other, name: '越界' }],
    ['set_scene_member_image', { entityId: other, imageField: 'avatar' }],
    ['delete_scene_member', { entityId: other }],
  ]
  const calls = await finish(await start(invalid))
  expect(calls).toHaveLength(invalid.length)
  expect(calls.every(c => c.status === 'failed' && !c.changePreview)).toBe(true)
  const state = await service.load(id)
  expect(state.entities).toEqual(before.entities)
  expect(state.scenes).toEqual(before.scenes)
})

it('专属实体被改为通用后，已获批准的原件修改也不能提交', async () => {
  const { service, id, exclusive, start, decide, pending, finish, events } = await room()
  const entityId = await exclusive()
  const run = await start([['configure_scene_member', { entityId, name: '不可写入' }], ['list_scene_members', {}]])
  await decide(run); await pending(run)
  const scene = (await service.load(id)).scenes.find(s => s.memberIds.includes(entityId))!
  await service.command({ type: 'entity.organize', ids: [entityId], action: { kind: 'makeGeneral', sceneId: scene.id } })
  await decide(run, 'deny'); await finish(run)
  expect(service.entities.configurationEntity(entityId).name).toBe('小林')
  expect(events).toContainEqual({ type: 'scene.turn.changed', sessionId: id, notice: expect.stringContaining('未生效') })
})

it('同一轮从创建结果取实体 ID，绘图后用资源 ID 提议立绘，不要求重新选图', async () => {
  const image = randomUUID()
  const { service, start, decide, finish } = await room(undefined, image)
  let entityId = ''
  const run = await start([
    ['create_scene_member', { name: '守塔人', personality: '沉着' }],
    result => {
      entityId = JSON.parse(JSON.parse(result).content[0].text).entityId
      return ['draw', {}]
    },
    result => {
      const text = JSON.parse(result).content.at(-1).text
      const [{ id: resourceId }] = JSON.parse(text.slice(text.indexOf('[')))
      return ['set_scene_member_image', { entityId, imageField: 'portrait', resourceId }]
    },
    ['list_scene_members', {}],
  ])
  await decide(run); await decide(run)
  const call = await decide(run)
  expect(call.imageRequest).toBeUndefined()
  expect(call.changePreview).toMatchObject({ image: { id: image, shape: 'portrait' } })
  await decide(run); await finish(run)
  expect(service.entities.configurationEntity(entityId)).toMatchObject({ name: '守塔人', appearance: { portrait: image } })
})

it('专属实体原件可修改角色设定，调序和卸载按实例 ID 独立进行', async () => {
  const { service, start, decide, finish, exclusive } = await room()
  const entityId = await exclusive()
  const first = await start([
    ['edit_scene_member', { entityId, target: 'entity', personality: '冷静' }],
    ['manage_scene_member_module', { entityId, action: 'add', moduleId: 'context-text', name: '规则' }],
  ])
  await decide(first); await decide(first); await finish(first)
  const [role, text] = service.entities.configurationEntity(entityId).instances
  expect(role.config.personality).toBe('冷静')
  const second = await start([
    ['manage_scene_member_module', { entityId, action: 'move', instanceId: text.instanceId, position: 1 }],
    ['manage_scene_member_module', { entityId, action: 'update', instanceId: text.instanceId, config: { text: '新规则' } }],
  ])
  await decide(second); await decide(second); await finish(second)
  expect(service.entities.configurationEntity(entityId).instances).toMatchObject([{ instanceId: text.instanceId, config: { text: '新规则' } }, role])
  const third = await start([['manage_scene_member_module', { entityId, action: 'remove', instanceId: text.instanceId }]])
  await decide(third); await finish(third)
  expect(service.entities.configurationEntity(entityId).instances).toEqual([role])
})
