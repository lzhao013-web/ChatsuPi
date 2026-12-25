import type { Page } from '@playwright/test'
import type { ModelSettings } from '@chatsupi/core/model'
import { randomUUID } from 'node:crypto'

/** 测试通过正式全局资源命令建立连接和模型，不保留旧版 model.save 兼容入口。 */
export async function configureModel(page: Page, settings: ModelSettings, sessionId: string | null = null) {
  const { modelId, ...provider } = settings.provider
  const connectionId = randomUUID(), id = randomUUID()
  await page.evaluate(async ({ provider, modelId, connectionId, id, settings, sessionId }) => {
    const state = await window.chatsupiChat.load(sessionId), config = state.global
    // 默认只访问测试指定的模型地址，不下载外部分词词表。
    config.chatPreferences.downloadTokenizers = false
    config.connections.push({ id: connectionId, name: '测试连接', ...provider })
    config.models.push({ id, name: '测试模型', connectionId, modelId, maxTokens: settings.maxTokens, temperature: settings.temperature, ...(settings.requestMode ? { requestMode: settings.requestMode } : {}), ...(settings.capabilities ? { capabilities: settings.capabilities } : {}) })
    if (!sessionId) config.defaultModelProfileId = id
    await window.chatsupiChat.command({ type: 'global.save', config })
    if (state.session) await window.chatsupiChat.command({ type: 'session.settings', sessionId: state.session.id, version: state.session.version, settings: { ...state.session.settings, modelProfileId: id } })
  }, { provider, modelId, connectionId, id, settings, sessionId })
  return id
}
export async function createDefaultPersona(page: Page, name = '测试用户', description = '测试身份') {
  const persona = { id: randomUUID(), name, description }
  await page.evaluate(async persona => {
    const { global: config } = await window.chatsupiChat.load(null)
    config.personas.push(persona)
    config.defaultUserPersonaId = persona.id
    await window.chatsupiChat.command({ type: 'global.save', config })
  }, persona)
  return persona.id
}

export async function configureRpOpening(page: Page) {
  await page.evaluate(async () => {
    const { presets } = await window.chatsupiChat.load(null)
    const { id, revision, name, description, modules } = presets.find(item => item.id === 'rp')!
    Object.assign(modules[0].config, { name: '测试角色', opening: '{{char}}：你好，{{user}}。' })
    modules[2].config.text = '以 {{char}} 的身份与 {{user}} 对话。'
    await window.chatsupiChat.command({ type: 'preset.save', id, revision, content: { name, description, modules } })
  })
}

export async function changeDefaultPersona(page: Page, name: string, description?: string) {
  await page.evaluate(async ({ name, description }) => {
    const { global: config } = await window.chatsupiChat.load(null)
    const persona = config.personas.find((item) => item.id === config.defaultUserPersonaId)!
    persona.name = name
    if (description !== undefined) persona.description = description
    await window.chatsupiChat.command({ type: 'global.save', config })
  }, { name, description })
}
