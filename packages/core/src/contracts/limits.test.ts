import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { chatCommandSchema } from './chat'
import { globalConfigurationSchema } from './configuration'
import { presetLibrarySchema, type GlobalPreset } from './presets'
import { probeConfigSchema } from './probe'

const id = () => randomUUID()
const longText = '长正文'.repeat(40000)

describe('容量不再作为业务数量上限', () => {
  it('发送、插入、编辑、排除长消息与自定义上下文使用相同正文契约', () => {
    const target = { sessionId: id(), version: 1 }, messageId = id()
    for (const input of [
      { type: 'send', ...target, text: longText },
      { type: 'message.insert', ...target, text: longText, role: 'assistant' },
      { type: 'message.save', ...target, messageId, text: longText, role: 'assistant', enabled: false },
      { type: 'custom.create', ...target, name: '长资料', text: longText, enabled: true, mode: { kind: 'system' } },
      { type: 'entry.save', ...target, entryId: id(), override: longText, enabled: false, mode: { kind: 'system' } },
    ]) expect(chatCommandSchema.safeParse(input).success).toBe(true)
  })
  it('允许超过 64 个实例和 512 个预设，身份规则仍保留', () => {
    const modules = Array.from({ length: 65 }, () => ({ templateId: id(), moduleId: 'text-reference', name: '资料', configVersion: 1, config: { text: longText }, enabled: true }))
    const presets: GlobalPreset[] = Array.from({ length: 513 }, () => ({ id: id(), revision: 1, name: '预设', description: '', modules: [] }))
    presets[0].modules = modules
    expect(presetLibrarySchema.safeParse({ schemaVersion: 1, revision: 1, presets }).success).toBe(true)
    const instances = modules.map(({ templateId, ...item }) => ({ ...item, instanceId: templateId }))
    expect(chatCommandSchema.safeParse({ type: 'entity.save', id: id(), revision: 1, name: '资料集合', instances, confirmedRemovedIds: [], confirmedSessionIds: [] }).success).toBe(true)
  })
  it('连接、人设和模型配置超过旧数量上限，长用户背景可以保存', () => {
    const connections = Array.from({ length: 257 }, () => ({ id: id(), name: '连接', kind: 'anthropic' }))
    const models = Array.from({ length: 513 }, () => ({ id: id(), name: '模型', connectionId: connections[0].id, modelId: 'future-model', maxTokens: 65536, temperature: null }))
    const personas = Array.from({ length: 257 }, () => ({ id: id(), name: '用户', description: longText }))
    expect(globalConfigurationSchema.safeParse({ schemaVersion: 1, revision: 1, defaultModelProfileId: models[0].id, defaultUserPersonaId: personas[0].id, connections, models, personas }).success).toBe(true)
  })
  it('技术验证台同步接受长正文和大输出', () => {
    expect(probeConfigSchema.safeParse({ provider: { kind: 'anthropic', modelId: 'future-model' }, systemEnabled: true, system: longText, user: longText, assistant: longText, annotation: longText, history: 'assistant', maxTokens: 65536 }).success).toBe(true)
  })
})
