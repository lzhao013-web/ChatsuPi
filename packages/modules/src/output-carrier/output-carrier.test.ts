import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { ModuleRegistry } from '@chatsupi/core/modules'
import { compileContext, entriesFor } from '@chatsupi/core/context'
import type { CustomEntry, Entity, Session } from '@chatsupi/core/chat-contracts'
import { outputCarrier } from './index'
import { contextText } from '../context-text'

function fixture(config: Record<string, unknown>) {
  const registry = new ModuleRegistry(); registry.register(outputCarrier)
  const instanceId = randomUUID()
  const entity: Entity = { id: randomUUID(), name: '调度测试', revision: 1, instances: [{ instanceId, moduleId: outputCarrier.moduleId, configVersion: 1, name: '传输', enabled: true, config }] }
  const entry: CustomEntry = { id: randomUUID(), source: { kind: 'custom' }, template: false, name: '用户输入', text: '用户原文 %ROLE%', enabled: true, mode: { kind: 'history', position: 'start', role: 'user' } }
  const session: Session = { id: randomUUID(), entityId: entity.id, title: '测试', version: 1,
    settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null }, messages: [],
    context: { entries: [entry], includedInstances: [instanceId], disabledTools: [], instanceStates: {}, variableOverrides: {} },
  }
  return { registry, entity, session }
}

it('普通上下文与传输字段共享一次宏状态，已展开的上下文不再次解释', async () => {
  const { entity, session, registry } = fixture({ ...outputCarrier.defaultConfig,
    description: '正文：{{getvar::name}}', contextPrefix: '{{setvar::phase::包装}}[', contextSuffix: ']',
    parameterDescription: '{{getvar::phase}}{{setvar::phase::参数}}', messages: [
      { role: 'user', content: '{{getvar::name}}/{{getvar::phase}}/%TOOL_NAME%', enabled: true },
      { role: 'user', content: '{{setvar::off::禁止}}', enabled: false },
    ],
  })
  const entry = session.context.entries[0] as CustomEntry
  entry.template = true; entry.text = '{{setvar::name::中文正文}}{{getvar::name}}\\{{incvar::unexpected}}'
  const compiled = await compileContext(entity, session, registry), carrier = compiled.outputCarrier!
  expect(carrier.tool.description).toContain('正文：中文正文')
  expect(carrier.tool.description).toContain('中文正文{{incvar::unexpected}}')
  expect(JSON.stringify(carrier.tool.parameters)).toContain('包装')
  expect(carrier.messages).toEqual([{ role: 'user', content: `中文正文/参数/${carrier.tool.name}` }])
  expect(compiled.macroVariables).toEqual({ name: '中文正文', phase: '参数' })
  expect(session.context.macroVariables).toBeUndefined()
})

it('跨午夜时上下文和传输模块共用同一时刻，下次编译重新取时', async () => {
  const { entity, session, registry } = fixture({ ...outputCarrier.defaultConfig,
    messages: [{ role: 'user', content: '{{now.time}} / {{now.datetime}}', enabled: true }],
  })
  const entry = session.context.entries[0] as CustomEntry
  entry.template = true; entry.text = '{{now.date}}'
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59))
    const pending = compileContext(entity, session, registry)
    vi.setSystemTime(new Date(2027, 0, 1, 0, 0, 5))
    const beforeMidnight = await pending
    expect(beforeMidnight.items[0].expandedText).toBe('2026-12-31')
    expect(beforeMidnight.outputCarrier?.messages[0].content).toBe('23:59:59 / 2026-12-31 23:59:59')
    const afterMidnight = await compileContext(entity, session, registry)
    expect(afterMidnight.items[0].expandedText).toBe('2027-01-01')
    expect(afterMidnight.outputCarrier?.messages[0].content).toBe('00:00:05 / 2027-01-01 00:00:05')
  } finally { vi.useRealTimers() }
})

it('旧传输配置默认字面模式，显式开启后才解释宏', async () => {
  const config = { description: '{{unknown}}', parameterDescription: '', systemPrompt: '系统', userPrompt: '用户' }
  const { entity, session, registry } = fixture(config)
  expect((await compileContext(entity, session, registry)).outputCarrier?.tool.description).toContain('{{unknown}}')
  entity.instances[0] = registry.normalize(entity.instances[0])
  entity.instances[0].config.template = true
  await expect(compileContext(entity, session, registry)).rejects.toThrow('未知模板变量')
})

it('保留多角色调度顺序与启停，包装按字面替换，范围准确指向原始上下文', async () => {
  const { registry, entity, session } = fixture({ ...outputCarrier.defaultConfig, description: '说明：%TOOL_NAME%',
    messages: [
      { role: 'system', content: '系统 %TOOL_NAME%', enabled: true }, { role: 'user', content: '请求', enabled: true },
      { role: 'assistant', content: '确认', enabled: true }, { role: 'user', content: '停用消息', enabled: false }, { role: 'user', content: '执行', enabled: true },
    ], contextPrefix: '<archive>', contextSuffix: '</archive>', messagePrefix: '[%ROLE%:%INDEX%/%TOTAL%:%IS_LAST_USER%]', messageSuffix: '</item>',
  })
  const before = structuredClone({ entity, session })
  const carrier = (await compileContext(entity, session, registry)).outputCarrier!
  expect(carrier.messages).toEqual([
    { role: 'system', content: `系统 ${carrier.tool.name}` }, { role: 'user', content: '请求' }, { role: 'assistant', content: '确认' }, { role: 'user', content: '执行' },
  ])
  expect(carrier.tool.description).toContain('<archive>[user:1/1:true]')
  expect(carrier.tool.description).toContain('用户原文 %ROLE%')
  expect(carrier.tool.description).toContain('</item></archive>')
  const range = carrier.ranges[0]
  expect(carrier.tool.description.slice(range.start, range.end)).toContain('用户原文 %ROLE%')
  expect({ entity, session }).toEqual(before)
})

it('无有效调度消息时明确报错，不静默补用户消息', async () => {
  for (const messages of [[], [{ role: 'user', content: ' ', enabled: true }], [{ role: 'user', content: '停用', enabled: false }]]) {
    const { entity, session, registry } = fixture({ ...outputCarrier.defaultConfig, messages })
    await expect(compileContext(entity, session, registry)).rejects.toThrow('没有有效调度消息')
  }
  const { entity, session, registry } = fixture({ ...outputCarrier.defaultConfig, messages: [{ role: 'assistant', content: '末条确认', enabled: true }] })
  expect((await compileContext(entity, session, registry)).outputCarrier?.messages).toEqual([{ role: 'assistant', content: '末条确认' }])
})

it('旧双提示配置可编译，并在编辑视图中展开成新格式，不改写原配置', async () => {
  const legacy = { description: '旧说明', parameterDescription: '旧字段', systemPrompt: '旧系统', userPrompt: '旧用户' }
  const { entity, session, registry } = fixture(legacy)
  const before = structuredClone(entity)
  const carrier = (await compileContext(entity, session, registry)).outputCarrier!
  expect(carrier.messages).toEqual([{ role: 'system', content: '旧系统' }, { role: 'user', content: '旧用户' }])
  const normalized = registry.normalize(entity.instances[0])
  expect(normalized.config.messages).toEqual([{ role: 'system', content: '旧系统', enabled: true }, { role: 'user', content: '旧用户', enabled: true }])
  expect(normalized.config).not.toHaveProperty('systemPrompt')
  registry.validate([normalized])
  expect(entity).toEqual(before)
})

it('传输模块只移动本次参与的上下文，停用可恢复，预览不修改历史与配置', async () => {
  const registry = new ModuleRegistry()
  registry.register(outputCarrier); registry.register(contextText)
  const entity: Entity = { id: randomUUID(), name: '测试', revision: 1, instances: [contextText, outputCarrier].map((definition) => ({
    instanceId: randomUUID(), moduleId: definition.moduleId, configVersion: definition.configVersion, config: { ...definition.defaultConfig }, enabled: true, name: definition.name,
  })) }
  entity.instances[0].config.text = '本轮的写作规则'
  const carrierId = entity.instances[1].instanceId
  const session: Session = { id: randomUUID(), entityId: entity.id, title: '测试', version: 1,
    settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null }, messages: [],
    context: { entries: entity.instances.flatMap((instance) => entriesFor(instance, registry)), includedInstances: entity.instances.map((item) => item.instanceId), disabledTools: [], instanceStates: {}, variableOverrides: {} },
  }
  const before = structuredClone({ session, entity })
  const compiled = await compileContext(entity, session, registry)
  expect(compiled.outputCarrier?.tool.description).toContain('本轮的写作规则')
  expect(compiled.outputCarrier?.messages.map((message) => message.role)).toEqual(['system', 'user'])
  expect(compiled.outputCarrier?.tool.name).toMatch(/^dispatch_stream_payload_[a-f0-9]{16}$/)
  expect(compiled.outputCarrier?.tool.name).not.toBe((await compileContext(entity, session, registry)).outputCarrier?.tool.name)
  expect({ session, entity }).toEqual(before)
  const native = { role: 'assistant' as const, api: 'openai-completions' as const, provider: 'test', model: 'test', timestamp: 0, stopReason: 'toolUse' as const,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    content: [{ type: 'thinking' as const, thinking: '不应当作为正文发送的思考', thinkingSignature: 'opaque' },
      { type: 'toolCall' as const, id: 'history', name: 'read', arguments: { path: 'note.txt' }, thoughtSignature: 'opaque' }],
  }
  const withHistory = await compileContext(entity, session, registry, { kind: 'append' }, [{
    id: 'history', runId: 'old', enabled: true, beforeMessageId: null, replyId: null, messages: [native],
  }])
  expect(withHistory.outputCarrier?.tool.description).toContain('note.txt')
  expect(withHistory.outputCarrier?.tool.description).not.toMatch(/opaque|不应当作为正文/)
  expect(native.content).toHaveLength(2)
  await expect(compileContext(entity, session, registry, { kind: 'append' }, [{
    id: 'history', runId: 'old', enabled: true, beforeMessageId: null, replyId: null, messages: [native, {
      role: 'toolResult', toolName: 'read', toolCallId: 'history', timestamp: 1, isError: false,
      content: [{ type: 'text', text: '预览' }, { type: 'image', mimeType: 'image/png', data: 'AQID' }],
    }],
  }])).rejects.toThrow('工具历史')
  session.context.instanceStates[carrierId] = false
  expect((await compileContext(entity, session, registry)).outputCarrier).toBeUndefined()
  session.context.instanceStates[carrierId] = true
  session.context.includedInstances = [entity.instances[0].instanceId]
  expect((await compileContext(entity, session, registry)).outputCarrier).toBeUndefined()
})
