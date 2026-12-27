import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { ChatCommand, ChatResult, Entity, SessionSummary } from '@chatsupi/core/chat-contracts'
import { globalConfigurationSchema, type GlobalConfiguration } from '@chatsupi/core/configuration'
import { entityFileSchema } from '@chatsupi/core/exchange'
import { evaluateStatusAction, inspectStatusStyle, statusActionEffect, statusContextText, statusPanelImportLimit, statusPanelModuleId, statusValues } from '@chatsupi/core/status-panel'
import { practicePanel } from '../../../../../../scripts/export-practice-panel'
import rawPracticeEntity from '../../../../../../examples/entities/ChatsuPi操作向导.chatsupi.entity.json?raw'
import rawPanel from '../../../../../../examples/entities/操作向导练习/课程导航.json?raw'
import { introReview, optionalSteps, review, steps } from './practice-course'
import { COURSE_PANEL_NAME, isCoursePanel, openPracticeGuide, PRACTICE_ENTITY_NAME } from './practice-guide'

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

async function importPractice(global: GlobalConfiguration, previous?: Entity) {
  const commands: ChatCommand[] = []
  const sessionId = randomUUID()
  const select = vi.fn(async () => {})
  const opened = await openPracticeGuide(
    { entityLibrary: {}, entities: previous ? [previous] : [], sessions: [], guideEntityId: null, global },
    { select, execute: async command => { commands.push(command); return { kind: 'session', id: sessionId } } },
    { newEdition: !!previous },
  )
  expect(opened).toBe(sessionId)
  expect(select).not.toHaveBeenCalled()
  expect(commands).toHaveLength(1)
  const [command] = commands
  if (command.type !== 'entity.import') throw new Error('未通过实体文件导入练习')
  return command
}

describe('openPracticeGuide', () => {
  it('首次开启只导入一次完整的向导实体，和从文件导入使用同一份课程导航', async () => {
    const global = createBaseGlobal()
    const command = await importPractice(global)
    const file = entityFileSchema.parse(JSON.parse(rawPracticeEntity))
    expect(command).toEqual({
      type: 'entity.import', name: PRACTICE_ENTITY_NAME, file,
      modelProfileId: global.defaultModelProfileId, userPersonaId: global.defaultUserPersonaId,
    })
    expect(file.content.statusPanels).toHaveLength(1)
    const [group] = file.content.statusPanels!
    expect(group.styles).toHaveLength(1)
    const [style] = group.styles
    expect(style.name).toBe(COURSE_PANEL_NAME)
    expect(file.content.modules.find(item => item.moduleId === statusPanelModuleId)).toMatchObject({ enabled: true, config: { styleId: style.id } })
    expect(inspectStatusStyle({ group, style }).data).toEqual(practicePanel())
    expect(isCoursePanel(JSON.parse(rawPanel))).toBe(true)
  })

  it('复用单独导入且改过名字的课程样式和字段组，不带入同组的其他样式', async () => {
    const global = createBaseGlobal()
    const { html, css, ...behavior } = practicePanel()
    const style = { id: randomUUID(), name: '我的入门课', html, css }
    const custom = { id: randomUUID(), name: COURSE_PANEL_NAME, html: '<p>自定义课程</p>' }
    const group = { id: randomUUID(), ...behavior, styles: [custom, style] }
    global.statusPanels = [group]
    const { file } = await importPractice(global)
    expect(file.content.statusPanels).toEqual([{ ...group, styles: [style] }])
    expect(file.content.modules.find(item => item.moduleId === statusPanelModuleId)?.config.styleId).toBe(style.id)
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
    const { modules, statusPanels } = entityFileSchema.parse(JSON.parse(rawPracticeEntity)).content
    const old: Entity = {
      id: randomUUID(), name: PRACTICE_ENTITY_NAME, revision: 1,
      instances: modules.map(({ templateId, ...item }) => ({ ...item, instanceId: templateId })),
    }
    const [custom] = statusPanels!
    custom.styles[0].css = 'h3 { font-size: 22px; }'
    global.statusPanels = [custom]
    const { file, name } = await importPractice(global, old)
    expect(name).toBe(`${PRACTICE_ENTITY_NAME} · 新版`)
    expect(global.statusPanels[0].styles[0]).toMatchObject({ name: COURSE_PANEL_NAME, css: 'h3 { font-size: 22px; }' })
    const [group] = file.content.statusPanels!
    const [style] = group.styles
    expect(style.name).toBe(`${COURSE_PANEL_NAME} · 新版`)
    expect(inspectStatusStyle({ group, style }).data).toEqual(practicePanel())
    expect(file.content.modules.find(item => item.moduleId === statusPanelModuleId)?.config.styleId).toBe(style.id)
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
