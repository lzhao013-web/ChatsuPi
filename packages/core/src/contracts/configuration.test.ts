import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { globalConfigurationSchema, resolveSessionSettings, sessionSettingsSchema, type GlobalConfiguration } from './configuration'

function fixture() {
  const connectionId = randomUUID(), modelId = randomUUID(), personaId = randomUUID()
  const global: GlobalConfiguration = { schemaVersion: 1, revision: 1, defaultModelProfileId: modelId, defaultUserPersonaId: personaId,
    connections: [{ id: connectionId, name: '测试连接', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'none' }],
    models: [{ id: modelId, name: '配置 A', modelId: 'remote-model', connectionId, maxTokens: 256, temperature: null }], personas: [{ id: personaId, name: '用户 A', description: '背景' }] }
  return { global, settings: { modelProfileId: modelId, userPersonaId: personaId, workspaceDirectory: null } }
}
describe('全局资源与会话引用契约', () => {
  it('会话只选择资源，运行时解析出模型参数和人设，不改写引用', () => {
    const { global, settings } = fixture()
    globalConfigurationSchema.parse(global)
    const before = structuredClone(settings), resolved = resolveSessionSettings(global, settings)
    expect(resolved.model.maxTokens).toBe(256); expect(resolved.scope.userPersona?.name).toBe('用户 A')
    global.models[0].maxTokens = 128; global.personas[0].name = '用户 B'
    expect(resolveSessionSettings(global, settings).model.maxTokens).toBe(128)
    expect(settings).toEqual(before); expect(resolved.scope.userPersona?.id).toBe(settings.userPersonaId)
  })
  it('会话不能塞入自定义模型、凭据或生成人设正文', () => {
    const { settings } = fixture()
    for (const extra of [{ model: {} }, { temperature: 0.5 }, { apiKey: 'not-real' }, { persona: {} }]) expect(sessionSettingsSchema.safeParse({ ...settings, ...extra }).success).toBe(false)
  })
  it('全局重复身份、失效连接和失效默认资源明确拒绝', () => {
    for (const mutate of [
      (config: GlobalConfiguration) => config.models.push(config.models[0]),
      (config: GlobalConfiguration) => { config.models[0].connectionId = randomUUID() },
      (config: GlobalConfiguration) => { config.defaultModelProfileId = randomUUID() },
      (config: GlobalConfiguration) => { config.defaultUserPersonaId = randomUUID() },
    ]) { const { global } = fixture(); mutate(global); expect(globalConfigurationSchema.safeParse(global).success).toBe(false) }
  })
  it('不存在的会话引用不会自动挑选其他资源，人设可明确不选择', () => {
    const { global, settings } = fixture()
    expect(() => resolveSessionSettings(global, { ...settings, modelProfileId: randomUUID() })).toThrow('模型')
    expect(() => resolveSessionSettings(global, { ...settings, userPersonaId: randomUUID() })).toThrow('人设')
    expect(resolveSessionSettings(global, { ...settings, userPersonaId: null }).scope.userPersona).toBeNull()
  })
  it('远程 HTTP 需显式授权，配置不接受明文 Key，空目录转为未配置', () => {
    const { global, settings } = fixture()
    global.connections[0].baseUrl = 'http://192.0.2.1:8080/v1'
    expect(globalConfigurationSchema.safeParse(global).success).toBe(false)
    global.connections[0].allowInsecureHttp = true
    expect(globalConfigurationSchema.safeParse(global).success).toBe(true)
    expect(globalConfigurationSchema.safeParse({ ...global, connections: [{ ...global.connections[0], apiKey: 'not-real' }] }).success).toBe(false)
    expect(sessionSettingsSchema.parse({ ...settings, workspaceDirectory: '  ' }).workspaceDirectory).toBeNull()
  })
})
