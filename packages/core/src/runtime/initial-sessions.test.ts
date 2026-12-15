import { describe, expect, it } from 'vitest'
import { createHarness } from '../../test-fixtures/chat-service'
import { chatCommandSchema } from '../contracts/chat'
import { entityFileSchema } from '../contracts/exchange'

describe('初始会话', () => {
  it('保存多人会话时分开成员配置，重建消息锚点和下一位发言者，不复制工作目录', async () => {
    const { service, sessionId, localId } = await createHarness()
    const source = (await service.load(sessionId)).session!
    const peer = await service.command({ type: 'entity.create', name: '客人', presetId: null })
    if (peer.kind !== 'entity') throw new Error('没有创建成员')
    const memberIds = [source.entityId, peer.id]
    const target = async () => ({ sessionId, version: (await service.load(sessionId)).session!.version })
    await service.command({ type: 'session.settings', ...await target(), settings: { ...source.settings, workspaceDirectory: process.cwd() } })
    await service.command({ type: 'message.insert', ...await target(), text: '在场期间', role: 'user' })
    const messageId = (await service.load(sessionId)).session!.messages[0].id
    await service.command({ type: 'session.members', ...await target(), memberIds, history: 'present', situation: '第一次见面' })
    await service.command({ type: 'module.state', ...await target(), memberId: source.entityId, instanceId: localId, state: 'disabled' })
    await service.command({ type: 'custom.create', ...await target(), memberId: source.entityId, name: '开场规则', text: '先问好', enabled: true,
      mode: { kind: 'history', role: 'user', position: { kind: 'anchor', messageId, side: 'before' } } })
    await service.command({ type: 'custom-macros.save', ...await target(), memberId: peer.id, values: { 季节: '初夏' } })
    await service.command({ type: 'session.initial', ...await target() })
    const [initial] = (await service.load(null)).initialSessions
    const result = await service.command({ type: 'initial.manage', ownerId: initial.ownerId, id: initial.id, revision: initial.revision, action: { kind: 'start' } })
    if (result.kind !== 'session') throw new Error('没有新建场景会话')
    const { session, memberViews } = await service.load(result.id)
    expect(session?.settings.workspaceDirectory).toBeNull()
    expect(session?.scene).toMatchObject({ memberIds, situation: '第一次见面', nextSpeakerId: peer.id })
    expect(session!.messages[0].id).not.toBe(messageId)
    const host = memberViews![source.entityId].context, guest = memberViews![peer.id].context
    expect(host.instanceStates[localId]).toBe(false)
    expect(host.entries.find(e => e.source.kind === 'custom')?.mode).toMatchObject({ position: { messageId: session!.messages[0].id } })
    expect(host.customMacros).toBeUndefined()
    expect(guest.hiddenMessages).toEqual([session!.messages[0].id])
    expect(guest.customMacros).toEqual({ 季节: '初夏' })
  })

  it('场景独立起点引用的实体模块不能直接移除，转回后可正常移除', async () => {
    const { service, sessionId, localId } = await createHarness()
    const entity = (await service.load(sessionId)).currentEntity!
    const peer = await service.command({ type: 'entity.create', name: '客人', presetId: null })
    if (peer.kind !== 'entity') throw new Error('未创建成员')
    const created = await service.command({ type: 'scene.create', name: '山房', background: '', memberIds: [entity.id, peer.id] })
    if (created.kind !== 'session') throw new Error('未创建场景')
    const source = { sessionId: created.id, version: (await service.load(created.id)).session!.version }
    await service.command({ type: 'session.initial', ...source, title: '客人来访' })
    await service.command({ type: 'session.delete', ...source })
    const { scenes, initialSessions: [initial] } = await service.load(null)
    const scene = scenes.find(s => s.id === created.sceneId)!
    const removeModule = { type: 'entity.save' as const, ...entity, instances: entity.instances.filter(i => i.instanceId !== localId),
      confirmedRemovedIds: [localId], confirmedSessionIds: [sessionId] }
    expect(() => service.command(removeModule)).toThrow('客人来访')
    const ordinary = await service.command({ type: 'initial.manage', ownerId: scene.id, id: initial.id, revision: initial.revision, action: { kind: 'convert' } })
    if (ordinary.kind !== 'session') throw new Error('未转回普通会话')
    await service.command({ ...removeModule, confirmedSessionIds: [sessionId, ordinary.id] })
    const state = await service.load(ordinary.id)
    expect(state.session?.scene?.memberIds).toEqual(scene.memberIds)
    expect(state.memberViews![entity.id].context.includedInstances).not.toContain(localId)
  })

  it('直接创建起点后只有显式更新才覆盖配置，来源转多人不带走单聊起点', async () => {
    const { service, sessionId } = await createHarness()
    const ownerId = (await service.load(sessionId)).session!.entityId
    const created = await service.command({ type: 'session.create', entityId: ownerId, asInitial: true, title: '介绍' })
    if (created.kind !== 'session') throw new Error('未创建会话')
    const state = await service.load(created.id), item = state.initialSessions[0]
    expect(created.initialId).toBe(item.id)
    await service.command({ type: 'message.insert', sessionId: created.id, version: state.session!.version, text: '新内容', role: 'assistant' })
    const updated = await service.load(created.id)
    expect(updated.initialSessions[0].messageCount).toBe(0)
    await service.command({ type: 'session.initial', sessionId: created.id, version: updated.session!.version, replace: { id: item.id, revision: item.revision } })
    const peer = await service.command({ type: 'entity.create', presetId: null, name: '客人' })
    if (peer.kind !== 'entity') throw new Error('未创建成员')
    await service.command({ type: 'session.members', sessionId: created.id, version: updated.session!.version, memberIds: [ownerId, peer.id] })
    expect((await service.load(created.id)).initialSessions).toMatchObject([{ id: item.id, ownerId, sourceId: null, messageCount: 1 }])
  })

  it('更新和排序检查版本，删除来源后仍可将独立起点转为普通会话', async () => {
    const { service, sessionId } = await createHarness()
    const session = (await service.load(sessionId)).session!
    const source = { sessionId, version: session.version }
    await service.command({ type: 'session.initial', ...source })
    const [item] = (await service.load(null)).initialSessions
    const target = { type: 'initial.manage' as const, ownerId: item.ownerId, id: item.id, revision: item.revision }
    await service.command({ ...target, action: { kind: 'copy', title: '起点二' } })
    await service.command({ ...target, action: { kind: 'move', direction: 'down' } })
    expect((await service.load(null)).initialSessions.map(s => s.title)).toEqual(['起点二', item.title])
    expect(() => service.command({ ...target, action: { kind: 'delete' } })).toThrow('已变化')
    await service.command({ type: 'session.delete', ...source })
    const [, detached] = (await service.load(null)).initialSessions
    expect(detached.sourceId).toBeNull()
    const result = await service.command({ ...target, revision: detached.revision, action: { kind: 'convert' } })
    if (result.kind !== 'session') throw new Error('没有转为普通会话')
    expect(result.id).not.toBe(sessionId)
    const state = await service.load(result.id)
    expect(state.session?.title).toBe(item.title)
    expect(state.initialSessions.map(s => s.title)).toEqual(['起点二'])
  })

  it('分享文件拒绝夹带授权、目录、运行记录和不属于当前实体的引用', () => {
    const member = { includedInstances: [], instanceStates: {}, variableOverrides: {}, disabledTools: [], entries: [] }
    const item = { title: '开场', messages: [], members: [member], settings: {} }
    const accepts = (value: unknown) => entityFileSchema.safeParse({ format: 'chatsupi.entity', version: 1, content: {
      name: '演示', modules: [], images: {}, initialSessions: [value],
    } }).success
    expect(accepts(item)).toBe(true)
    expect(accepts({ ...item, settings: { workspaceDirectory: process.cwd() } })).toBe(false)
    expect(accepts({ ...item, members: [{ ...member, toolGrants: [] }] })).toBe(false)
    expect(accepts({ ...item, members: [{ ...member, includedInstances: [crypto.randomUUID()] }] })).toBe(false)
    expect(accepts({ ...item, runs: [] })).toBe(false)
  })

  it('普通单聊转为初始会话后冻结起点，再转回时保留原会话和后续消息', async () => {
    const { service, sessionId } = await createHarness()
    const current = async () => (await service.load(sessionId)).session!
    await service.command({ type: 'message.insert', sessionId, version: (await current()).version, text: '起点', role: 'user' })
    const before = await current()
    await service.command(chatCommandSchema.parse({ type: 'session.initial', sessionId, version: before.version }))
    const [initial] = (await service.load(null)).initialSessions
    expect(initial).toMatchObject({ title: before.title, sourceId: sessionId, ownerId: before.entityId, messageCount: 1 })
    await service.command({ type: 'message.insert', sessionId, version: (await current()).version, text: '不分享', role: 'user' })
    const target = { type: 'initial.manage' as const, ownerId: initial.ownerId, id: initial.id, revision: initial.revision }
    const result = await service.command({ ...target, action: { kind: 'start' } })
    if (result.kind !== 'session') throw new Error('没有创建会话')
    const copy = (await service.load(result.id)).session!
    expect(copy.messages.map(m => m.text)).toEqual(['起点'])
    expect(copy.messages[0].id).not.toBe(before.messages[0].id)
    expect(copy.context.entries.at(-1)?.source).toEqual({ kind: 'message', messageId: copy.messages[0].id })
    await service.command({ ...target, action: { kind: 'convert' } })
    const after = await service.load(sessionId)
    expect(after.initialSessions).toEqual([])
    expect(after.sessions).toHaveLength(2)
    expect(after.session?.messages.map(m => m.text)).toEqual(['起点', '不分享'])
  })
})
