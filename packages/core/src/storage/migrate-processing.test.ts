import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createHarness } from '../../test-fixtures/chat-service'
import { processingFlowSchema, stepEnabled, type ProcessingStep } from '../contracts/processing'
import { entityFileSchema, remapInitialSessions } from '../contracts/exchange'
import { assemblyIds, instantiatePreset } from '../modules/presets'
import { ChatStore } from './chat-store'
import { migrateProcessing } from './migrate-processing'

const step: ProcessingStep = { instruction: '整理', privateText: '', model: null, triggers: ['send'], condition: null, user: true,
  history: 0, modules: [], raw: false, draft: false, fields: [], outputs: [{ key: '结果', type: 'text', to: 'field', retain: true }] }
const old = (name: string, before: boolean, enabled = true) => ({ instanceId: randomUUID(), moduleId: before ? 'before-generation' : 'after-response', configVersion: 1, name, enabled, config: { step } })

it('升级已有装配保留顺序、步骤身份、会话覆盖及未纳入状态，重复启动不再重写', async () => {
  const { db, configs, sessionId } = await createHarness()
  const store = new ChatStore(db, configs), session = store.session(sessionId), entity = store.entity(session.entityId)
  const a = old('校对', false, false), b = old('准备', true), c = old('定稿', false)
  entity.instances.push(a, b, c)
  session.context.includedInstances.push(a.instanceId, b.instanceId)
  session.context.instanceStates[a.instanceId] = true
  session.context.instanceStates[b.instanceId] = false
  const member = { entries: [], includedInstances: [c.instanceId], instanceStates: {}, variableOverrides: {}, disabledTools: [] }
  store.transaction(() => {
    store.saveEntity(entity); store.saveSession(session)
    store.initial.add(entity.id, { title: '只需定稿', settings: {}, members: [member], messages: [] }, null)
  })
  migrateProcessing(db, configs)
  const migrated = store.entity(entity.id), owner = migrated.instances.at(-1)!
  expect(migrated.instances.map(i => i.moduleId)).toEqual(['memory', 'memory', 'processing-flow'])
  const { before, after } = processingFlowSchema.parse(owner.config.flow)
  expect(before[0].id).toBe(b.instanceId)
  expect(after.map(n => n.id)).toEqual([a.instanceId, c.instanceId])
  const { context } = store.session(sessionId)
  expect(context.includedInstances).toEqual(migrated.instances.map(i => i.instanceId))
  expect(context.instanceStates).toEqual({})
  expect(store.initial.contents(entity.id)[0].members[0]).toMatchObject({ includedInstances: [owner.instanceId],
    processingStates: { [owner.instanceId]: { [a.instanceId]: null, [b.instanceId]: null } } })
  expect(context.processingStates?.[owner.instanceId][c.instanceId]).toBeNull()
  expect([...before, ...after].map(n => stepEnabled(context.processingStates, owner.instanceId, n))).toEqual([false, true, false])
  expect([...before, ...after].map(n => n.enabled)).toEqual([true, false, true])
  migrateProcessing(db, configs)
  expect(store.entity(entity.id)).toEqual(migrated)
})

it('旧文件的初始会话只纳入原步骤，重建身份时同时改写视觉引用与覆盖', () => {
  const a = old('提取', false), b = old('准备', true)
  const modules = [a, b].map(({ instanceId, ...item }) => ({ ...item, templateId: instanceId }))
  const { content } = entityFileSchema.parse({ format: 'chatsupi.entity', version: 1, content: { name: '旧实体', images: {}, modules: [
    ...modules, { templateId: randomUUID(), moduleId: 'visual-link', name: '联动', configVersion: 1, enabled: true, config: { ref: { source: { $instance: a.instanceId }, key: '结果' } } },
  ], initialSessions: [{ title: '开场', settings: {}, messages: [], members: [{ includedInstances: [a.instanceId], instanceStates: { [a.instanceId]: false }, entries: [], disabledTools: [], variableOverrides: {} }] }] } })
  const ids = assemblyIds(content.modules), [flow, link] = instantiatePreset(content, undefined, ids)
  const { before, after } = processingFlowSchema.parse(flow.config.flow)
  const member = remapInitialSessions(content.initialSessions!, ids)[0].members[0]
  expect(member.includedInstances).toEqual([flow.instanceId])
  expect(member.processingStates).toEqual({ [flow.instanceId]: { [after[0].id]: false, [before[0].id]: null } })
  expect(link.config.ref).toEqual({ source: { $instance: after[0].id }, key: '结果' })
})
