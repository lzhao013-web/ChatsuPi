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
  const pin = chatCommandSchema.parse({ type: 'scene.pin', id: before.session!.scene!.id, pinned: true })
  await service.command({ type: 'entity.pin', id: host, pinned: true })
  await service.command(pin)
  await service.command({ type: 'entity.pin', id: peer.id, pinned: true })
  await service.command(pin)
  const after = await service.load(room.id)
  expect(after.pinnedOwnerIds).toEqual([peer.id, before.session!.scene!.id, host])
  expect(after.pinnedEntityIds).toEqual([peer.id, host])
  expect(after.scenes).toEqual(before.scenes)
  expect(after.session).toEqual(before.session)
  await service.command({ type: 'scene.pin', id: before.session!.scene!.id, pinned: false })
  expect((await service.load(null)).pinnedOwnerIds).toEqual([peer.id, host])
  expect(() => service.command({ type: 'scene.pin', id: host, pinned: true })).toThrow('场景不存在')
})
