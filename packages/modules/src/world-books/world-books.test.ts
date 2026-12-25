import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Entity, ModuleInstance, Session } from '@chatsupi/core/chat-contracts'
import { compileContext, entriesFor } from '@chatsupi/core/context'
import { entityFileSchema, shareImport, shareReferences } from '@chatsupi/core/exchange'
import { ModuleRegistry } from '@chatsupi/core/modules'
import { defaultWorldBookEntry } from '@chatsupi/core/world-books'
import { participatingEntity } from '../../../core/src/runtime/scene-profile'
import { appendMessage } from '../../../core/src/runtime/run-input'
import { updateContext } from '../../../core/src/context/edit'
import { character } from '../character'
import { importSillyTavernWorldBook, worldBooks } from '.'

const fixture = readFileSync(new URL('../../../../tests/fixtures/sillytavern-world-book.json', import.meta.url), 'utf8')

function setup() {
  const book = importSillyTavernWorldBook('灰港.json', fixture)
  const other = importSillyTavernWorldBook('北境.json', '{"entries":{"0":{"content":"北境终年有雪。","constant":true,"position":1}}}')
  const registry = new ModuleRegistry({ userPersona: null, workspaceDirectory: null, worldBooks: [book, other] })
  registry.register(worldBooks)
  registry.register(character)
  const instance: ModuleInstance = { instanceId: randomUUID(), moduleId: worldBooks.moduleId, name: '世界书', configVersion: 1, enabled: true, config: { bookIds: [book.id, other.id], scanDepth: 2 } }
  const role: ModuleInstance = { instanceId: randomUUID(), moduleId: character.moduleId, name: '角色', configVersion: 1, enabled: true, config: { ...character.defaultConfig, name: '测试角色' } }
  const entity: Entity = { id: randomUUID(), name: '测试角色', revision: 1, instances: [role, instance] }
  const session: Session = { id: randomUUID(), entityId: entity.id, title: '测试', version: 1, messages: [],
    settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null },
    context: { includedInstances: [role.instanceId, instance.instanceId], disabledTools: [], entries: entriesFor(role, registry), instanceStates: {}, variableOverrides: {} } }
  return { book, other, registry, instance, entity, session }
}

describe('酒馆独立世界书', () => {
  it('保留原始设置，映射普通关键词、四种逻辑、深度和停用状态', () => {
    const book = importSillyTavernWorldBook('灰港.json', fixture)
    expect(book.name).toBe('灰港')
    expect(book.entries[0]).toMatchObject({ name: '港口档案', keys: ['灰港', 'Greyhaven'], secondaryKeys: ['灯塔'], logic: 'and-any', scanDepth: 3, position: 'before-character', order: 200 })
    expect(book.entries[1]).toMatchObject({ constant: true, position: 'after-character' })
    expect(book.entries[2].importInfo).toMatchObject({ pending: true, warnings: expect.arrayContaining([expect.stringContaining('system'), expect.stringContaining('正则')]) })
    expect(JSON.parse(book.entries[2].importInfo!.source).key).toEqual(['/雨[天夜]/i'])
    expect(book.entries[3].enabled).toBe(false)
    expect(book.entries[4]).toMatchObject({ position: 'depth-user', depth: 1 })
    expect(() => importSillyTavernWorldBook('坏书.json', '{"entries":{"3":{"content":12}}}')).toThrow('entries.3.content')
    expect(() => importSillyTavernWorldBook('坏书.json', '{')).toThrow('有效的 JSON')
    expect(importSillyTavernWorldBook('灰港.json', fixture).id).not.toBe(book.id)
  })

  it('实体与场景重复选书时优先使用实体，取消选择或停用后使用场景配置', async () => {
    const { book, other, entity, instance, session, registry } = setup()
    const shared = { ...instance, instanceId: randomUUID(), config: { bookIds: [book.id, other.id], scanDepth: 0 } }
    session.scene = { id: randomUUID(), name: '港口', background: '', situation: '', memberIds: [entity.id],
      nextSpeakerId: entity.id, names: { [entity.id]: entity.name }, options: { instances: [shared] } }
    session.context.includedInstances.push(shared.instanceId)
    session.context.resourceSelections = { [instance.instanceId]: [other.id] }
    const speaker = participatingEntity(entity, session.scene.options, registry, session.context)
    const compile = () => compileContext(speaker, session, registry)
    const first = await compile()
    expect(first.selectedResources?.flatMap(s => s.ids)).toEqual([book.id, other.id])
    expect(first.items.filter(item => item.reference?.bookId === other.id).map(item => item.source))
      .toEqual([expect.objectContaining({ instanceId: instance.instanceId })])
    expect(first.messages[0].content.match(/北境终年有雪。/g)).toHaveLength(1)
    session.context.resourceSelections[instance.instanceId] = []
    expect((await compile()).items.find(item => item.reference?.bookId === other.id)?.source).toMatchObject({ instanceId: shared.instanceId })
    delete session.context.resourceSelections[instance.instanceId]
    session.context.instanceStates[instance.instanceId] = false
    expect((await compile()).selectedResources).toEqual([{ instanceId: shared.instanceId, ids: [book.id, other.id] }])
  })

  it('世界书导入与上下文共用宏解析，只有已激活条目才读写变量', async () => {
    const imported = importSillyTavernWorldBook('宏.json', JSON.stringify({ entries: { '0': { constant: true, content: '{{setvar::location::灰港}}{{getvar::location}} {{roll 1}}', position: 0 } } }))
    expect(imported.entries[0].template).toBe(true)
    expect(imported.entries[0].importInfo?.pending).toBe(false)
    const { book, entity, session, registry } = setup()
    book.entries = imported.entries
    const compiled = await compileContext(entity, session, registry)
    expect(compiled.messages[0].content).toContain('灰港 1')
    expect(compiled.macroVariables).toEqual({ location: '灰港' })
    expect(session.context.macroVariables).toBeUndefined()
    book.entries[0].enabled = false
    expect((await compileContext(entity, session, registry)).macroVariables).toEqual({})
  })

  it('只扫描有效普通消息，按角色前后注入，替换目标及已移除的普通消息不触发', async () => {
    const { book, entity, session, registry } = setup()
    appendMessage(session, '灯塔', 'user', 'user', null)
    const match = appendMessage(session, '我们去 greyhaven。', 'assistant', 'model', null)
    const trial = await compileContext(entity, session, registry)
    expect(trial.messages[0].content).toBe('港务记录写着：旧水闸从午夜关闭到黎明。\n\n角色名称：测试角色\n\n这片大陆使用潮历。\n\n北境终年有雪。')
    const entry = trial.items.find((item) => item.reference?.bookId === book.id && item.label.endsWith('港口档案'))!
    expect(entry.reference?.activation).toEqual({ messageId: match.id, keyword: 'Greyhaven' })
    expect(trial.items.filter((item) => item.excluded).map((item) => item.excluded)).toEqual(expect.arrayContaining(['unsupported', 'source-disabled', 'condition-unmet']))
    expect((await compileContext(entity, session, registry, { kind: 'replace', messageId: match.id })).messages[0].content).not.toContain('港务记录')
    session.context.entries.find((item) => item.source.kind === 'message' && item.source.messageId === match.id)!.enabled = false
    expect((await compileContext(entity, session, registry)).messages[0].content).not.toContain('港务记录')
  })

  it.each([
    ['and-any', 'Greyhaven 灯塔', true], ['and-all', 'Greyhaven 灯塔', false], ['not-any', 'Greyhaven 雨棚', true], ['not-all', 'Greyhaven 灯塔', true],
    ['and-any', 'XGreyhaven 灯塔', false], ['not-all', 'Greyhaven 灯塔 旧码头', false], ['and-any', 'greyhaven 灯塔', false],
  ] as const)('支持 %s 和整词、大小写判断（%s）', async (logic, message, matched) => {
    const { book, entity, session, registry } = setup()
    book.entries[0] = { ...book.entries[0], logic, keys: ['Greyhaven'], secondaryKeys: ['灯塔', '旧码头'], caseSensitive: true, wholeWords: true }
    appendMessage(session, message, 'user', 'user', null)
    expect((await compileContext(entity, session, registry)).messages[0].content.includes('港务记录')).toBe(matched)
  })

  it('初始会话只分享所选世界书及其覆盖，导入时两种引用一起重映射', async () => {
    const { book, other, entity, instance, session, registry } = setup()
    const { items } = await compileContext(entity, session, registry)
    const entryId = items.find(i => i.label.endsWith('潮历'))!.entryId
    await updateContext(session, entity, registry, { type: 'entry.save', sessionId: session.id, version: session.version, entryId,
      override: '旧书的私人覆盖', enabled: true, mode: { kind: 'system' } }, () => {})
    const content = entityFileSchema.parse({ format: 'chatsupi.entity', version: 1, content: {
      name: entity.name, images: {}, modules: entity.instances.map(({ instanceId, ...item }) => ({
        ...item, templateId: instanceId, config: instanceId === instance.instanceId ? { ...item.config, bookIds: [] } : item.config,
      })), initialSessions: [{ title: '北境', settings: {}, messages: [], members: [{ ...session.context, resourceSelections: { [instance.instanceId]: [other.id] } }] }],
    } }).content
    const selected = structuredClone(content)
    const { ids } = shareReferences(content, registry.list())
    expect([...ids.worldBooks]).toEqual([other.id])
    expect(JSON.stringify(content)).not.toContain('旧书的私人覆盖')
    const member = selected.initialSessions![0].members[0]
    member.resourceSelections![instance.instanceId] = [book.id]
    const next = randomUUID()
    const { bindings } = shareImport({ ...selected, worldBooks: [book] }, registry.list(), { models: [] })
    for (const binding of bindings) binding.apply(id => id === book.id ? next : id)
    expect(member.resourceSelections![instance.instanceId]).toEqual([next])
    expect(member.entries.find(e => e.id === entryId)?.source).toMatchObject({ contributionId: `${next}/${book.entries[1].id}` })
  })

  it('切书保留当前会话覆盖，未覆盖字段仍跟随书库，停用模块隔离选择', async () => {
    const { book, other, entity, instance, session, registry } = setup()
    const first = await compileContext(entity, session, registry)
    const reference = first.items.find((item) => item.label.endsWith('潮历'))!
    await updateContext(session, entity, registry, { type: 'entry.save', sessionId: session.id, version: session.version, entryId: reference.entryId, override: '本会话改用星历。', enabled: true, mode: { kind: 'system' } }, () => {})
    session.context.resourceSelections = { [instance.instanceId]: [other.id] }
    expect((await compileContext(entity, session, registry)).messages[0].content).not.toContain('星历')
    session.context.resourceSelections[instance.instanceId] = [book.id]
    book.entries[1].position = 'depth-assistant'
    book.entries[1].depth = 1
    appendMessage(session, '下一步', 'user', 'user', null)
    expect((await compileContext(entity, session, registry)).messages).toEqual([
      { role: 'system', content: '角色名称：测试角色' }, { role: 'assistant', content: '本会话改用星历。' }, { role: 'user', content: '下一步' },
    ])
    instance.enabled = false
    expect((await compileContext(entity, session, registry)).messages).toHaveLength(2)
    instance.enabled = true
    expect((await compileContext(entity, session, registry)).items.find((item) => item.label.endsWith('潮历'))?.entryId).toBe(reference.entryId)
    session.context.resourceSelections[instance.instanceId] = []
    expect((await compileContext(entity, session, registry)).items.some((item) => item.reference)).toBe(false)
  })

  it('扫描深度为零时不匹配，书内正文也不递归触发', async () => {
    const { book, entity, session, registry } = setup()
    book.entries.push({ ...defaultWorldBookEntry, id: randomUUID(), constant: true, content: '灯塔 灰港' })
    book.entries[0].scanDepth = 0
    appendMessage(session, '灯塔 灰港', 'user', 'user', null)
    expect((await compileContext(entity, session, registry)).items.find((item) => item.label.endsWith('港口档案'))?.excluded).toBe('condition-unmet')
    book.entries[0].scanDepth = 2
    session.messages[0].text = '已经出发'
    expect((await compileContext(entity, session, registry)).items.find((item) => item.label.endsWith('港口档案'))?.excluded).toBe('condition-unmet')
  })
})
