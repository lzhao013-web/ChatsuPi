import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createHarness } from '../../test-fixtures/chat-service'
import { chatCommandSchema } from '../contracts/chat'

it('指定模型新开向导和单聊时，不改动已有向导会话或默认模型', async () => {
  const { service, sessionId } = await createHarness()
  const { global, session } = await service.load(sessionId)
  const modelProfileId = global.defaultModelProfileId
  await service.command({ type: 'global.save', config: { ...global, defaultModelProfileId: '' } })
  const offline = await service.command({ type: 'guide.open' })
  const guide = await service.command(chatCommandSchema.parse({ type: 'guide.open', modelProfileId }))
  const direct = await service.command(chatCommandSchema.parse({ type: 'session.create', entityId: session!.entityId, modelProfileId }))
  if (offline.kind !== 'session' || guide.kind !== 'session' || direct.kind !== 'session') throw new Error('未创建会话')
  const state = await service.load(null)
  expect(state.global.defaultModelProfileId).toBe('')
  expect(state.sessions.find(s => s.id === offline.id)?.modelProfileId).toBe('')
  for (const id of [guide.id, direct.id]) expect(state.sessions.find(s => s.id === id)?.modelProfileId).toBe(modelProfileId)
  expect(await service.command({ type: 'guide.open' })).toEqual(guide)
})

it.each([0, 2])('导入包含 %i 个初始会话的场景时，所选模型只用于本次导入', async count => {
  const { service } = await createHarness()
  const { global } = await service.load(null)
  const modelProfileId = global.defaultModelProfileId
  await service.command({ type: 'global.save', config: { ...global, defaultModelProfileId: '' } })
  const memberId = randomUUID()
  const initialSessions = Array.from({ length: count }, (_, i) => ({
    title: `开场 ${i + 1}`, settings: {}, messages: [], scene: { situation: '', nextSpeakerId: memberId },
    members: [{ memberId, entries: [], includedInstances: [], instanceStates: {}, disabledTools: [], variableOverrides: {} }],
  }))
  const imported = await service.command(chatCommandSchema.parse({ type: 'scene.import', modelProfileId, file: {
    format: 'chatsupi.scene', version: 1, content: { name: '灯塔', background: '', images: {}, options: {}, initialSessions,
      members: [{ id: memberId, name: '守塔人', instances: [] }] },
  } }))
  if (imported.kind !== 'session') throw new Error('未创建会话')
  const state = await service.load(imported.id)
  const sceneId = state.session!.scene!.id
  expect(state.sessions.filter(s => s.sceneId === sceneId).map(s => s.modelProfileId)).toEqual(Array(count || 1).fill(modelProfileId))
  const next = await service.command({ type: 'scene.session', sceneId })
  if (next.kind !== 'session') throw new Error('未创建后续会话')
  expect((await service.load(next.id)).session!.settings.modelProfileId).toBe('')
})

it('重置向导只替换确认时的内置实体，保留其余置顶顺序，删除向导后也能直接补建', async () => {
  const { service, sessionId } = await createHarness()
  const { guideEntityId, session } = await service.load(sessionId)
  const host = session!.entityId
  await service.command({ type: 'entity.pin', id: host, pinned: true })
  const reset = chatCommandSchema.parse({ type: 'guide.reset', guideEntityId })
  await service.command(reset)
  const next = await service.load(null)
  expect(next.guideEntityId).not.toBe(guideEntityId)
  expect(next.pinnedOwnerIds).toEqual([next.guideEntityId, host])
  expect(next.entities.some(e => e.id === guideEntityId)).toBe(true)
  expect(() => service.command(reset)).toThrow('向导已变化')
  expect((await service.load(null)).entities).toEqual(next.entities)
  const guide = next.entities.find(e => e.id === next.guideEntityId)!
  await service.command({ type: 'entity.delete', id: guide.id, revision: guide.revision, confirmedSessionIds: [] })
  await service.command(chatCommandSchema.parse({ type: 'guide.reset', guideEntityId: null }))
  const restored = await service.load(null)
  expect(restored.pinnedOwnerIds).toEqual([restored.guideEntityId, host])
  expect(restored.sessions).toEqual(next.sessions)
})

it('场景与实体按置顶先后混排，重复置顶不调序，也不更新场景或会话版本', async () => {
  const { service, sessionId } = await createHarness()
  const host = (await service.load(sessionId)).session!.entityId
  const peer = await service.command({ type: 'entity.create', name: '访客', presetId: null })
  if (peer.kind !== 'entity') throw new Error('未创建实体')
  const room = await service.command({ type: 'scene.create', name: '读书会', memberIds: [host, peer.id], background: '' })
  if (room.kind !== 'session') throw new Error('未创建场景')
  const before = await service.load(room.id)
  expect(before.pinnedOwnerIds).toEqual([before.guideEntityId])
  const pin = chatCommandSchema.parse({ type: 'scene.pin', id: before.session!.scene!.id, pinned: true })
  await service.command({ type: 'entity.pin', id: host, pinned: true })
  await service.command(pin)
  await service.command({ type: 'entity.pin', id: peer.id, pinned: true })
  await service.command(pin)
  const after = await service.load(room.id)
  expect(after.pinnedOwnerIds).toEqual([peer.id, before.session!.scene!.id, host, before.guideEntityId])
  expect(after.pinnedEntityIds).toEqual([peer.id, host, before.guideEntityId])
  expect(after.scenes).toEqual(before.scenes)
  expect(after.session).toEqual(before.session)
  await service.command({ type: 'scene.pin', id: before.session!.scene!.id, pinned: false })
  await service.command({ type: 'entity.pin', id: before.guideEntityId!, pinned: false })
  await service.command({ type: 'guide.open' })
  expect((await service.load(null)).pinnedOwnerIds).toEqual([peer.id, host])
  expect(() => service.command({ type: 'scene.pin', id: host, pinned: true })).toThrow('场景不存在')
})

it('会话设置与成员宏原子提交：选书校验失败不部分保存，单聊上传背景无需修改实体', async () => {
  const { service, sessionId, localId } = await createHarness()
  const before = await service.load(sessionId)
  const { entityId, settings, version } = before.session!
  const change = { type: 'session.settings', sessionId, version, settings: { ...settings, sceneBackgroundId: randomUUID() } }
  const member = { id: entityId, customMacros: { 季节: '深秋' } }
  const invalid = chatCommandSchema.parse({ ...change, member: { ...member, books: { instanceId: localId, resourceIds: [] } } })
  expect(() => service.command(invalid)).toThrow('世界书')
  expect((await service.load(sessionId)).session).toEqual(before.session)
  const command = chatCommandSchema.parse({ ...change, member })
  await service.command(command)
  const after = await service.load(sessionId)
  expect(after.session).toMatchObject({ version: version + 1, settings: change.settings, context: { customMacros: member.customMacros } })
  expect(after.currentEntity).toEqual(before.currentEntity)
  expect(() => service.command(command)).toThrow('会话已更新')
})
