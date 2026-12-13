import type { ChatCommand, ChatResult, ChatState } from '@chatsupi/core/chat-contracts'
import { entityFileSchema, type EntityFile } from '@chatsupi/core/exchange'
import { inspectStatusStyle, statusPanelModuleId, statusPanelSchema, type StatusPanel, type StatusPanelGroup } from '@chatsupi/core/status-panel'
import rawPracticeEntity from '../../../../../../examples/entities/ChatsuPi操作向导.chatsupi.entity.json?raw'
import rawCoursePanel from '../../../../../../examples/entities/操作向导练习/课程导航.json?raw'

export const PRACTICE_ENTITY_NAME = 'ChatsuPi 操作向导'
export const COURSE_PANEL_NAME = '课程导航'

let cachedTemplate: { entityFile: EntityFile; panel: StatusPanel } | null = null

function loadPracticeTemplate(): { entityFile: EntityFile; panel: StatusPanel } {
  if (!cachedTemplate) {
    cachedTemplate = {
      entityFile: entityFileSchema.parse(JSON.parse(rawPracticeEntity)),
      panel: statusPanelSchema.parse(JSON.parse(rawCoursePanel)),
    }
  }
  return cachedTemplate
}

function findReusableCourseStyleId(library: readonly StatusPanelGroup[], expected: StatusPanel): string | null {
  for (const group of library) {
    const fieldsMatch = expected.fields.every((field) =>
      group.fields.some((candidate) => candidate.id === field.id && candidate.kind === field.kind),
    )
    if (!fieldsMatch) continue
    for (const style of group.styles) {
      if (style.name === COURSE_PANEL_NAME && inspectStatusStyle({ group, style }).success) return style.id
    }
  }
  return null
}

export function findPracticeEntity(state: Pick<ChatState, 'entities' | 'entityLibrary' | 'guideEntityId'>) {
  return state.entities.find(entity => !state.entityLibrary[entity.id]?.sceneId && entity.id !== state.guideEntityId && entity.name === PRACTICE_ENTITY_NAME)
}

export async function openPracticeGuide(
  state: Pick<ChatState, 'entities' | 'entityLibrary' | 'sessions' | 'guideEntityId' | 'global'>,
  operations: {
    select: (sessionId: string) => Promise<void>
    execute: (command: ChatCommand) => Promise<ChatResult>
  },
): Promise<string> {
  const existing = findPracticeEntity(state)
  if (existing) {
    const directSession = state.sessions.findLast((item) => item.kind === 'direct' && item.sceneId === existing.id)
    if (directSession) {
      await operations.select(directSession.id)
      return directSession.id
    }
    const created = await operations.execute({ type: 'session.create', entityId: existing.id })
    if (created.kind !== 'session') throw new Error('未能创建练习会话')
    return created.id
  }

  const { entityFile, panel } = loadPracticeTemplate()
  const library = state.global.statusPanels ?? []
  let styleId = findReusableCourseStyleId(library, panel)
  if (!styleId) {
    const { fields, actions, contextRules, replyChoices, modelActions, ...appearance } = panel
    styleId = crypto.randomUUID()
    const nextGroup: StatusPanelGroup = {
      id: crypto.randomUUID(),
      fields,
      actions,
      contextRules,
      replyChoices,
      modelActions,
      styles: [{ id: styleId, name: COURSE_PANEL_NAME, ...appearance }],
    }
    await operations.execute({
      type: 'global.save',
      config: { ...state.global, statusPanels: [...library, nextGroup] },
    })
  }

  const file: EntityFile = {
    ...entityFile,
    content: {
      ...entityFile.content,
      modules: entityFile.content.modules.map((item) =>
        item.moduleId === statusPanelModuleId ? { ...item, config: { ...item.config, styleId } } : item,
      ),
    },
  }
  const imported = await operations.execute({
    type: 'entity.import',
    name: entityFile.content.name,
    modelProfileId: state.global.defaultModelProfileId,
    userPersonaId: state.global.defaultUserPersonaId,
    file,
  })
  if (imported.kind !== 'session') throw new Error('未能开启操作向导练习会话')
  return imported.id
}
