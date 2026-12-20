import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import type { ToolCall } from '@earendil-works/pi-ai'
import { createHarness } from '../../core/test-fixtures/chat-service'
import { assistant, responseStream } from '../../core/test-fixtures/pi'
import type { ConfigurationActions } from './configuration-tools'
import { sceneMemberManagement } from './scene-member-tools'

type Call = [name: string, args: ToolCall['arguments']]
async function room(config?: Record<string, unknown>) {
  const { service, registry, setStream, sessionId: direct, events } = await createHarness()
  const mod = sceneMemberManagement({ members: service.memberActions } as unknown as ConfigurationActions)
  registry.register(mod)
  const peer = service.query.settingsSession(direct).entityId
  const manager = await service.command({ type: 'entity.create', name: '主持人', presetId: null })
  if (manager.kind !== 'entity') throw new Error('未创建主持人')
  const host = manager.id
  await service.command({ type: 'entity.save', id: host, name: '主持人', revision: 1, confirmedRemovedIds: [], confirmedSessionIds: [],
    instances: [{ moduleId: mod.moduleId, instanceId: randomUUID(), name: mod.name, enabled: true, configVersion: 1,
      config: config ?? { ...mod.defaultConfig, deleteSession: true } }] })
  const first = await service.command({ type: 'scene.create', name: '书房', memberIds: [host, peer], background: '每周选书' })
  if (first.kind !== 'session' || !first.sceneId) throw new Error('未创建场景')
  const current = await service.command({ type: 'scene.session', sceneId: first.sceneId, memberIds: [host], title: '备课', situation: '准备材料' })
  const outside = await service.command({ type: 'scene.create', name: '书房', memberIds: [peer], background: '其他场景' })
  if (current.kind !== 'session' || outside.kind !== 'session') throw new Error('未创建会话')
  const id = current.id
  const session = (target: string) => service.query.settingsSession(target)
  async function start(calls: Call[], owner = id) {
    let index = 0
    setStream(() => {
      const call = calls[index++]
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
  const decide = async (runId: string, decision: 'once' | 'deny' = 'once', owner = id) => {
    const call = await pending(runId, owner)
    await service.command({ type: 'tool.approve', sessionId: owner, runId, callId: call.callId, approvalId: call.approval!.id, decision })
    return call
  }
  const finish = (runId: string, owner = id) => vi.waitFor(async () => {
    const view = await service.load(owner)
    expect(view.active.some(r => r.runId === runId)).toBe(false)
    return view.toolCalls.filter(c => c.runId === runId)
  })
  return { service, events, id, first: first.id, outside: outside.id, direct, host, peer, session, start, pending, decide, finish }
}

it('旧装配不自动获得会话详情和写入权限，原名册查询不含本场情况', async () => {
  const { service, id, start, decide, finish } = await room({ list: true, invite: false, inviteScope: 'roster',
    leave: false, speaker: false, create: false, editRole: false, attach: false })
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
