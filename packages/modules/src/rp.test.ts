import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { CustomEntry, Entity, ModuleEntry, Session, VariableBinding } from '@chatsupi/core/chat-contracts'
import { ModuleRegistry } from '@chatsupi/core/modules'
import { compileContext, entriesFor, previewContext } from '@chatsupi/core/context'
import { renderTemplate, templateReferences } from '@chatsupi/core/templates'
import { initializeMessages } from '../../core/src/runtime/initialize'
import { updateContext } from '../../core/src/context/edit'
import { instantiatePreset } from '@chatsupi/core/presets'
import { rpPreset } from '../../../apps/desktop/src/presets/rp'
import { character, instructions, textReference, userPersona } from './index'

function setup() {
  const registry = new ModuleRegistry({ userPersona: { id: randomUUID(), name: '阿遥', description: '同行的伙伴。' }, workspaceDirectory: null })
  registry.register(character); registry.register(userPersona); registry.register(instructions); registry.register(textReference)
  const entity: Entity = { id: randomUUID(), name: '实体显示名称', revision: 1, instances: instantiatePreset(rpPreset) }
  const session: Session = { id: randomUUID(), entityId: entity.id, title: '会话', version: 1, settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null }, messages: [],
    context: { includedInstances: entity.instances.map((item) => item.instanceId), disabledTools: [], entries: entity.instances.flatMap((instance) => entriesFor(instance, registry)), instanceStates: {}, variableOverrides: {} } }
  const compile = () => compileContext(entity, session, registry)
  const initialize = () => initializeMessages(entity, session, registry)
  return { registry, entity, session, compile, initialize }
}
const binding = (name: 'char' | 'user', value: string): VariableBinding => ({ name, value, defaultValue: value, overridden: false, active: true, instanceId: randomUUID(), moduleId: 'test', label: name })

describe('白名单名称模板', () => {
  it('仅替换两个变量，替换值不递归，转义无需有效绑定', () => {
    expect(renderTemplate('{{char}} 对 {{user}} 说话', [binding('char', '{{user}}'), binding('user', '阿遥')])).toBe('{{user}} 对 阿遥 说话')
    expect(renderTemplate(String.raw`\{{char}} 与 \{{user}}`, [])).toBe('{{char}} 与 {{user}}')
  })
  it('不借助会话绑定即可识别未转义的引用并去重', () => {
    expect(templateReferences(String.raw`{{char}} 与 \{{user}} 说话：{{char}}`)).toEqual(new Set(['char']))
    expect(() => templateReferences('{{user}} 说 {{unknown}}')).toThrow('未知模板变量 {{unknown}}')
  })
  it.each(['{{other}}', '{{}}', '{{ char }}', '{{1 + 1}}', String.raw`\{{other}}`])('未知或非白名单表达 %s 明确失败', (source) => {
    expect(() => renderTemplate(source, [])).toThrow('未知模板变量')
  })
  it('缺失、空值和重复提供者明确报错，停用绑定不能参与', () => {
    expect(() => renderTemplate('{{char}}', [])).toThrow('缺少变量')
    expect(() => renderTemplate('{{user}}', [binding('user', '  ')])).toThrow('有效名称为空')
    expect(() => renderTemplate('{{char}}', [{ ...binding('char', '林'), active: false }])).toThrow('缺少变量')
    expect(() => renderTemplate('{{char}}', [binding('char', '林'), binding('char', '岚')])).toThrow('重复提供者')
  })
})

describe('实际 RP 模块与初始化', () => {
  it('预设装配四类独立实例，角色和人设分别限制单实例', () => {
    const { entity, registry } = setup()
    expect(entity.instances.map((instance) => instance.moduleId)).toEqual(['character', 'user-persona', 'instructions', 'text-reference'])
    expect(() => registry.validate(entity.instances)).not.toThrow()
    for (const instance of entity.instances.slice(0, 2)) expect(() => registry.validate([...entity.instances, { ...instance, instanceId: randomUUID() }])).toThrow('不允许重复')
    expect(() => registry.validate([...entity.instances, { ...entity.instances[3], instanceId: randomUUID() }])).not.toThrow()
    const second = instantiatePreset(rpPreset)
    expect(second.some((instance) => entity.instances.some((original) => original.instanceId === instance.instanceId))).toBe(false)
    second[0].config.description = '改动'
    expect(entity.instances[0].config.description).not.toBe('改动')
  })
  it('角色与用户人设校验字段类型、名称长度和未知字段', () => {
    const { entity, registry } = setup()
    for (const instance of entity.instances.slice(0, 2)) {
      expect(() => registry.validate([{ ...instance, config: { ...instance.config, description: 42 } }])).toThrow()
      expect(() => registry.validate([{ ...instance, config: { ...instance.config, name: '名'.repeat(121) } }])).toThrow()
      expect(() => registry.validate([{ ...instance, config: { ...instance.config, script: '禁止的配置字段' } }])).toThrow()
    }
  })
  it('开场白展开一次，记录声明与配置来源，不关联模型运行', () => {
    const { entity, session, initialize, compile } = setup()
    initialize()
    const message = session.messages[0]
    expect(session.messages).toHaveLength(1)
    expect(message).toMatchObject({ author: 'initial', runId: null, text: '林抬起头：“阿遥，你来了。”', status: 'complete' })
    if (message.author !== 'initial') throw new Error('缺少来源')
    expect(message.initialization).toMatchObject({ instanceId: entity.instances[0].instanceId, moduleId: 'character', initialMessageId: 'opening', template: '{{char}}抬起头：“{{user}}，你来了。”' })
    expect(message.initialization.bindings.map((item) => item.name)).toEqual(['char', 'user'])
    expect(compile().messages.filter((item) => item.content === message.text)).toHaveLength(1)
    expect(compile().messages[0].content).not.toContain('抬起头')
  })
  it.each(['', '   '])('开场白为 %j 时不插入空消息，不要求缺失 user 名称', (opening) => {
    const { entity, session, initialize } = setup()
    entity.instances[0].config.opening = opening; entity.instances[1].enabled = false
    initialize(); expect(session.messages).toHaveLength(0)
  })
  it('停用角色不初始化，启用开场白引用缺失变量时拒绝初始化', () => {
    const first = setup(); first.entity.instances[0].enabled = false
    first.initialize(); expect(first.session.messages).toHaveLength(0)
    const second = setup(); second.entity.instances[1].enabled = false
    expect(second.initialize).toThrow('缺少变量 {{user}}')
    expect(second.session.messages).toHaveLength(0)
  })
  it('四类模块同时贡献，资料默认字面文字，角色与人设不是隐藏指令', () => {
    const { entity, compile } = setup()
    entity.instances[3].config.text = '资料中的 {{char}} 不默认展开'
    const compiled = compile()
    expect(compiled.messages[0].content).toContain('角色名称：林')
    expect(compiled.messages[0].content).toContain('用户称呼：阿遥')
    expect(compiled.messages[0].content).toContain('以 林 的身份与 阿遥')
    expect(compiled.messages[1].content).toContain('{{char}}')
    expect(compiled.items.filter((item) => item.excluded === null)).toHaveLength(4)
    entity.instances.forEach((instance) => { instance.enabled = false })
    expect(compile().messages).toEqual([])
  })
  it('名称与正文覆盖先应用，恢复正文不改变名称或模板模式', () => {
    const { entity, session, registry, compile } = setup()
    const entry = session.context.entries[2] as ModuleEntry
    session.context.variableOverrides[entity.instances[0].instanceId] = { char: '岚' }
    session.context.variableOverrides[entity.instances[1].instanceId] = { user: '小舟' }
    entry.override = '{{char}} 只回复 {{user}}。'
    const compiled = compile()
    expect(compiled.items.find((item) => item.entryId === entry.id)).toMatchObject({ templateText: '{{char}} 只回复 {{user}}。', expandedText: '岚 只回复 小舟。', text: '岚 只回复 小舟。' })
    expect(compiled.bindings[0]).toMatchObject({ defaultValue: '林', value: '岚', overridden: true })
    entry.template = false
    updateContext(session, entity, registry, { type: 'entry.reset', sessionId: session.id, version: session.version, entryId: entry.id, field: 'content' }, () => {})
    expect(entry.template).toBe(false); expect(session.context.variableOverrides[entity.instances[0].instanceId]).toEqual({ char: '岚' })
    expect(compile().messages[0].content).toContain('以 {{char}} 的身份')
    updateContext(session, entity, registry, { type: 'entry.reset', sessionId: session.id, version: session.version, entryId: entry.id, field: 'template' }, () => {})
    expect(compile().messages[0].content).toContain('以 岚 的身份')
  })
  it('改名不重写开场白、普通消息或既有初始化来源', () => {
    const { entity, session, compile, initialize } = setup(); initialize()
    const original = structuredClone(session.messages[0])
    entity.name = '仅改显示名'; entity.instances[0].config.name = '新默认名'
    session.context.variableOverrides[entity.instances[0].instanceId] = { char: '会话名' }
    session.messages[0].text = '人工编辑 {{char}}'
    expect(compile().messages.at(-1)?.content).toBe('人工编辑 {{char}}')
    expect(compile().messages[0].content).toContain('角色名称：会话名')
    expect(session.messages[0].author === 'initial' && session.messages[0].initialization).toEqual(original.author === 'initial' && original.initialization)
  })
  it('停用条目不展开未知变量，缺失变量只阻断实际启用的模板', () => {
    const { session, compile } = setup()
    const entry = session.context.entries[2] as ModuleEntry
    entry.override = '{{unknown}}'; entry.enabled = false
    expect(compile().messages[0].content).not.toContain('unknown')
    entry.enabled = true
    expect(compile).toThrow('未知模板变量')
    entry.template = false
    expect(compile().messages[0].content).toContain('{{unknown}}')
  })
  it('资料和自定义条目显式开启后展开，普通消息改作系统指令也不重复展开', () => {
    const { entity, session, compile, initialize } = setup(); initialize()
    entity.instances[3].config.text = '资料 {{user}}'
    ;(session.context.entries[3] as ModuleEntry).template = true
    const custom: CustomEntry = { id: randomUUID(), source: { kind: 'custom' }, name: '自定义', text: '说明 {{char}}', enabled: true, template: true, mode: { kind: 'history', position: 'end', role: 'user' } }
    session.context.entries.push(custom)
    session.messages[0].text = '普通消息 {{char}}'
    session.context.entries.find((entry) => entry.source.kind === 'message')!.mode = { kind: 'system' }
    expect(compile().messages[0].content).toContain('普通消息 {{char}}')
    expect(compile().messages[1].content).toContain('资料 阿遥')
    expect(compile().messages.at(-1)?.content).toContain('说明 林')
  })
  it('关闭贡献正文不关闭实例名称，关闭实例才停用名称，空覆盖不恢复默认', () => {
    const { entity, session, compile } = setup()
    session.context.entries[1].enabled = false
    expect(compile().messages[0].content).toContain('与 阿遥')
    session.context.variableOverrides[entity.instances[1].instanceId] = { user: '' }
    expect(compile).toThrow('有效名称为空')
    session.context.variableOverrides[entity.instances[1].instanceId] = { user: '小舟' }
    session.context.instanceStates[entity.instances[1].instanceId] = false
    expect(compile).toThrow('缺少变量 {{user}}')
  })
  it('核心不猜测同名变量优先级，预览保留可编辑条目', () => {
    const { registry, entity, session } = setup()
    registry.register({ moduleId: 'duplicate', name: '重复提供者', version: '1', configVersion: 1, repeatable: true, configSchema: z.object({}), defaultConfig: {}, editor: { description: '测试', category: 'content', fields: [], hints: [], variables: [] },
      contributeContext: () => [{ contributionId: 'body', name: '正文', text: '普通说明', mode: { kind: 'system' }, template: false }], contributeVariables: () => [{ name: 'char', value: '第二名称' }] })
    const instance = { instanceId: randomUUID(), moduleId: 'duplicate', name: '重复实例', configVersion: 1, config: {}, enabled: true }
    entity.instances.push(instance); session.context.includedInstances.push(instance.instanceId); session.context.entries.push(...entriesFor(instance, registry))
    const preview = previewContext(entity, session, registry)
    expect(preview.ok).toBe(false)
    expect(!preview.ok && preview.error).toContain('重复提供者')
    expect(!preview.ok && preview.items).toHaveLength(5)
    session.context.instanceStates[instance.instanceId] = false
    expect(previewContext(entity, session, registry).ok).toBe(true)
  })
  it('普通预览与请求不再调用初始消息声明', () => {
    const { registry, entity, session } = setup()
    const initialize = vi.fn(() => [{ initialMessageId: 'initial', role: 'assistant' as const, text: '一次性内容', template: false }])
    registry.register({ moduleId: 'initial-test', name: '初始化测试', version: '1', configVersion: 1, repeatable: false, configSchema: z.object({}), defaultConfig: {}, editor: { description: '测试', category: 'content', fields: [], hints: [], variables: [] },
      contributeContext: () => [{ contributionId: 'body', name: '正文', text: '说明', mode: { kind: 'system' }, template: false }], contributeInitialMessages: initialize })
    const instance = { instanceId: randomUUID(), moduleId: 'initial-test', name: '初始化来源', configVersion: 1, config: {}, enabled: true }
    entity.instances.push(instance); session.context.includedInstances.push(instance.instanceId); session.context.entries.push(...entriesFor(instance, registry)); registry.validate(entity.instances)
    expect(initialize).not.toHaveBeenCalled()
    initializeMessages(entity, session, registry)
    compileContext(entity, session, registry); compileContext(entity, session, registry)
    expect(initialize).toHaveBeenCalledTimes(1)
  })
})
