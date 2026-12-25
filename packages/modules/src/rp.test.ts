import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { CustomEntry, Entity, ModuleEntry, Session, VariableBinding } from '@chatsupi/core/chat-contracts'
import { ModuleRegistry } from '@chatsupi/core/modules'
import { compileContext, entriesFor, previewContext } from '@chatsupi/core/context'
import { renderTemplate, templateReferences } from '@chatsupi/core/templates'
import { initializeMessages } from '../../core/src/runtime/initialize'
import { updateContext } from '../../core/src/context/edit'
import { instantiatePreset } from '@chatsupi/core/presets'
import { shareRandomSources } from '@chatsupi/core/exchange'
import { outputCarrier } from './output-carrier'
import { rpPreset } from '../../../apps/desktop/src/presets/rp'
import { character, contextText, userPersona } from './index'

function setup(customize = true) {
  const registry = new ModuleRegistry({ userPersona: customize ? { id: randomUUID(), name: '测试用户', description: '' } : null, workspaceDirectory: null })
  registry.register(character); registry.register(userPersona); registry.register(contextText)
  const entity: Entity = { id: randomUUID(), name: '实体显示名称', revision: 1, instances: instantiatePreset(rpPreset) }
  if (customize) {
    Object.assign(entity.instances[0].config, { name: '测试角色', opening: '{{char}}：你好，{{user}}。' })
    entity.instances[2].config.text = '以 {{char}} 的身份与 {{user}} 对话。'
  }
  const session: Session = { id: randomUUID(), entityId: entity.id, title: '会话', version: 1, settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null }, messages: [],
    context: { includedInstances: entity.instances.map((item) => item.instanceId), disabledTools: [], entries: entity.instances.flatMap((instance) => entriesFor(instance, registry)), instanceStates: {}, variableOverrides: {} } }
  const compile = () => compileContext(entity, session, registry)
  const initialize = () => initializeMessages(entity, session, registry)
  return { registry, entity, session, compile, initialize }
}
const binding = (name: 'char' | 'user', value: string): VariableBinding => ({ name, value, defaultValue: value, overridden: false, active: true, instanceId: randomUUID(), moduleId: 'test', label: name })

describe('名称模板与通用宏兼容', () => {
  it('场景分享处理各层模板，改名只替换实际的随机源参数', () => {
    const { registry, entity } = setup()
    registry.register(outputCarrier)
    const macro = '{{random.from::天气::2::repeat}}'
    const item = (moduleId: string, config: Record<string, unknown>) => ({ moduleId, instanceId: randomUUID(), configVersion: 1, name: moduleId, enabled: false, config })
    const scene = item('context-text', { template: true, text: `天气${macro}${macro}` })
    const literal = item('context-text', { template: false, text: '{{random.from::私人}}' })
    const actor = item('character', { alternateOpenings: ['{{random.from::地点}}'] })
    const carrier = item('output-carrier', { template: true, messages: [{ content: '{{random.from::事件}}' }] })
    const refs = shareRandomSources({ options: { instances: [scene, literal] }, members: [
      { id: entity.id, name: entity.name, instances: [actor], profile: { instances: [carrier] } },
    ] }, registry.list())
    expect(refs.names).toEqual(new Set(['天气', '地点', '事件']))
    refs.rename(new Map([['天气', '气象'], ['地点', '位置'], ['事件', '故事']]))
    expect(scene.config.text).toBe('天气{{random.from::气象::2::repeat}}{{random.from::气象::2::repeat}}')
    expect(actor.config.alternateOpenings).toEqual(['{{random.from::位置}}'])
    expect(carrier.config.messages).toEqual([{ content: '{{random.from::故事}}' }])
  })
  it('仅替换两个变量，替换值不递归，转义无需有效绑定', () => {
    expect(renderTemplate('{{char}} 对 {{user}} 说话', [binding('char', '{{user}}'), binding('user', '测试用户')])).toBe('{{user}} 对 测试用户 说话')
    expect(renderTemplate(String.raw`\{{char}} 与 \{{user}}`, [])).toBe('{{char}} 与 {{user}}')
  })
  it('不借助会话绑定即可识别未转义的引用并去重', () => {
    expect(templateReferences(String.raw`{{char}} 与 \{{user}} 说话：{{char}}`)).toEqual(new Set(['char']))
    expect(() => templateReferences('{{user}} 说 {{unknown}}')).toThrow('未知模板变量 {{unknown}}')
  })
  it.each(['{{other}}', '{{}}', '{{1 + 1}}'])('未知或非白名单表达 %s 明确失败', (source) => {
    expect(() => renderTemplate(source, [])).toThrow('未知模板变量')
  })
  it('名称宏允许周围空格，任意转义宏按字面保留', () => {
    expect(renderTemplate('{{ char }}', [binding('char', '测试角色')])).toBe('测试角色')
    expect(renderTemplate(String.raw`\{{other}}`, [])).toBe('{{other}}')
  })
  it('缺失、空值和重复提供者明确报错，停用绑定不能参与', () => {
    expect(() => renderTemplate('{{char}}', [])).toThrow('缺少变量')
    expect(() => renderTemplate('{{user}}', [binding('user', '  ')])).toThrow('有效名称为空')
    expect(() => renderTemplate('{{char}}', [{ ...binding('char', '测试角色'), active: false }])).toThrow('缺少变量')
    expect(() => renderTemplate('{{char}}', [binding('char', '测试角色'), binding('char', '岚')])).toThrow('重复提供者')
  })
})

describe('实际 RP 模块与初始化', () => {
  it('默认预设不指定双方身份，不需要用户人设或开场白就能编译', async () => {
    const { entity, session, initialize, compile } = setup(false)
    expect(entity.instances[0].config).toMatchObject({ name: '', description: '', personality: '', background: '', opening: '' })
    expect(entity.instances[1].config.relationship).toBe('')
    initialize()
    expect(session.messages).toEqual([])
    expect((await compile()).messages).toEqual([{ role: 'system', content: entity.instances[2].config.text }])
  })
  it('预设装配四个独立实例，角色和人设分别限制单实例', () => {
    const { entity, registry } = setup()
    expect(entity.instances.map((instance) => instance.moduleId)).toEqual(['character', 'user-persona', 'context-text', 'context-text'])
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
  it('共享角色按 ID 解析，空的会话正文覆盖与角色称呼覆盖独立保留', async () => {
    const { registry: base, entity, session } = setup(), id = randomUUID()
    const [instance] = entity.instances
    instance.config = { profileId: id }
    const profile = { id, config: { name: '远山', description: '守灯人', personality: '', background: '', opening: '{{char}}点灯。' } }
    const registry = base.forSession({ workspaceDirectory: null, userPersona: { id: randomUUID(), name: '小舟', description: '' }, characterProfiles: [profile] })
    session.context.variableOverrides[instance.instanceId] = { char: '晚星' }
    const entry = session.context.entries[0] as ModuleEntry
    entry.override = ''
    const compiled = await compileContext(entity, session, registry)
    expect(compiled.messages[0].content).not.toContain('守灯人')
    expect(compiled.messages[0].content).toContain('以 晚星 的身份')
    expect(compiled.bindings[0]).toMatchObject({ defaultValue: '远山', value: '晚星', overridden: true })
    initializeMessages(entity, session, registry)
    expect(session.messages[0].text).toBe('晚星点灯。')
    expect(base.configurationIssue(instance)).toContain('角色设定不存在')
    expect(() => base.validate([instance])).toThrow('角色设定不存在')
    expect(() => registry.validate([{ ...instance, config: { profileId: id, ...profile.config } }])).toThrow()
  })
  it('开场白展开一次，记录声明与配置来源，不关联模型运行', async () => {
    const { entity, session, initialize, compile } = setup()
    initialize()
    const message = session.messages[0]
    expect(session.messages).toHaveLength(1)
    expect(message).toMatchObject({ author: 'initial', runId: null, text: '测试角色：你好，测试用户。', status: 'complete' })
    if (message.author !== 'initial') throw new Error('缺少来源')
    expect(message.initialization).toMatchObject({ instanceId: entity.instances[0].instanceId, moduleId: 'character', initialMessageId: 'opening', template: '{{char}}：你好，{{user}}。' })
    expect(message.initialization.bindings.map((item) => item.name)).toEqual(['char', 'user'])
    expect((await compile()).messages.filter((item) => item.content === message.text)).toHaveLength(1)
    expect((await compile()).messages[0].content).not.toContain(message.text)
  })
  it('开场白从全局随机源抽取一次，换库后原开场白与会话变量不变', async () => {
    const { entity, session, registry } = setup()
    const id = randomUUID()
    const scoped = (text: string) => registry.forSession({ workspaceDirectory: null,
      userPersona: { id: randomUUID(), name: '测试用户', description: '' }, randomSources: [{ id, name: '地点', entries: [{ text, weight: 1 }] }] })
    const draw = '{{random.from::地点}}'
    entity.instances[0].config.opening = `{{setvar::起点::${draw}}}从{{getvar::起点}}出发。`
    initializeMessages(entity, session, scoped('灰港'))
    session.context.entries.push({ id: randomUUID(), source: { kind: 'custom' }, name: '航线', text: `{{getvar::起点}}→${draw}`, enabled: true, template: true, mode: { kind: 'system' } })
    const compiled = await compileContext(entity, session, scoped('北岛'))
    expect(session.messages[0].text).toBe('从灰港出发。')
    expect(compiled.messages[0].content).toContain('灰港→北岛')
  })
  it('开场白宏只初始化一次，备选开场白的赋值不污染已选开场白', async () => {
    const { entity, session, initialize, compile } = setup()
    entity.instances[0].config.opening = '{{setvar::greeting::首选}}首选{{roll 1}}'
    entity.instances[0].config.alternateOpenings = ['{{setvar::greeting::备选}}备选{{roll 1}}']
    initialize()
    expect(session.messages[0].text).toBe('首选1')
    expect(session.context.macroVariables).toEqual({ greeting: '首选' })
    expect(JSON.stringify((await compile()).messages)).toContain('首选1')
    expect(session.context.macroVariables).toEqual({ greeting: '首选' })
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
  it('四类模块同时贡献，资料默认字面文字，角色与人设不是隐藏指令', async () => {
    const { entity, compile } = setup()
    entity.instances[3].config.text = '资料中的 {{char}} 不默认展开'
    const compiled = await compile()
    expect(compiled.messages[0].content).toContain('角色名称：测试角色')
    expect(compiled.messages[0].content).toContain('用户称呼：测试用户')
    expect(compiled.messages[0].content).toContain('以 测试角色 的身份与 测试用户')
    expect(compiled.messages[1].content).toContain('{{char}}')
    expect(compiled.items.filter((item) => item.excluded === null)).toHaveLength(4)
    entity.instances.forEach((instance) => { instance.enabled = false })
    expect((await compile()).messages).toEqual([])
  })
  it('名称与正文覆盖先应用，恢复正文不改变名称或模板模式', async () => {
    const { entity, session, registry, compile } = setup()
    const entry = session.context.entries[2] as ModuleEntry
    session.context.variableOverrides[entity.instances[0].instanceId] = { char: '岚' }
    session.context.variableOverrides[entity.instances[1].instanceId] = { user: '小舟' }
    entry.override = '{{char}} 只回复 {{user}}。'
    const compiled = await compile()
    expect(compiled.items.find((item) => item.entryId === entry.id)).toMatchObject({ templateText: '{{char}} 只回复 {{user}}。', expandedText: '岚 只回复 小舟。', text: '岚 只回复 小舟。' })
    expect(compiled.bindings[0]).toMatchObject({ defaultValue: '测试角色', value: '岚', overridden: true })
    entry.template = false
    await updateContext(session, entity, registry, { type: 'entry.reset', sessionId: session.id, version: session.version, entryId: entry.id, field: 'content' }, () => {})
    expect(entry.template).toBe(false); expect(session.context.variableOverrides[entity.instances[0].instanceId]).toEqual({ char: '岚' })
    expect((await compile()).messages[0].content).toContain('以 {{char}} 的身份')
    await updateContext(session, entity, registry, { type: 'entry.reset', sessionId: session.id, version: session.version, entryId: entry.id, field: 'template' }, () => {})
    expect((await compile()).messages[0].content).toContain('以 岚 的身份')
  })
  it('改名不重写开场白、普通消息或既有初始化来源', async () => {
    const { entity, session, compile, initialize } = setup(); initialize()
    const original = structuredClone(session.messages[0])
    entity.name = '仅改显示名'; entity.instances[0].config.name = '新默认名'
    entity.instances[0].config.opening = '仅供以后新会话使用的开场白'
    session.context.variableOverrides[entity.instances[0].instanceId] = { char: '会话名' }
    session.messages[0].text = '人工编辑 {{char}}'
    const compiled = await compile()
    expect(compiled.messages.at(-1)?.content).toBe('人工编辑 {{char}}')
    expect(compiled.messages.some((item) => item.content.includes('仅供以后新会话使用的开场白'))).toBe(false)
    expect(session.messages).toHaveLength(1)
    expect((await compile()).messages[0].content).toContain('角色名称：会话名')
    expect(session.messages[0].author === 'initial' && session.messages[0].initialization).toEqual(original.author === 'initial' && original.initialization)
  })
  it('停用条目不展开未知变量，缺失变量只阻断实际启用的模板', async () => {
    const { session, compile } = setup()
    const entry = session.context.entries[2] as ModuleEntry
    entry.override = '{{unknown}}'; entry.enabled = false
    expect((await compile()).messages[0].content).not.toContain('unknown')
    entry.enabled = true
    await expect(compile()).rejects.toThrow('自定义宏 {{unknown}} 尚未填写')
    entry.template = false
    expect((await compile()).messages[0].content).toContain('{{unknown}}')
  })
  it('资料和自定义条目显式开启后展开，普通消息改作系统指令也不重复展开', async () => {
    const { entity, session, compile, initialize } = setup(); initialize()
    entity.instances[3].config.text = '资料 {{user}}'
    ;(session.context.entries[3] as ModuleEntry).template = true
    const custom: CustomEntry = { id: randomUUID(), source: { kind: 'custom' }, name: '自定义', text: '说明 {{char}}', enabled: true, template: true, mode: { kind: 'history', position: 'end', role: 'user' } }
    session.context.entries.push(custom)
    session.messages[0].text = '普通消息 {{char}}'
    session.context.entries.find((entry) => entry.source.kind === 'message')!.mode = { kind: 'system' }
    expect((await compile()).messages[0].content).toContain('普通消息 {{char}}')
    expect((await compile()).messages[1].content).toContain('资料 测试用户')
    expect((await compile()).messages.at(-1)?.content).toContain('说明 测试角色')
  })
  it('关闭贡献正文不关闭实例名称，关闭实例才停用名称，空覆盖不恢复默认', async () => {
    const { entity, session, compile } = setup()
    session.context.entries[1].enabled = false
    expect((await compile()).messages[0].content).toContain('与 测试用户')
    session.context.variableOverrides[entity.instances[1].instanceId] = { user: '' }
    await expect(compile()).rejects.toThrow('有效名称为空')
    session.context.variableOverrides[entity.instances[1].instanceId] = { user: '小舟' }
    session.context.instanceStates[entity.instances[1].instanceId] = false
    await expect(compile()).rejects.toThrow('缺少变量 {{user}}')
  })
  it('手动编辑实体配置产生重复角色时，预览显示名称冲突，停用重复角色后恢复', async () => {
    const { registry, entity, session } = setup()
    const first = entity.instances[0]
    const duplicate = { ...structuredClone(first), instanceId: randomUUID(), name: '另一角色', config: { ...first.config, name: '另一名称' } }
    entity.instances.push(duplicate)
    session.context.includedInstances.push(duplicate.instanceId)
    session.context.entries.push(...entriesFor(duplicate, registry))
    const preview = await previewContext(entity, session, registry)
    expect(preview.ok).toBe(false)
    expect(!preview.ok && preview.error).toContain('重复提供者')
    session.context.instanceStates[duplicate.instanceId] = false
    expect((await previewContext(entity, session, registry)).ok).toBe(true)
  })
  it('多开场白展开全部备选项，任一备选模板报错则整次初始化失败，单开场白保持旧结构', () => {
    const single = setup()
    single.initialize()
    const singleMsg = single.session.messages[0]
    expect(singleMsg.author === 'initial' && singleMsg.initialization.alternatives).toBeUndefined()
    expect(singleMsg.author === 'initial' && singleMsg.greetingIndex).toBeUndefined()

    const multi = setup()
    multi.entity.instances[0].config.alternateOpenings = ['{{char}}递过茶杯：“{{user}}，喝点热的。”', '   ', '{{char}}在窗边向{{user}}挥手。']
    multi.initialize()
    expect(multi.session.messages).toHaveLength(1)
    const msg = multi.session.messages[0]
    if (msg.author !== 'initial') throw new Error('缺少开场白')
    expect(msg.greetingIndex).toBe(0)
    expect(msg.text).toBe('测试角色：你好，测试用户。')
    expect(msg.initialization.alternatives?.map((item) => item.renderedText)).toEqual([
      '测试角色：你好，测试用户。',
      '测试角色递过茶杯：“测试用户，喝点热的。”',
      '测试角色在窗边向测试用户挥手。',
    ])

    const broken = setup()
    broken.entity.instances[0].config.alternateOpenings = ['{{unknown}}']
    expect(() => broken.initialize()).toThrow('未知模板变量')
    expect(broken.session.messages).toHaveLength(0)
  })
  it('旧场景便签仍以普通会话资料按原位置注入，可以继续编辑正文', async () => {
    const { entity, session, registry, compile, initialize } = setup()
    initialize()
    await updateContext(session, entity, registry, {
      type: 'custom.create', sessionId: session.id, version: session.version,
      name: '雨夜氛围', text: '提醒：保持 {{char}} 与 {{user}} 的雨夜氛围。', enabled: true,
      mode: { kind: 'history', position: { kind: 'depth', depth: 1 }, role: 'user' }, template: true,
    }, () => {})
    const note = session.context.entries.find((entry) => entry.source.kind === 'custom') as CustomEntry
    const legacy = { ...note, quickNote: true }
    session.context.entries = session.context.entries.map((entry) => entry.id === note.id ? legacy : entry)
    const compiled = await compile()
    expect(compiled.messages[0].content).not.toContain('雨夜氛围')
    expect(compiled.messages.some((item) => item.role === 'user' && item.content.includes('提醒：保持 测试角色 与 测试用户 的雨夜氛围。'))).toBe(true)
    await updateContext(session, entity, registry, {
      type: 'custom.save', sessionId: session.id, version: session.version, entryId: note.id,
      name: note.name, text: '更新自定义资料', enabled: true, mode: note.mode, template: true,
    }, () => {})
    expect((await compile()).messages.some((item) => item.role === 'user' && item.content.includes('更新自定义资料'))).toBe(true)
  })
})
