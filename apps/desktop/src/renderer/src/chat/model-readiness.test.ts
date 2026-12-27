import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { globalConfigurationSchema } from '@chatsupi/core/configuration'
import { configuredModels, emptyModelsIssue, onboardingStatus } from './model-readiness'

it('离线会话不阻止清空模型，仍有会话、场景、成员或绘图引用时先解除引用', () => {
  const session = { kind: 'direct' as const, sceneId: 'owner', memberIds: ['owner'], contextOwnerIds: ['owner'], id: 'chat', entityId: 'owner', title: '练习', version: 1, modelProfileId: '', lastOpenedAt: null }
  const scene = { id: 'scene', name: '场景甲', background: '', memberIds: ['owner'], revision: 1 }
  const state = { sessions: [session], scenes: [scene] }
  expect(emptyModelsIssue(state, {})).toBeUndefined()
  expect(emptyModelsIssue({ ...state, sessions: [{ ...session, modelProfileId: 'in-use' }] }, {})).toContain('会话')
  for (const options of [{ modelProfileId: 'in-use' }, { members: { owner: { modelProfileId: 'in-use' } } }]) {
    expect(emptyModelsIssue({ ...state, scenes: [{ ...scene, options }] }, {})).toContain('场景甲')
  }
  expect(emptyModelsIssue(state, { imagePresets: [{ id: randomUUID(), name: '插画描述', service: 'openai', model: 'gpt-image-1.5', draftModelProfileId: randomUUID() }] })).toContain('插画描述')
})

it('区分未接入、缺模型、缺凭据与有其他可用模型，不代替用户改选默认模型', () => {
  const config = globalConfigurationSchema.parse({ schemaVersion: 1, revision: 1, chatPreferences: {},
    connections: [], models: [], personas: [], defaultModelProfileId: '', defaultUserPersonaId: null })
  const cloud = randomUUID(), local = randomUUID()
  expect(onboardingStatus(config, {}).title).toBe('连接你的第一个模型')
  config.connections.push({ id: cloud, name: '订阅', kind: 'chatgpt-subscription' })
  expect(onboardingStatus(config, {}).title).toBe('还需要添加聊天模型')
  const subscription = { id: randomUUID(), connectionId: cloud, name: '云端', modelId: 'cloud', maxTokens: null, temperature: null }
  config.models.push(subscription)
  config.defaultModelProfileId = subscription.id
  expect(onboardingStatus(config, {}).title).toBe('模型缺少凭据')
  config.connections.push({ id: local, name: '本机', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'none' })
  const offline = { ...subscription, connectionId: local, name: '本地模型', modelId: 'local', id: randomUUID(), maxTokens: 512 }
  config.models.push(offline)
  expect(configuredModels(config, {})).toEqual([offline])
  expect(onboardingStatus(config, {}).title).toBe('请选择默认模型')
  expect(config.defaultModelProfileId).toBe(subscription.id)
  expect(onboardingStatus(config, { [cloud]: true }).selected).toEqual(subscription)
  config.defaultModelProfileId = ''
  expect(onboardingStatus(config, {}).selected).toBeUndefined()
  config.defaultModelProfileId = offline.id
  expect(onboardingStatus(config, {}).selected).toEqual(offline)
})
