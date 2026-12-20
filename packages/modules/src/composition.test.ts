import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { ModuleRegistry } from '@chatsupi/core/modules'
import { compileContext, entriesFor } from '@chatsupi/core/context'
import type { Entity, ModuleEntry, ModuleInstance, Session } from '@chatsupi/core/chat-contracts'
import { contextText, migrateContextText } from './index'
import { statusPanel } from './status-panel'
import { statusPanelAuthoringExample } from '@chatsupi/core/status-panel'
import { emptyModuleScope } from '@chatsupi/core/configuration'
import { shareImport } from '@chatsupi/core/exchange'

function setup() {
  const registry = new ModuleRegistry(); registry.register(contextText)
  const instance = (moduleId: string, name: string, text: string): ModuleInstance => migrateContextText({ instanceId: randomUUID(), moduleId, name, config: { text }, configVersion: 1, enabled: true })
  const entity: Entity = { id: randomUUID(), name: '技术助手', revision: 1, instances: [instance('instructions', '回答规则', '准确回答'), instance('text-reference', '项目约定', '资料 A'), instance('text-reference', '术语说明', '资料 B')] }
  const session: Session = { id: randomUUID(), entityId: entity.id, title: '会话', version: 1,
    settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null },
    context: { includedInstances: entity.instances.map((item) => item.instanceId), disabledTools: [], entries: entity.instances.flatMap((item) => entriesFor(item, registry)), instanceStates: {}, variableOverrides: {} }, messages: [] }
  return { registry, entity, session, compile: () => compileContext(entity, session, registry) }
}

describe('真实内置模块组合', () => {
  it('面板新装配默认一次提交三类更新，旧装配只在原先需要结算时单独请求', () => {
    const { registry } = setup()
    registry.register(statusPanel)
    const styleId = randomUUID(), style = { id: styleId, name: '封面', html: '<panel-resources slot="cover" type="image" label="封面"></panel-resources>' }
    const item: ModuleInstance = { instanceId: randomUUID(), moduleId: statusPanel.moduleId, name: '面板', enabled: true, configVersion: statusPanel.configVersion, config: { styleId } }
    const group = { id: randomUUID(), fields: [{ ...statusPanelAuthoringExample.fields[0], model: true }], styles: [style] }
    const mixed = registry.forSession({ ...emptyModuleScope, statusPanels: [{ ...group, replyChoices: true }] })
    const resources = registry.forSession({ ...emptyModuleScope, statusPanels: [{ ...group, fields: [] }] })
    expect(resources.tools(item).map(t => t.tool.name)).toEqual(['update_panel'])
    expect(mixed.tools(item).filter(t => !t.info.afterReply)).toHaveLength(0)
    item.config = { ...statusPanel.defaultConfig, styleId }
    const [update] = mixed.tools(item).filter(t => !t.info.afterReply)
    expect(update.tool.name).toBe('update_panel')
    expect(Object.keys((update.tool.parameters as { properties: object }).properties)).toEqual(['changes', 'actions', 'placements'])
    item.config.update = { mode: 'external', model: randomUUID() }
    expect(resources.tools(item)).toHaveLength(0)
  })
  it('更新工具说明列表格式，多面板按 panelId 检查同名字段的原始类型', () => {
    const { registry } = setup()
    registry.register(statusPanel)
    const styleId = randomUUID(), instanceId = randomUUID(), second = randomUUID()
    const item = { instanceId, moduleId: statusPanel.moduleId, name: '面板', enabled: true, configVersion: statusPanel.configVersion, config: { ...statusPanel.defaultConfig, styleId } }
    const field = { id: 'todo', label: '待办', model: true }
    const fields = [{ ...field, kind: 'text' as const, initial: '' }]
    const statusPanels = [{ id: randomUUID(), fields, styles: [{ id: styleId, name: '概要', html: '<b panel-text="field.todo"></b>' }] }]
    const [single] = registry.forSession({ ...emptyModuleScope, statusPanels }).tools(item)
    expect(() => single.validateArguments!({ changes: [{ field: 'todo', value: 42 }] })).toThrow(/「待办」（todo）.*字符串.*数字/)
    const target = { instanceId, name: '概要', fields, protectedFields: [], evidenceRequired: [] }
    const [batch] = registry.forSession({ ...emptyModuleScope, statusPanels, statusUpdate: [target,
      { ...target, instanceId: second, name: '日程', fields: [{ ...field, kind: 'list', initial: [] }] },
    ] }).tools(item)
    expect(JSON.stringify(batch.tool.parameters)).toContain('不要用换行分隔的字符串')
    const submit = (value: string | string[]) => batch.validateArguments!({ updates: [
      { panelId: instanceId, changes: [{ field: 'todo', value: '核对费用' }] },
      { panelId: second, changes: [{ field: 'todo', value }] },
    ] })
    expect(() => submit('核对费用')).toThrow(/面板「日程」.*「待办」（todo）.*字符串数组/)
    expect(() => submit(['核对费用'])).not.toThrow()
  })
  it('分享面板只引用模型配置，导入时提示本机缺失的结算模型并保留外部调用方式', () => {
    const { registry } = setup()
    registry.register(statusPanel)
    const id = randomUUID(), model = randomUUID()
    const module = { moduleId: statusPanel.moduleId, configVersion: statusPanel.configVersion, name: '航程', templateId: randomUUID(),
      enabled: true, config: { styleId: id, update: { mode: 'external', model } } }
    const { bindings, warning, missing } = shareImport({ modules: [module], statusPanels: [{ id: randomUUID(), fields: [], styles: [{ id, name: '航程', html: '' }] }] }, registry.list(), { models: [] })
    expect(warning).toContain('航程')
    expect(missing.models.has(model)).toBe(true)
    bindings.find(binding => binding.kind === 'models')!.apply(() => null)
    expect(module.config.update).toEqual({ mode: 'external', model: null })
  })
  it('装配校验和会话编译都拒绝越界的面板初始值', async () => {
    const { registry, entity, session } = setup()
    registry.register(statusPanel)
    const styleId = randomUUID(), { fields, html } = statusPanelAuthoringExample
    const scoped = registry.forSession({ ...emptyModuleScope, statusPanels: [{ id: randomUUID(), fields, styles: [{ id: styleId, name: '项目', html }] }] })
    const item = { instanceId: randomUUID(), moduleId: statusPanel.moduleId, name: '面板', enabled: true,
      configVersion: statusPanel.configVersion, config: { styleId, initialValues: { progress: 101 } } }
    entity.instances.push(item)
    session.context.includedInstances.push(item.instanceId)
    const issue = /初始值：「进度」（progress）.*0 到 100.*101/
    await expect(compileContext(entity, session, scoped)).rejects.toThrow(issue)
    expect(() => scoped.validate(entity.instances)).toThrow(issue)
    item.config.initialValues.progress = 100
    expect(() => scoped.validate(entity.instances)).not.toThrow()
  })
  it('一份指令与两份同类资料分别进入系统区和对话区', async () => {
    const { compile } = setup(); const result = await compile()
    expect(result.messages.map((message) => message.role)).toEqual(['system', 'user', 'user'])
    expect(result.messages[0].content).toBe('准确回答')
    expect(result.messages[1].content).toContain('资料 A'); expect(result.messages[2].content).toContain('资料 B')
    expect(new Set(result.items.map((item) => item.source.kind === 'module' && item.source.instanceId)).size).toBe(3)
    expect(result.mapping).toHaveLength(3)
  })
  it('覆盖、空字符串和恢复默认只作用于指定贡献', async () => {
    const { session, compile } = setup()
    const entry = session.context.entries[1] as ModuleEntry
    entry.override = '会话覆盖'; expect((await compile()).messages[1].content).toContain('会话覆盖')
    entry.override = ''; expect(JSON.stringify((await compile()).messages)).not.toContain('资料 A')
    expect(JSON.stringify((await compile()).messages)).toContain('资料 B')
    entry.override = null; expect((await compile()).messages[1].content).toContain('资料 A')
  })
  it('实例启停和贡献参与开关独立，恢复正文不重新启用', async () => {
    const { entity, session, compile } = setup()
    session.context.instanceStates[entity.instances[1].instanceId] = false
    const entry = session.context.entries[1] as ModuleEntry
    entry.override = null
    expect((await compile()).items[1].excluded).toBe('instance-disabled')
    session.context.instanceStates[entity.instances[1].instanceId] = true; entry.enabled = false
    expect((await compile()).items[1].excluded).toBe('entry-disabled')
    expect(JSON.stringify((await compile()).messages)).toContain('资料 B')
  })
  it('会话覆盖优先，修改默认值不覆盖已有显式覆盖', async () => {
    const { registry, entity, session, compile } = setup()
    const other = structuredClone(session)
    ;(session.context.entries[1] as ModuleEntry).override = 'A 的覆盖'
    entity.instances[1].config.text = '新版默认'
    expect((await compile()).messages[1].content).toContain('A 的覆盖')
    expect((await compileContext(entity, other, registry)).messages[1].content).toContain('新版默认')
  })
  it('公开正文来自绑定的实例，区分空覆盖、停用、未纳入与已删除', () => {
    const { registry, entity, session } = setup()
    const source = entity.instances[1], context = session.context
    const ref = { source: { $instance: source.instanceId }, key: 'body' }
    const read = () => registry.contentFor(entity, context).read(ref)
    source.name = entity.instances[2].name; entity.instances.reverse()
    expect(read()).toEqual({ kind: 'text', value: '资料 A' })
    const entry = context.entries[1] as ModuleEntry
    entry.override = ''; expect(read()).toEqual({ kind: 'text', value: '' })
    entry.enabled = false; expect(read()).toHaveProperty('issue')
    entry.enabled = true; source.enabled = false; expect(read()).toHaveProperty('issue')
    context.instanceStates[source.instanceId] = true; expect(read()).toEqual({ kind: 'text', value: '' })
    context.includedInstances = []; expect(read()).toHaveProperty('issue')
    entity.instances = entity.instances.filter(i => i !== source)
    expect(registry.contentFor(entity).read(ref)).toHaveProperty('issue')
  })
  it('重命名及实体调序不改变会话顺序或覆盖身份', async () => {
    const { entity, session, compile } = setup()
    ;(session.context.entries[1] as ModuleEntry).override = '指定实例的覆盖'
    entity.instances[1].name = '新名称'; entity.instances.reverse()
    expect((await compile()).messages[1].content).toContain('指定实例的覆盖')
    expect((await compile()).messages[2].content).toContain('资料 B')
  })
  it('新增实例不会自动进入已有会话', async () => {
    const { entity, compile } = setup()
    entity.instances.push({ ...entity.instances[1], instanceId: randomUUID(), name: '后来增加', config: { text: '未纳入文本' } })
    expect(JSON.stringify((await compile()).messages)).not.toContain('未纳入文本')
  })
  it('关闭全部模块时没有隐藏助手指令', async () => {
    const { entity, compile } = setup(); entity.instances.forEach((item) => { item.enabled = false })
    expect((await compile()).messages).toEqual([])
  })
  it('多个系统来源按会话顺序汇总一次，映射保留准确文本范围', async () => {
    const { session, compile } = setup(); (session.context.entries[2] as ModuleEntry).mode = { kind: 'system' }
    const result = await compile(); expect(result.messages[0].content).toBe('准确回答\n\n资料 B')
    const map = result.mapping.find((map) => map.entryId === session.context.entries[2].id)!
    expect(result.messages[map.messageIndex].content.slice(map.start, map.end)).toBe('资料 B')
  })
  it('普通消息只采用保存正文与参与开关，不重复或恢复旧内容', async () => {
    const { session, compile } = setup()
    const messageId = randomUUID()
    session.messages.push({ id: messageId, text: '已经编辑', author: 'model', edited: true, status: 'complete', runId: null, createdAt: '2026-11-15' })
    session.context.entries.push({ id: randomUUID(), source: { kind: 'message', messageId }, enabled: true, mode: { kind: 'message', role: 'assistant' } })
    expect((await compile()).messages.at(-1)).toEqual({ role: 'assistant', content: '已经编辑' })
    session.context.entries.at(-1)!.enabled = false
    expect(JSON.stringify((await compile()).messages)).not.toContain('已经编辑')
  })
  it('替换编译临时排除改写后的目标，普通预览和独立开关不变', async () => {
    const { session, entity, registry, compile } = setup()
    const messageId = randomUUID()
    session.messages.push({ id: messageId, text: '不应发出的目标正文', author: 'model', edited: true, status: 'complete', runId: randomUUID(), createdAt: '2026-11-15' })
    session.context.entries.push({ id: randomUUID(), source: { kind: 'message', messageId }, enabled: true, mode: { kind: 'message', role: 'assistant' } })
    const before = structuredClone(session)
    const replaced = await compileContext(entity, session, registry, { kind: 'replace', messageId })
    expect(replaced.items.at(-1)?.excluded).toBe('replacement-target')
    expect(JSON.stringify(replaced.messages)).not.toContain('不应发出的目标正文')
    expect(replaced.mapping).toHaveLength(3)
    expect(JSON.stringify(replaced.messages)).toContain('资料 B')
    expect((await compile()).messages.at(-1)?.content).toBe('不应发出的目标正文')
    expect(session).toEqual(before)
  })
  it('实例身份重复、配置错误、来源缺失明确失败而不清理覆盖', async () => {
    const { registry, entity, session, compile } = setup()
    expect(() => registry.validate([entity.instances[0], entity.instances[0]])).toThrow('ID 重复')
    expect(() => registry.validate([{ ...entity.instances[0], config: { text: 12 } }])).toThrow()
    const before = structuredClone(session)
    entity.instances.splice(1, 1)
    await expect(compile()).rejects.toThrow('实例不存在')
    expect(session).toEqual(before)
  })
})
