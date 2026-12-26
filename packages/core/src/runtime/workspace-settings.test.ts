import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createHarness } from '../../test-fixtures/chat-service'
import { chatCommandSchema } from '../contracts/chat'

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
