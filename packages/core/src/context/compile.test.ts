import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { chatCommandSchema, type CustomEntry, type Entity, type HistoryPosition, type ModuleEntry, type Session } from '../contracts/chat'
import { ModuleRegistry } from '../modules/registry'
import { compileContext, entriesFor, previewContext, resolveCharacterDefinition } from './compile'
import { updateContext } from './edit'
import { sceneDraftSources } from './scene-draft'
import { sceneDraftLineLimit, sceneDraftSchema, sceneDraftTargetLimit } from '../contracts/illustration'
import { describeInput, estimateInput } from './input-preview'
import { assistant } from '../../test-fixtures/pi'
import type { ToolGroup, ToolInfo } from '../contracts/chat'
import { toolPreferenceKey } from '../contracts/tools'

function setup() {
  const registry = new ModuleRegistry()
  registry.register({ moduleId: 'reference', name: '测试资料', version: '1', configVersion: 1, repeatable: true,
    defaultConfig: { text: '' }, editor: { description: '测试', category: 'content', fields: [], hints: [], variables: [] },
    configSchema: z.object({ text: z.string() }), contributeContext: ({ text }) => [{ contributionId: 'body', name: '正文', text, template: false, mode: { kind: 'history', position: 'start', role: 'user' } }] })
  const entity: Entity = { id: randomUUID(), revision: 1, name: '测试实体', instances: [] }
  const session: Session = { id: randomUUID(), entityId: entity.id, version: 1, title: '测试会话', messages: [],
    settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null }, context: { includedInstances: [], disabledTools: [], entries: [], instanceStates: {}, variableOverrides: {} } }
  const addMessage = (text: string, role: 'user' | 'assistant' = 'user', enabled = true) => {
    const id = randomUUID()
    session.messages.push({ id, text, author: role === 'assistant' ? 'model' : 'user', edited: false, runId: null, status: 'complete', createdAt: '2026-11-15' })
    session.context.entries.push({ id: randomUUID(), source: { kind: 'message', messageId: id }, enabled, mode: { kind: 'message', role } })
    return id
  }
  const addCustom = (text: string, position: HistoryPosition = 'start') => {
    const entry: CustomEntry = { id: randomUUID(), source: { kind: 'custom' }, template: false, name: text, text, enabled: true, mode: { kind: 'history', position, role: 'user' } }
    session.context.entries.push(entry); return entry
  }
  const addModule = (text: string) => {
    const instance = { instanceId: randomUUID(), moduleId: 'reference', name: text, configVersion: 1, config: { text }, enabled: true }
    entity.instances.push(instance)
    session.context.includedInstances.push(instance.instanceId)
    const entry = entriesFor(instance, registry)[0]; session.context.entries.push(entry)
    return entry
  }
  const compile = () => compileContext(entity, session, registry)
  const target = { sessionId: session.id, version: session.version }
  return { entity, session, registry, addMessage, addCustom, addModule, compile, target }
}
const texts = (compiled: Awaited<ReturnType<typeof compileContext>>) => compiled.messages.map((message) => message.content.startsWith('[历史内注入：') ? message.content.split('\n')[1] : message.content)

it('纯图片消息参与预览，改成助手角色时报错，排除后不再发送图片', async () => {
  const { addMessage, compile, session, entity, target } = setup()
  addMessage(''); const images = [{ resourceId: randomUUID(), assetId: randomUUID() }]
  session.messages[0].images = images
  expect(chatCommandSchema.safeParse({ ...target, type: 'send', text: '', imageIds: [images[0].assetId] }).success).toBe(true)
  expect(chatCommandSchema.safeParse({ ...target, type: 'send', text: '' }).success).toBe(false)
  const compiled = await compile()
  expect(compiled.messages).toEqual([{ role: 'user', content: '', images }])
  const preview = await describeInput(compiled, session, entity, [], [], [], null)
  expect(preview.sources[0]).toMatchObject({ tokens: preview.total, content: '附图 1 张' }); expect(preview.total).toBeGreaterThan(0)
  session.context.entries[0].mode = { kind: 'message', role: 'assistant' }
  await expect(compile()).rejects.toThrow('普通用户消息')
  session.context.entries[0].enabled = false
  expect((await compile()).messages).toEqual([])
})

describe('表演指导的角色设定', () => {
  it('只读取参与的角色设定，使用正文与名称覆盖，不执行其他条目的模板', () => {
    const { entity, session, registry, addCustom, addMessage, addModule } = setup()
    registry.register({ moduleId: 'role-test', name: '测试角色', version: '1', configVersion: 1, repeatable: false,
      defaultConfig: { name: '测试角色' }, editor: { description: '测试', category: 'content', fields: [], hints: [], variables: [] },
      configSchema: z.object({ name: z.string() }), contributeVariables: ({ name }) => [{ name: 'char', value: name }],
      contributeContext: () => [{ contributionId: 'body', name: '角色指令', characterDefinition: true, text: '{{char}}说话克制。', template: true, mode: { kind: 'system' } }] })
    addMessage('不发送的聊天记录')
    addModule('不发送的模块资料')
    const custom = addCustom('{{setvar::detail::不应执行}}'); custom.template = true
    const instance = { instanceId: randomUUID(), moduleId: 'role-test', name: '测试角色', configVersion: 1, config: { name: '测试角色' }, enabled: true }
    entity.instances.push(instance)
    const [entry] = entriesFor(instance, registry)
    session.context.entries.push(entry)
    const resolve = () => resolveCharacterDefinition(entity, session, registry)
    expect(resolve()).toBeUndefined()
    session.context.includedInstances.push(instance.instanceId)
    expect(resolve()).toBe('测试角色说话克制。')
    session.context.variableOverrides[instance.instanceId] = { char: '老师' }
    session.context.macroVariables = { detail: '这会儿语速很快。' }
    entry.override = '{{char}}：{{getvar::detail}}'
    expect(resolve()).toBe('老师：这会儿语速很快。')
    expect(session.context.macroVariables).toEqual({ detail: '这会儿语速很快。' })
    session.context.instanceStates[instance.instanceId] = false
    expect(resolve()).toBeUndefined()
    delete session.context.instanceStates[instance.instanceId]
    entry.enabled = false
    expect(resolve()).toBeUndefined()
    entry.enabled = true
    entry.override = ''
    expect(resolve()).toBeUndefined()
  })
})

describe('插画拟写素材', () => {
  it('长消息只保留有界的末尾，注入项和排除项不进入拟写素材', async () => {
    const { addMessage, addModule, addCustom, compile, session } = setup()
    addMessage('更早的剧情')
    addMessage('已排除', 'assistant', false)
    addCustom('自定义注入')
    addModule('角色设定')
    const system = addMessage('系统区消息')
    session.context.entries.find(entry => entry.source.kind === 'message' && entry.source.messageId === system)!.mode = { kind: 'system' }
    for (let i = 1; i <= 5; i++) addMessage(`近期 ${i}`)
    addMessage('早先的长文本'.repeat(160) + '末尾的道具', 'assistant')
    addMessage('前序动作'.repeat(1000) + '走上月台', 'assistant')
    const input = sceneDraftSources(session, await compile())
    expect(input.earlier.map(({ content }) => content)).toEqual(['更早的剧情'])
    expect(input.recent).toHaveLength(6)
    expect(input.recent.at(-1)!.content).toHaveLength(sceneDraftLineLimit)
    expect(input.recent.at(-1)!.content).toMatch(/^［前文已截短］[\s\S]+末尾的道具$/u)
    expect(input.target!.content).toHaveLength(sceneDraftTargetLimit)
    expect(input.target!.content).toMatch(/^［前文已截短］[\s\S]+走上月台$/u)
    expect(sceneDraftSchema.safeParse({ target: input.target, context: input.recent, material: '', hint: '', references: [], sendReferenceImages: false }).success).toBe(true)
  })

  it('目标被排除时不把其他消息当成目标，不接受全空请求', async () => {
    const { addMessage, compile, session } = setup()
    addMessage('前一条')
    addMessage('不发这条', 'assistant', false)
    expect(sceneDraftSources(session, await compile())).toEqual({ target: null, recent: [{ role: 'user', content: '前一条' }], earlier: [] })
    const request = { target: null, context: [], material: ' ', hint: '', references: [{ id: randomUUID(), name: '角色立绘' }] }
    expect(sceneDraftSchema.safeParse({ ...request, sendReferenceImages: false }).success).toBe(false)
    expect(sceneDraftSchema.safeParse({ ...request, sendReferenceImages: true }).success).toBe(true)
  })
})

describe('宏编译与会话隔离', () => {
  it('按最终上下文顺序展开，变量赋值不输出正文，预览不写回会话', async () => {
    const { session, addCustom, compile } = setup()
    session.context.macroVariables = { count: '7' }
    const getter = addCustom('{{getvar::name}}/{{incvar::count}}'); getter.template = true
    const setter = addCustom('{{setvar::name::先处理系统区}}'); setter.template = true; setter.mode = { kind: 'system' }
    const before = structuredClone(session)
    const result = await compile()
    expect(texts(result)).toEqual(['先处理系统区/8'])
    expect(result.macroVariables).toEqual({ count: '8', name: '先处理系统区' })
    expect(result.items.find((item) => item.entryId === setter.id)?.excluded).toBe('empty')
    expect((await compile()).macroVariables).toEqual(result.macroVariables)
    expect(session).toEqual(before)
  })

  it('停用与字面正文不执行宏，普通消息也不被解释为模板', async () => {
    const { session, addCustom, addMessage, compile } = setup()
    const off = addCustom('{{setvar::off::禁止}}'); off.template = true; off.enabled = false
    addCustom('{{setvar::literal::禁止}}')
    addMessage('{{setvar::message::禁止}}')
    expect((await compile()).macroVariables).toEqual({})
    expect(JSON.stringify((await compile()).messages)).toContain('{{setvar::message::禁止}}')
    expect(session.context.macroVariables).toBeUndefined()
  })

  it('自定义宏在同会话的模块与自定义条目共享，不与可写变量混用，不二次解释宏值', async () => {
    const { session, addModule, addCustom, compile } = setup()
    addModule('{{正文字数}}').template = true
    addCustom('{{setvar::正文字数::脚本值}}你的正文应该输出{{正文字数}}以上。').template = true
    await expect(compile()).rejects.toThrow('自定义宏 {{正文字数}} 尚未填写')
    session.context.customMacros = { 正文字数: '800字' }
    const before = await compile()
    expect(texts(before)).toEqual(['800字', '你的正文应该输出800字以上。'])
    expect(before.macroVariables).toEqual({ 正文字数: '脚本值' })
    session.context.customMacros.正文字数 = '{{incvar::n}}'
    expect(texts(await compile())[0]).toBe('{{incvar::n}}')
    expect(texts(before)[0]).toBe('800字')
  })

  it('后续条目无效时不提交之前条目的变量，跨会话也不共享状态', async () => {
    const { entity, session, registry, addCustom, compile } = setup()
    const setter = addCustom('{{setvar::x::仅本次副本}}'); setter.template = true
    const bad = addCustom('{{unknown}}'); bad.template = true
    await expect(compile()).rejects.toThrow('自定义宏 {{unknown}} 尚未填写')
    expect((await previewContext(entity, session, registry)).ok).toBe(false)
    expect(session.context.macroVariables).toBeUndefined()
    expect((await setup().compile()).macroVariables).toEqual({})
  })
})

describe('历史位置与有效消息计数', () => {
  it.each([
    [0, ['A', 'B', 'C', '注释']], [1, ['A', 'B', '注释', 'C']], [2, ['A', '注释', 'B', 'C']],
    [3, ['注释', 'A', 'B', 'C']], [99, ['注释', 'A', 'B', 'C']],
  ])('深度 %i 使用普通消息条数，不按轮次计算', async (depth, expected) => {
    const { addMessage, addCustom, compile } = setup()
    addMessage('A'); addMessage('B', 'assistant'); addMessage('C')
    addCustom('注释', { kind: 'depth', depth: depth as number })
    expect(texts(await compile())).toEqual(expected)
  })
  it('系统区、注入项、空正文和被排除普通消息均不计入深度', async () => {
    const { session, addMessage, addCustom, compile } = setup()
    const system = addMessage('SYSTEM')
    session.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === system)!.mode = { kind: 'system' }
    addMessage('A'); addMessage('EXCLUDED', 'assistant', false); addMessage(''); addMessage('B')
    addCustom('其他注入', 'end'); const entry = addCustom('深度注释', { kind: 'depth', depth: 1 })
    const compiled = await compile()
    expect(texts(compiled)).toEqual(['SYSTEM', 'A', '深度注释', 'B', '其他注入'])
    expect(compiled.items.find((item) => item.entryId === entry.id)?.position).toEqual({ boundary: 3, ordinaryCount: 4, effectiveBefore: 1, effectiveCount: 2 })
  })
  it('没有有效普通历史时深度解析为真实开头，不创建虚构消息', async () => {
    const { addMessage, addCustom, compile } = setup()
    addMessage('排除项', 'user', false); addCustom('注释', { kind: 'depth', depth: 0 })
    expect(texts(await compile())).toEqual(['注释'])
    expect((await compile()).items.at(-1)?.position).toEqual({ boundary: 0, ordinaryCount: 1, effectiveBefore: 0, effectiveCount: 0 })
  })
  it('深度 0 放在最后有效消息之后，仍区分尾部排除锚点的两侧', async () => {
    const { addMessage, addCustom, compile } = setup()
    addMessage('A'); const tail = addMessage('被排除尾部', 'assistant', false)
    addCustom('锚点之后', { kind: 'anchor', messageId: tail, side: 'after' })
    addCustom('深度零', { kind: 'depth', depth: 0 })
    expect(texts(await compile())).toEqual(['A', '深度零', '锚点之后'])
  })
  it('固定锚点使用稳定身份，排除正文和调序不丢定位', async () => {
    const { session, addMessage, addCustom, compile } = setup()
    addMessage('A'); const anchor = addMessage('B', 'assistant', false); addMessage('C')
    addCustom('BEFORE', { kind: 'anchor', messageId: anchor, side: 'before' })
    addCustom('AFTER', { kind: 'anchor', messageId: anchor, side: 'after' })
    expect(texts(await compile())).toEqual(['A', 'BEFORE', 'AFTER', 'C'])
    session.messages.reverse()
    expect(texts(await compile())).toEqual(['C', 'BEFORE', 'AFTER', 'A'])
  })
  it.each(['delete', 'system'] as const)('锚点变为 %s 时保留条目供修复，停用后才允许其他输入', async (action) => {
    const { session, entity, registry, addMessage, addCustom, compile } = setup()
    const anchor = addMessage('A'); addMessage('B')
    const annotation = addCustom('保留的内容', { kind: 'anchor', messageId: anchor, side: 'after' })
    if (action === 'delete') {
      session.messages = session.messages.filter((message) => message.id !== anchor)
      session.context.entries = session.context.entries.filter((entry) => entry.source.kind !== 'message' || entry.source.messageId !== anchor)
    } else session.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === anchor)!.mode = { kind: 'system' }
    const before = structuredClone(session)
    await expect(compile()).rejects.toThrow('位置失效')
    const preview = await previewContext(entity, session, registry)
    expect(preview.ok).toBe(false)
    expect(!preview.ok && preview.items.find((item) => item.entryId === annotation.id)?.text).toBe('保留的内容')
    expect(session).toEqual(before)
    annotation.enabled = false
    expect(texts(await compile())).not.toContain('保留的内容')
    annotation.enabled = true; annotation.mode = { kind: 'history', position: 'end', role: 'assistant' }
    expect((await compile()).messages.at(-1)?.role).toBe('assistant')
  })
  it('替换目标只排除正文和深度计数，固定锚点仍存在', async () => {
    const { entity, session, registry, addMessage, addCustom, compile } = setup()
    addMessage('用户'); const target = addMessage('旧回复', 'assistant')
    addCustom('深度一', { kind: 'depth', depth: 1 })
    addCustom('固定之后', { kind: 'anchor', messageId: target, side: 'after' })
    expect(texts(await compile())).toEqual(['用户', '深度一', '旧回复', '固定之后'])
    expect(texts(await compileContext(entity, session, registry, { kind: 'replace', messageId: target }))).toEqual(['深度一', '用户', '固定之后'])
    expect(session.messages[1].text).toBe('旧回复')
  })
  it('新增发送消息后重新解析深度，不复用上次位置', async () => {
    const { addMessage, addCustom, compile } = setup()
    addMessage('A'); addCustom('深度一', { kind: 'depth', depth: 1 })
    expect(texts(await compile())).toEqual(['深度一', 'A'])
    addMessage('新输入')
    expect(texts(await compile())).toEqual(['A', '深度一', '新输入'])
  })
})

describe('跨来源顺序、独立恢复和命令边界', () => {
  it('同一实际位置的不同规则按保存顺序排列，不按来源或规则分组', async () => {
    const { session, entity, registry, target, addMessage, addCustom, addModule, compile } = setup()
    const anchor = addMessage('A')
    const module = addModule('模块'); addCustom('自定义', { kind: 'anchor', messageId: anchor, side: 'before' })
    const deep = addCustom('深度', { kind: 'depth', depth: 99 })
    expect(texts(await compile())).toEqual(['模块', '自定义', '深度', 'A'])
    await updateContext(session, entity, registry, { type: 'entry.move', ...target, entryId: deep.id, direction: 'up' }, () => {})
    expect(texts(await compile())).toEqual(['模块', '深度', '自定义', 'A'])
    expect(module.mode).toEqual({ kind: 'history', position: 'start', role: 'user' })
  })
  it('系统区可混排模块、自定义指令和消息引用，映射准确且不重复', async () => {
    const { session, entity, registry, target, addMessage, addCustom, addModule, compile } = setup()
    const module = addModule('模块规则'); module.mode = { kind: 'system' }
    const custom = addCustom('会话规则'); custom.mode = { kind: 'system' }
    const message = addMessage('消息规则')
    session.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === message)!.mode = { kind: 'system' }
    await updateContext(session, entity, registry, { type: 'entry.move', ...target, entryId: custom.id, direction: 'up' }, () => {})
    const compiled = await compile()
    expect(compiled.messages).toEqual([{ role: 'system', content: '会话规则\n\n模块规则\n\n消息规则' }])
    for (const mapping of compiled.mapping) expect(compiled.messages[mapping.messageIndex].content.slice(mapping.start, mapping.end)).toBe(compiled.items.find((item) => item.entryId === mapping.entryId)!.text)
  })
  it('正文、注入位置、条目参与和实例参与分别恢复，同类实例不受影响', async () => {
    const { session, entity, registry, target, addModule, compile } = setup()
    const a = addModule('A'), b = addModule('B')
    a.override = ''; a.enabled = false; a.mode = { kind: 'system' }; session.context.instanceStates[a.source.instanceId] = false
    b.override = 'B 的覆盖'
    await updateContext(session, entity, registry, { type: 'entry.reset', ...target, entryId: a.id, field: 'content' }, () => {})
    expect(a).toMatchObject({ override: null, enabled: false, mode: { kind: 'system' } })
    await updateContext(session, entity, registry, { type: 'entry.reset', ...target, entryId: a.id, field: 'placement' }, () => {})
    expect(a).toMatchObject({ override: null, enabled: false, mode: { kind: 'history', position: 'start', role: 'user' } })
    await updateContext(session, entity, registry, { type: 'entry.reset', ...target, entryId: a.id, field: 'participation' }, () => {})
    expect(a.enabled).toBe(true); expect(session.context.instanceStates[a.source.instanceId]).toBe(false)
    expect(b.override).toBe('B 的覆盖'); expect(texts(await compile())).toEqual(['B 的覆盖'])
  })
  it('关闭全部模块后自定义内容独立工作，来源缺失不清理覆盖', async () => {
    const { session, entity, registry, addModule, addCustom, compile } = setup()
    const module = addModule('A'); module.override = '保留覆盖'
    entity.instances[0].enabled = false
    addCustom('独立会话内容')
    expect(texts(await compile())).toEqual(['独立会话内容'])
    entity.instances = []
    const preview = await previewContext(entity, session, registry)
    expect(preview.ok).toBe(false)
    expect(!preview.ok && preview.items[0].text).toBe('保留覆盖')
    module.enabled = false
    expect(texts(await compile())).toEqual(['独立会话内容'])
  })
  it('参与开关命令仍锁定活动消息引用，自定义删除不能删除模块', async () => {
    const { session, entity, registry, target, addMessage, addModule } = setup()
    addMessage('锁定消息'); const module = addModule('模块')
    await expect(updateContext(session, entity, registry, { type: 'entry.state', ...target, entryId: session.context.entries[0].id, enabled: false }, () => { throw new Error('锁定') })).rejects.toThrow('锁定')
    await expect(updateContext(session, entity, registry, { type: 'custom.delete', ...target, entryId: module.id }, () => {})).rejects.toThrow('只能删除自定义')
    expect((session.context.entries[1] as ModuleEntry).source).toEqual(module.source)
  })
  it('IPC 拒绝负数、小数深度、空锚点以及混合 system 与历史位置', () => {
    const { target } = setup()
    const base = { type: 'custom.create', ...target, name: '资料', text: '正文', enabled: true }
    for (const position of [{ kind: 'depth', depth: -1 }, { kind: 'depth', depth: 0.5 }, { kind: 'anchor', messageId: '', side: 'before' }]) {
      expect(chatCommandSchema.safeParse({ ...base, mode: { kind: 'history', position, role: 'user' } }).success).toBe(false)
    }
    expect(chatCommandSchema.safeParse({ ...base, mode: { kind: 'system', position: { kind: 'depth', depth: 3 } } }).success).toBe(false)
    expect(chatCommandSchema.safeParse({ ...base, mode: { kind: 'history', position: { kind: 'depth', depth: 0 }, role: 'assistant' } }).success).toBe(true)
  })
})

it('只有本轮向主模型开放的工具追加系统规则，按原文发送且不写入会话条目', async () => {
  const { registry, entity, session, addMessage, compile } = setup()
  const moduleId = 'drawing', instanceId = randomUUID()
  const tool = (name: string) => ({ name, label: name, description: '工具说明', parameters: { type: 'object', properties: {} } })
  const draw = { ...tool('draw'), execute: async () => ({ content: [], details: undefined }) }
  const scope = async () => '本轮'
  registry.register({
    moduleId, name: '画室', version: '1', configVersion: 1, repeatable: false, defaultConfig: {}, configSchema: z.object({}),
    editor: { description: '测试', category: 'tools', fields: [], hints: [], variables: [] },
    contributeTools: () => [
      { toolId: 'draw', tool: draw, scope, systemInstruction: '原样保留 {{user}}' },
      { toolId: 'edit', tool: { ...draw, name: 'edit' }, scope, systemInstruction: '不可用', issue: '缺少素材' },
      { toolId: 'actions', tool: { ...tool('actions'), afterReply: true }, scope, systemInstruction: '仅应答后' },
    ],
  })
  entity.instances.push({ moduleId, instanceId, name: '我的画室', configVersion: 1, config: {}, enabled: true })
  addMessage('画一张')
  const dialogue = [{ role: 'user', content: '画一张' }]
  expect((await compile()).messages).toEqual(dialogue)
  session.context.includedInstances.push(instanceId)
  const saved = structuredClone(session.context)
  const result = await compile()
  expect(result.messages).toEqual([{ role: 'system', content: '原样保留 {{user}}' }, ...dialogue])
  expect(session.context).toEqual(saved)
  expect((await compileContext(entity, session, registry, { kind: 'append' }, [], false)).messages).toEqual(dialogue)
  session.context.disabledTools.push(toolPreferenceKey({ moduleId, instanceId, toolId: 'draw' }))
  expect((await compile()).messages).toEqual(dialogue)
  session.context.disabledTools = []
  session.context.instanceStates[instanceId] = false
  expect((await compile()).messages).toEqual(dialogue)
})

it('按编译映射分摊合并指令与工具用量，来源不包含界面专用工具结果', async () => {
  const { session, entity, registry, addMessage, addModule, addCustom } = setup()
  const draftId = addMessage('预览草稿')
  const module = addModule('默认文本'); module.override = '会话覆盖'; module.mode = { kind: 'system' }
  addCustom('另一段指令').mode = { kind: 'system' }
  addCustom('已关闭的资料').enabled = false
  const tool = (name: string): ToolInfo => ({ name, label: name, description: '工具说明', parameters: { type: 'object' }, enabled: true, issue: null,
    key: name, instanceId: module.source.instanceId, moduleId: 'fixture', moduleVersion: '1', configVersion: 1, toolId: name })
  const definition = assistant('先看资料')
  definition.content.push({ type: 'toolCall', id: 'call', name: 'read', arguments: { file: 'demo.md' } })
  const group: ToolGroup = { id: 'group', runId: 'run', beforeMessageId: draftId, enabled: true, messages: [definition,
    { role: 'toolResult', toolCallId: 'call', toolName: 'read', content: [{ type: 'text', text: '模型可见' }], details: { displayOnly: 'UI_ONLY' }, isError: false, timestamp: 1 }] }
  const tools = [tool('read'), tool('search')]
  const groups = [{ ...group, replyId: null }, { ...group, id: 'disabled', enabled: false, replyId: null }]
  const compiled = await compileContext(entity, session, registry, { kind: 'append' }, groups)
  const preview = await describeInput(compiled, session, entity, registry.list(), tools, groups, draftId)
  const estimate = await estimateInput(compiled, tools)
  expect(preview.sources.reduce((sum, source) => sum + source.tokens, 0)).toBe(estimate.total)
  expect(estimate.tokensBySource).toEqual(Object.fromEntries(preview.sources.map(source => [source.id, source.tokens])))
  expect(preview.sources.map(source => source.kind)).toEqual(['system', 'system', 'tools', 'draft', 'tools', 'tools'])
  expect(preview.sources[3]).toMatchObject({ role: 'user', content: '预览草稿' })
  const remote = await describeInput(compiled, session, entity, registry.list(), tools, groups, draftId, (input) => {
    expect(input.messages.map(({ text }) => text)).toContain('模型可见')
    expect(JSON.stringify(input)).not.toContain('UI_ONLY')
    expect(input.toolText).toContain('"name":"search"')
    return { countTexts: async texts => texts.map(text => text.length), serviceTokens: 95 }
  })
  expect(remote.total).toBe(95)
  expect(remote.sources.reduce((sum, source) => sum + source.tokens, 0)).toBe(95)
  expect(preview.messages[0].content).toBe('会话覆盖\n\n另一段指令')
  expect(preview.sources.find((source) => source.id === module.id)).toMatchObject({ origin: '测试资料 · 会话覆盖', content: '会话覆盖' })
  expect(preview.sources.filter((source) => source.kind === 'draft')).toHaveLength(1)
  expect(preview.sources.filter((source) => source.toolDefinition)).toHaveLength(2)
  expect(preview.sources.find((source) => source.id === 'group')?.content).toContain('模型可见')
  expect(JSON.stringify(preview)).not.toContain('UI_ONLY')
  expect(preview.excluded).toEqual(expect.arrayContaining([expect.objectContaining({ title: '已关闭的资料' }), expect.objectContaining({ id: 'disabled' })]))
})
