import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { ChatCommand, ChatResult, Entity, SessionSummary } from '@chatsupi/core/chat-contracts'
import { globalConfigurationSchema } from '@chatsupi/core/configuration'
import { evaluateStatusAction, statusActionEffect, statusContextText, statusPanelImportLimit, statusPanelModuleId, statusValues } from '@chatsupi/core/status-panel'
import { practicePanel } from '../../../../../../scripts/export-practice-panel'
import rawPanel from '../../../../../../examples/entities/操作向导练习/课程导航.json?raw'
import { introReview, optionalSteps, review, steps } from './practice-course'
import { COURSE_PANEL_NAME, openPracticeGuide, PRACTICE_ENTITY_NAME } from './practice-guide'

function createBaseGlobal() {
  const connectionId = randomUUID()
  const modelId = randomUUID()
  return globalConfigurationSchema.parse({
    schemaVersion: 1,
    revision: 1,
    hideExperimentalModules: true,
    defaultModelProfileId: modelId,
    defaultUserPersonaId: null,
    connections: [{ id: connectionId, name: '本地连接', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'none' }],
    models: [{ id: modelId, name: '默认模型', modelId: 'test-model', connectionId, maxTokens: 1024, temperature: null }],
    personas: [],
  })
}

describe('openPracticeGuide', () => {
  it('首次开启时自动写入课程导航状态面板并导入绑定后的操作向导实体', async () => {
    const global = createBaseGlobal()
    const commands: ChatCommand[] = []
    const sessionId = randomUUID()
    const select = vi.fn(async () => {})
    const execute = vi.fn(async (command: ChatCommand): Promise<ChatResult> => {
      commands.push(command)
      return command.type === 'entity.import' ? { kind: 'session', id: sessionId } : { kind: 'done' }
    })

    const opened = await openPracticeGuide(
      { entityLibrary: {}, entities: [], sessions: [], guideEntityId: randomUUID(), global },
      { select, execute },
    )

    expect(opened).toBe(sessionId)
    expect(select).not.toHaveBeenCalled()
    expect(commands).toHaveLength(2)
    expect(commands[0]?.type).toBe('global.save')
    if (commands[0]?.type !== 'global.save' || commands[1]?.type !== 'entity.import') throw new Error('命令类型不符')
    const savedPanels = commands[0].config.statusPanels ?? []
    expect(savedPanels).toHaveLength(1)
    const style = savedPanels[0]!.styles[0]!
    expect(style.name).toBe(COURSE_PANEL_NAME)
    expect(commands[1].name).toBe(PRACTICE_ENTITY_NAME)
    const panelModule = commands[1].file.content.modules.find((m) => m.moduleId === statusPanelModuleId)
    expect(panelModule?.config.styleId).toBe(style.id)
  })

  it('已存在课程导航样式时直接复用样式 ID，不重复新增全局状态面板', async () => {
    const firstGlobal = createBaseGlobal()
    let savedConfig = firstGlobal
    await openPracticeGuide(
      { entityLibrary: {}, entities: [], sessions: [], guideEntityId: null, global: firstGlobal },
      {
        select: async () => {},
        execute: async (command) => {
          if (command.type === 'global.save') savedConfig = command.config
          return { kind: 'session', id: randomUUID() }
        },
      },
    )

    const secondCommands: ChatCommand[] = []
    await openPracticeGuide(
      { entityLibrary: {}, entities: [], sessions: [], guideEntityId: null, global: savedConfig },
      {
        select: async () => {},
        execute: async (command) => {
          secondCommands.push(command)
          return { kind: 'session', id: randomUUID() }
        },
      },
    )

    expect(secondCommands.map((c) => c.type)).toEqual(['entity.import'])
  })

  it('面板和课程同步，每一步都可跳转、完成和重练，预填不触发生成', () => {
    const panel = practicePanel()
    expect(JSON.parse(rawPanel)).toEqual(panel)
    expect(Buffer.byteLength(rawPanel)).toBeLessThanOrEqual(statusPanelImportLimit)
    const values = statusValues(panel.fields)
    const perform = (id: string) => {
      const action = panel.actions!.find(item => item.id === id)!
      const result = evaluateStatusAction(panel.fields, values, action)
      if (!result.ok) throw new Error(`${id}: ${result.reason}`)
      for (const { field, value } of result.changes) values[field] = value
      return statusActionEffect(action)
    }
    for (const step of steps) {
      if (step === optionalSteps[0]) {
        expect(values.step).toBe(introReview.title)
        perform(`go_${step.id}`)
      }
      expect(values.step).toBe(step.title)
      const context = statusContextText(panel, values)
      expect(context).toContain(step.instruction)
      if (step.example) {
        expect(context).toContain(step.example)
        expect(perform(`fill_${step.id}`)).toEqual({ kind: 'chat.draft', text: step.example })
      }
      perform(`pass_${step.id}`)
      expect(values[step.chapter.id]).toContain(step.title)
    }
    expect(values.step).toBe(review.title)
    for (const step of [...steps].reverse()) {
      perform(`go_${step.id}`)
      expect(values.step).toBe(step.title)
      perform(`pass_${step.id}`)
      expect(values[step.chapter.id]).toEqual(step.chapter.steps.map(item => item.title))
    }
    expect(panel.fields.every(field => !field.model && !field.modelAction)).toBe(true)
    expect(panel.actions!.every(item => ['chat.draft', 'status.change'].includes(statusActionEffect(item).kind))).toBe(true)
  })

  it('另开新版时保留同名自定义面板和原实体', async () => {
    const global = createBaseGlobal()
    const old = { id: randomUUID(), name: PRACTICE_ENTITY_NAME, revision: 1, instances: [] }
    const { fields, actions } = practicePanel()
    const style = { id: randomUUID(), name: COURSE_PANEL_NAME, html: '<p>自定义课程</p>' }
    global.statusPanels = [{ id: randomUUID(), fields, actions, styles: [style] }]
    const commands: ChatCommand[] = []
    await openPracticeGuide({ entityLibrary: {}, entities: [old], sessions: [], guideEntityId: null, global }, {
      select: async () => {}, execute: async cmd => { commands.push(cmd); return { kind: 'session', id: randomUUID() } },
    }, true)
    if (commands[0]?.type !== 'global.save' || commands[1]?.type !== 'entity.import') throw new Error('未创建新版副本')
    const library = commands[0].config.statusPanels!
    expect(library[0]).toEqual(global.statusPanels[0])
    expect(commands[1].name).not.toBe(old.name)
    expect(commands[1].file.content.modules.find(m => m.moduleId === statusPanelModuleId)?.config.styleId).toBe(library[1].styles[0].id)
  })

  it('已有操作向导实体时直接打开其最近单聊，无单聊时为其新建会话', async () => {
    const global = createBaseGlobal()
    const practiceEntity: Entity = { id: randomUUID(), name: PRACTICE_ENTITY_NAME, revision: 1, instances: [] }
    const firstSession: SessionSummary = {
      id: randomUUID(), kind: 'direct', sceneId: practiceEntity.id, entityId: practiceEntity.id, lastOpenedAt: null,
      memberIds: [practiceEntity.id], contextOwnerIds: [practiceEntity.id], title: '对话 1', version: 1, modelProfileId: global.defaultModelProfileId,
    }
    const secondSession: SessionSummary = { ...firstSession, id: randomUUID(), title: '对话 2' }
    const select = vi.fn(async () => {})
    const execute = vi.fn(async (): Promise<ChatResult> => ({ kind: 'session', id: randomUUID() }))

    const exclusive = { ...practiceEntity, id: randomUUID() }
    const resumed = await openPracticeGuide(
      { entityLibrary: { [exclusive.id]: { sceneId: randomUUID(), sidebar: 'auto', folder: '', tags: [] } }, entities: [exclusive, practiceEntity], sessions: [firstSession, secondSession], guideEntityId: null, global },
      { select, execute },
    )
    expect(resumed).toBe(secondSession.id)
    expect(select).toHaveBeenCalledWith(secondSession.id)
    expect(execute).not.toHaveBeenCalled()

    const visited = await openPracticeGuide(
      { entityLibrary: {}, entities: [practiceEntity], sessions: [{ ...firstSession, lastOpenedAt: 20 }, { ...secondSession, lastOpenedAt: 10 }], guideEntityId: null, global },
      { select, execute },
    )
    expect(visited).toBe(firstSession.id)

    const createdId = randomUUID()
    const created = await openPracticeGuide(
      { entityLibrary: {}, entities: [practiceEntity], sessions: [], guideEntityId: null, global },
      { select, execute: async (cmd) => { expect(cmd).toEqual({ type: 'session.create', entityId: practiceEntity.id }); return { kind: 'session', id: createdId } } },
    )
    expect(created).toBe(createdId)
  })
})
