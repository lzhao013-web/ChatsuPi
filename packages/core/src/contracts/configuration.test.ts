import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  globalConfigurationSchema, normalizeSessionSettings, resolveReplyDisplayMode, resolveSessionScope, resolveSessionSettings, sessionSettingsSchema,
  sessionThinkingOverride, withSessionThinkingOverride, type GlobalConfiguration,
} from './configuration'

function fixture() {
  const connectionId = randomUUID(), modelId = randomUUID(), personaId = randomUUID()
  const global = globalConfigurationSchema.parse({ schemaVersion: 1, revision: 1, hideExperimentalModules: true, defaultModelProfileId: modelId, defaultUserPersonaId: personaId,
    connections: [{ id: connectionId, name: '测试连接', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'none' }],
    models: [{ id: modelId, name: '配置 A', modelId: 'remote-model', connectionId, maxTokens: 256, temperature: null }], personas: [{ id: personaId, name: '用户 A', description: '背景' }] })
  return { global, settings: { modelProfileId: modelId, userPersonaId: personaId, workspaceDirectory: null } }
}
describe('全局资源与会话引用契约', () => {
  it('空配置可以创建离线会话，不能执行模型请求或接受悬空引用', () => {
    const { global, settings } = fixture()
    const empty = globalConfigurationSchema.parse({ ...global, connections: [], models: [], defaultModelProfileId: '' })
    const offline = sessionSettingsSchema.parse({ ...settings, modelProfileId: '' })
    expect(resolveSessionScope(empty, offline).userPersona?.name).toBe('用户 A')
    expect(() => resolveSessionSettings(empty, offline)).toThrow('请先为会话选择模型')
    expect(() => resolveSessionScope(empty, settings)).toThrow('模型已不存在')
    expect(() => globalConfigurationSchema.parse({ ...empty, defaultModelProfileId: randomUUID() })).toThrow('默认模型配置不存在')
    expect(resolveSessionScope(global, offline).modelProfileId).toBeUndefined()
  })
  it('语音预设按 ID 传入会话，拒绝重复 ID、悬空的默认选择及夹带凭据', () => {
    const { global, settings } = fixture()
    const preset = { id: randomUUID(), name: '晚班', provider: 'compatible', model: 'tts', baseUrl: 'https://example.test/v1' }
    const input = { ...global, speechPresets: [preset], defaultSpeechPresetId: preset.id }
    expect(resolveSessionSettings(globalConfigurationSchema.parse(input), settings).scope).toMatchObject({ speechPresets: [preset], defaultSpeechPresetId: preset.id })
    expect(() => globalConfigurationSchema.parse({ ...input, speechPresets: [preset, preset] })).toThrow('ID 重复')
    expect(() => globalConfigurationSchema.parse({ ...input, speechPresets: [] })).toThrow('默认语音预设不存在')
    for (const extra of [{ apiKey: 'test' }, { baseUrl: 'https://user:key@example.test/v1' }, { baseUrl: 'https://example.test/v1?token=test' }]) {
      expect(globalConfigurationSchema.safeParse({ ...input, speechPresets: [{ ...preset, ...extra }] }).success).toBe(false)
    }
  })
  it('旧配置无需随机源，新增时名称唯一、选项不重复且至少一项可以抽中', () => {
    const { global, settings } = fixture()
    expect(global.randomSources).toBeUndefined()
    const source = { id: randomUUID(), name: '天气', entries: [{ text: ' 晴 ' }, { text: '雨', weight: 0 }] }
    const parse = (...randomSources: unknown[]) => globalConfigurationSchema.parse({ ...global, randomSources })
    const { scope } = resolveSessionSettings(parse(source), settings)
    expect(scope.randomSources?.[0].entries).toEqual([{ text: '晴', weight: 1 }, { text: '雨', weight: 0 }])
    expect(() => parse(source, { ...source, id: randomUUID(), name: ' 天气' })).toThrow('名称')
    expect(() => parse(source, { ...source, name: '风向' })).toThrow('ID 重复')
    for (const name of ['', '通用词库', 'a::b', '{{name}}', 'a:']) expect(() => parse({ ...source, name })).toThrow()
    for (const weight of [-1, 0, 0.1, 1000001]) expect(() => parse({ ...source, entries: [{ text: '雨', weight }] })).toThrow()
    expect(() => parse({ ...source, entries: [{ text: '晴' }, { text: ' 晴' }] })).toThrow('重复')
  })
  it('读取旧的固定调整目标时不带入会话设置，新设置不再接受该字段', () => {
    const { settings } = fixture(), old = { ...settings, configurationTargetId: randomUUID() }
    expect(normalizeSessionSettings(old)).toEqual(settings)
    expect(sessionSettingsSchema.safeParse(old).success).toBe(false)
  })
  it('旧全局配置默认隐藏实验性模块，允许明确关闭', () => {
    const { global } = fixture()
    const legacy = { ...global, hideExperimentalModules: undefined }
    expect(globalConfigurationSchema.parse(JSON.parse(JSON.stringify(legacy))).hideExperimentalModules).toBe(true)
    expect(globalConfigurationSchema.parse({ ...global, hideExperimentalModules: false }).hideExperimentalModules).toBe(false)
    expect(globalConfigurationSchema.safeParse({ ...global, hideExperimentalModules: 'false' }).success).toBe(false)
  })
  it('旧全局配置默认关闭工具自动批准，只有布尔值 true 才能开启', () => {
    const { global } = fixture()
    expect(global.autoApproveAllTools).toBe(false)
    expect(globalConfigurationSchema.parse({ ...global, autoApproveAllTools: true }).autoApproveAllTools).toBe(true)
    expect(globalConfigurationSchema.safeParse({ ...global, autoApproveAllTools: 'true' }).success).toBe(false)
  })
  it('旧全局配置启用自动标题和回复通知，并保留显式关闭', () => {
    const { global } = fixture()
    expect(globalConfigurationSchema.parse({ ...global, chatPreferences: undefined }).chatPreferences)
      .toEqual({ sendShortcut: 'enter', autoSessionTitle: true, notifyReplyCompleted: true, notifyToolApproval: true })
    expect(globalConfigurationSchema.parse({ ...global, chatPreferences: { sendShortcut: 'modifier-enter', autoSessionTitle: false } }).chatPreferences)
      .toEqual({ sendShortcut: 'modifier-enter', autoSessionTitle: false, notifyReplyCompleted: true, notifyToolApproval: true })
    expect(globalConfigurationSchema.parse({ ...global, chatPreferences: { notifyReplyCompleted: false, notifyToolApproval: false } }).chatPreferences)
      .toMatchObject({ notifyReplyCompleted: false, notifyToolApproval: false })
    expect(globalConfigurationSchema.parse({ ...global, chatPreferences: { hideHomeGuide: true } }).chatPreferences.hideHomeGuide).toBe(true)
    expect(globalConfigurationSchema.safeParse({ ...global, chatPreferences: { hideHomeGuide: 'true' } }).success).toBe(false)
    expect(globalConfigurationSchema.safeParse({ ...global, chatPreferences: { sendShortcut: 'shift-enter' } }).success).toBe(false)
  })
  it('快捷列表允许使用部分模型 ID 排序和折叠，拒绝重复或不存在的引用', () => {
    const { global, settings: { modelProfileId } } = fixture()
    const secondId = randomUUID()
    global.models.push({ ...global.models[0], id: secondId })
    expect(global.modelPicker).toBeUndefined()
    const modelPicker = [{ modelProfileId: secondId, folded: true }]
    expect(globalConfigurationSchema.parse({ ...global, modelPicker }).modelPicker).toEqual(modelPicker)
    expect(globalConfigurationSchema.safeParse({ ...global, modelPicker: [{ modelProfileId }, { modelProfileId }] }).success).toBe(false)
    expect(globalConfigurationSchema.safeParse({ ...global, modelPicker: [{ modelProfileId: randomUUID() }] }).success).toBe(false)
  })
  it('旧全局配置缺省预算即不限制，支持独立设置和清空预算', () => {
    const { global } = fixture()
    expect(globalConfigurationSchema.parse(global)).not.toHaveProperty('runBudget')
    for (const runBudget of [{}, { requests: 1 }, { calls: 16 }, { milliseconds: 180_000 }, { requestMilliseconds: 120_000 }, { toolMilliseconds: 90_000 }, { requests: 8, calls: 16, milliseconds: 2_147_483_647, requestMilliseconds: 2_147_483_647, toolMilliseconds: 2_147_483_647 }]) {
      expect(globalConfigurationSchema.parse({ ...global, runBudget }).runBudget).toEqual(runBudget)
    }
  })
  it('预算拒绝零、负数、小数、非数值、未知字段和溢出的定时器', () => {
    const { global } = fixture()
    for (const key of ['requests', 'calls', 'milliseconds', 'requestMilliseconds', 'toolMilliseconds']) for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '8', null]) {
      expect(globalConfigurationSchema.safeParse({ ...global, runBudget: { [key]: value } }).success).toBe(false)
    }
    for (const runBudget of [null, { milliseconds: 2_147_483_648 }, { requestMilliseconds: 2_147_483_648 }, { toolMilliseconds: 2_147_483_648 }, { unknownTimeout: 1000 }]) {
      expect(globalConfigurationSchema.safeParse({ ...global, runBudget }).success).toBe(false)
    }
  })
  it('会话只选择资源，运行时解析出模型参数和人设，不改写引用', () => {
    const { global, settings } = fixture()
    globalConfigurationSchema.parse(global)
    const before = structuredClone(settings), resolved = resolveSessionSettings(global, settings)
    expect(resolved.model.maxTokens).toBe(256); expect(resolved.scope.userPersona?.name).toBe('用户 A')
    global.models[0].maxTokens = 128; global.personas[0].name = '用户 B'
    expect(resolveSessionSettings(global, settings).model.maxTokens).toBe(128)
    expect(settings).toEqual(before); expect(resolved.scope.userPersona?.id).toBe(settings.userPersonaId)
  })
  it('请求方式按模型配置保存，旧配置不补字段且会话不能覆盖', () => {
    const { global, settings } = fixture()
    expect(resolveSessionSettings(global, settings).model).not.toHaveProperty('requestMode')
    global.models[0].requestMode = 'non-streaming'
    const saved = globalConfigurationSchema.parse(JSON.parse(JSON.stringify(global)))
    expect(resolveSessionSettings(saved, settings).model.requestMode).toBe('non-streaming')
    expect(sessionSettingsSchema.safeParse({ ...settings, requestMode: 'non-streaming' }).success).toBe(false)
    expect(globalConfigurationSchema.safeParse({ ...saved, models: [{ ...saved.models[0], requestMode: 'auto' }] }).success).toBe(false)
  })
  it('场景会话背景只保存图片 ID，修改其他设置时保留，不进入模型请求', () => {
    const { global, settings } = fixture()
    const sceneBackgroundId = randomUUID()
    const custom = sessionSettingsSchema.parse({ ...settings, sceneBackgroundId })
    expect(withSessionThinkingOverride(custom, 'auto').sceneBackgroundId).toBe(sceneBackgroundId)
    expect(resolveSessionSettings(global, custom)).toEqual(resolveSessionSettings(global, settings))
    expect(sessionSettingsSchema.safeParse({ ...settings, sceneBackgroundId: 'file:///picture.png' }).success).toBe(false)
  })
  it('回复展示默认按顺序，显式会话选择优先于实体且不进入模型设置', () => {
    const { global, settings } = fixture()
    const inherited = sessionSettingsSchema.parse(settings)
    expect(inherited).not.toHaveProperty('replyDisplayMode')
    expect(resolveReplyDisplayMode(undefined, inherited.replyDisplayMode)).toBe('chronological')
    expect(resolveReplyDisplayMode('compact', inherited.replyDisplayMode)).toBe('compact')
    const bodyFirst = sessionSettingsSchema.parse({ ...settings, replyDisplayMode: 'body-first' })
    expect(resolveReplyDisplayMode('compact', bodyFirst.replyDisplayMode)).toBe('body-first')
    expect(resolveSessionSettings(global, bodyFirst)).toEqual(resolveSessionSettings(global, inherited))
    const overridden = sessionSettingsSchema.parse({ ...settings, replyDisplayMode: 'chronological' })
    expect(resolveReplyDisplayMode('compact', overridden.replyDisplayMode)).toBe('chronological')
    expect(withSessionThinkingOverride(overridden, 'auto').replyDisplayMode).toBe('chronological')
    expect(resolveSessionSettings(global, overridden)).toEqual(resolveSessionSettings(global, inherited))
    expect(sessionSettingsSchema.safeParse({ ...settings, replyDisplayMode: 'assistant' }).success).toBe(false)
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
  it('远程 HTTP 需显式授权，连接地址和配置不接受明文凭据，空目录转为未配置', () => {
    const { global, settings } = fixture()
    global.connections[0].baseUrl = 'http://192.0.2.1:8080/v1'
    expect(globalConfigurationSchema.safeParse(global).success).toBe(false)
    global.connections[0].allowInsecureHttp = true
    expect(globalConfigurationSchema.safeParse(global).success).toBe(true)
    const connection = global.connections[0]
    for (const baseUrl of ['https://user:secret@example.com/v1', 'https://example.com/v1?key=secret']) {
      expect(globalConfigurationSchema.safeParse({ ...global, connections: [{ ...connection, baseUrl }] }).success).toBe(false)
    }
    expect(globalConfigurationSchema.safeParse({ ...global, connections: [{ ...connection, apiKey: 'not-real' }] }).success).toBe(false)
    expect(sessionSettingsSchema.parse({ ...settings, workspaceDirectory: '  ' }).workspaceDirectory).toBeNull()
  })
  it('请求代理归属模型连接，允许 HTTP(S) 地址但拒绝内嵌凭据和额外路径', () => {
    const { global, settings } = fixture()
    expect(resolveSessionSettings(global, settings).connection.proxyUrl).toBeUndefined()
    for (const proxyUrl of ['http://127.0.0.1:7890', 'https://proxy.example:443/', 'http://[::1]:7890']) {
      global.connections[0].proxyUrl = proxyUrl
      const parsed = globalConfigurationSchema.parse(global)
      expect(resolveSessionSettings(parsed, settings).connection.proxyUrl).toBe(proxyUrl)
      expect(resolveSessionSettings(parsed, settings).model.provider).not.toHaveProperty('proxyUrl')
    }
    for (const proxyUrl of ['socks5://127.0.0.1:7890', 'http://user:password@proxy.example', 'http://proxy.example/a/..', 'http://proxy.example?secret=1', 'http://proxy.example#']) {
      global.connections[0].proxyUrl = proxyUrl
      expect(globalConfigurationSchema.safeParse(global).success).toBe(false)
    }
  })
  it('网页代理在所有实体共用的运行范围内生效，不继承或改写模型连接代理', () => {
    const { global, settings } = fixture()
    global.connections[0].proxyUrl = 'https://model-proxy.example'
    expect(resolveSessionSettings(global, settings).scope.webProxyUrl).toBeUndefined()
    const webProxyUrl = 'http://127.0.0.1:7890'
    const { scope, connection } = resolveSessionSettings(globalConfigurationSchema.parse({ ...global, webProxyUrl }), settings)
    expect(scope.webProxyUrl).toBe(webProxyUrl)
    expect(connection.proxyUrl).toBe('https://model-proxy.example')
    expect(globalConfigurationSchema.safeParse({ ...global, webProxyUrl: 'http://user:pass@proxy.example' }).success).toBe(false)
  })
  it('思考强度按模型分别保存会话覆盖，切模型互不串味且兼容迁移旧单字段', () => {
    const { global, settings } = fixture()
    const secondModelId = randomUUID()
    global.models.push({ ...global.models[0], id: secondModelId, name: '配置 B', modelId: 'model-b' })
    expect(resolveSessionSettings(global, settings).model).not.toHaveProperty('thinkingLevel')
    global.models[0].thinkingLevel = 'high'
    global.models[0].capabilities = { thinkingControl: 'chat-template' }
    expect(globalConfigurationSchema.parse(global).models[0].thinkingLevel).toBe('high')
    expect(resolveSessionSettings(global, settings).model.thinkingLevel).toBe('high')

    const modelAOff = withSessionThinkingOverride(settings, 'off')
    expect(resolveSessionSettings(global, modelAOff).model.thinkingLevel).toBe('off')
    const modelAAuto = withSessionThinkingOverride(settings, 'auto')
    expect(resolveSessionSettings(global, modelAAuto).model).not.toHaveProperty('thinkingLevel')

    // 切到模型 B 时不把模型 A 的覆盖带过去；给模型 B 单独设置后切回模型 A 仍保留原覆盖
    const switchedToB = { ...modelAOff, modelProfileId: secondModelId }
    expect(sessionThinkingOverride(switchedToB)).toBeUndefined()
    expect(resolveSessionSettings(global, switchedToB).model).not.toHaveProperty('thinkingLevel')
    const modelBMedium = withSessionThinkingOverride(switchedToB, 'medium')
    expect(resolveSessionSettings(global, modelBMedium).model.thinkingLevel).toBe('medium')
    const backToA = { ...modelBMedium, modelProfileId: settings.modelProfileId }
    expect(sessionThinkingOverride(backToA)).toBe('off')
    expect(resolveSessionSettings(global, backToA).model.thinkingLevel).toBe('off')

    // 清空所有模型覆盖后不残留空 thinkingLevels 对象
    const clearedA = withSessionThinkingOverride(backToA, undefined)
    const clearedAll = withSessionThinkingOverride(clearedA, undefined, secondModelId)
    expect(clearedAll).not.toHaveProperty('thinkingLevels')

    expect(sessionSettingsSchema.safeParse({ ...settings, thinkingLevel: 'auto' }).success).toBe(false)
    expect(sessionSettingsSchema.safeParse({ ...settings, thinkingLevels: { [settings.modelProfileId]: 'turbo' } }).success).toBe(false)
  })
})
