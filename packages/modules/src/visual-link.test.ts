import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { sceneSituationField } from '@chatsupi/core/entity-content'
import { visualConditionFields } from '@chatsupi/core/visuals'
import { createHarness } from '../../core/test-fixtures/chat-service'
import { visualLink } from './visual-link'

it('场景联动按各会话的本场情况切换，点名不改变画面', async () => {
  const { service, registry } = await createHarness()
  registry.register(visualLink)
  const ids: string[] = []
  for (const name of ['甲', '乙']) {
    const member = await service.command({ type: 'entity.create', name, presetId: null })
    if (member.kind !== 'entity') throw Error('没有创建成员')
    ids.push(member.id)
  }
  const draft = { name: '港城', instances: [] }
  expect(visualConditionFields([], draft)).toEqual([])
  expect(visualConditionFields([], draft, [])).toEqual([sceneSituationField])
  const rule = { name: '港口', when: [{ ref: sceneSituationField.ref, op: 'contains', value: '码头' }], set: { effect: 'rain' } }
  const link = { instanceId: randomUUID(), moduleId: visualLink.moduleId, configVersion: visualLink.configVersion, name: '天气', enabled: true,
    config: { design: { rules: [rule], scenes: [] } } }
  const room = await service.command({ type: 'scene.create', name: draft.name, memberIds: ids, background: '', options: { instances: [link] } })
  if (room.kind !== 'session') throw Error('没有创建场景')
  const pier = await service.command({ type: 'scene.session', sceneId: room.sceneId!, situation: '在码头等船。' })
  if (pier.kind !== 'session') throw Error('没有创建会话')
  const state = await service.load(pier.id)
  expect(state.visuals).toMatchObject({ issues: [], look: { effect: 'rain' } })
  await service.command({ type: 'session.speaker', sessionId: pier.id, version: state.session!.version, speakerId: ids[1] })
  const next = await service.load(pier.id)
  expect(next.visuals).toEqual(state.visuals)
  expect((await service.load(room.id)).visuals).toMatchObject({ issues: [], look: {} })
  await service.command({ type: 'session.members', sessionId: pier.id, version: next.session!.version, memberIds: ids, situation: '回到室内。' })
  expect((await service.load(pier.id)).visuals?.look).toEqual({})
})
