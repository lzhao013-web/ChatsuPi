import type { ChatCommand, ChatResult, ChatState, Entity } from '@chatsupi/core/chat-contracts'
import { entityFileSchema, type EntityFile } from '@chatsupi/core/exchange'
import { statusPanelModuleId, statusPanelSchema, type StatusPanel, type StatusPanelGroup } from '@chatsupi/core/status-panel'
import rawPracticeEntity from '../../../../../../examples/entities/ChatsuPi操作向导.chatsupi.entity.json?raw'
import rawCoursePanel from '../../../../../../examples/entities/操作向导练习/课程导航.json?raw'

export const PRACTICE_ENTITY_NAME = 'ChatsuPi 操作向导'
export const COURSE_PANEL_NAME = '课程导航'
const updatedName = `${PRACTICE_ENTITY_NAME} · 新版`

let cachedTemplate: { entityFile: EntityFile; panel: StatusPanel } | null = null
function loadPracticeTemplate() {
  cachedTemplate ??= {
    entityFile: entityFileSchema.parse(JSON.parse(rawPracticeEntity)),
    panel: statusPanelSchema.parse(JSON.parse(rawCoursePanel)),
  }
  return cachedTemplate
}

// 自定义布局和动作仍用普通面板渲染，不把同名面板当成内置课程。
export function isCoursePanel(design: StatusPanel) {
  if (design.fields[0]?.id !== 'step') return false
  const expected = loadPracticeTemplate().panel
  return design.html === expected.html && design.css === expected.css && !design.modelActions && !design.replyChoices && !design.contextRules
    && JSON.stringify(design.fields) === JSON.stringify(expected.fields) && JSON.stringify(design.actions) === JSON.stringify(expected.actions)
}

function courseStyleIds(library: readonly StatusPanelGroup[]) {
  return library.flatMap(group => group.styles.flatMap(style => typeof style.html === 'string' && isCoursePanel({
    ...group, html: style.html, css: style.css,
  }) ? [style.id] : []))
}

export function hasCurrentCourse(entity: Entity, state: Pick<ChatState, 'global'>) {
  const styles = courseStyleIds(state.global.statusPanels ?? [])
  return entity.instances.some(item => item.moduleId === statusPanelModuleId && typeof item.config.styleId === 'string' && styles.includes(item.config.styleId))
}

export function isPracticeEntity(entity: Entity) {
  return entity.name === PRACTICE_ENTITY_NAME || entity.name === updatedName
}

export function findPracticeEntity(state: Pick<ChatState, 'entities' | 'entityLibrary' | 'guideEntityId' | 'global'>) {
  const candidates = state.entities.filter(entity => !state.entityLibrary[entity.id]?.sceneId && entity.id !== state.guideEntityId && isPracticeEntity(entity))
  return candidates.find(entity => hasCurrentCourse(entity, state)) ?? candidates[0]
}

export async function openPracticeGuide(
  state: Pick<ChatState, 'entities' | 'entityLibrary' | 'sessions' | 'guideEntityId' | 'global'>,
  operations: {
    select: (sessionId: string) => Promise<void>
    execute: (command: ChatCommand) => Promise<ChatResult>
  },
  newEdition = false,
): Promise<string> {
  const existing = findPracticeEntity(state)
  if (existing && (!newEdition || hasCurrentCourse(existing, state))) {
    const directSession = state.sessions.filter(item => item.kind === 'direct' && item.sceneId === existing.id)
      .reverse().sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))[0]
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
  let styleId = courseStyleIds(library)[0]
  if (!styleId) {
    const { fields, actions, contextRules, replyChoices, modelActions, ...appearance } = panel
    styleId = crypto.randomUUID()
    const name = library.some(group => group.styles.some(style => style.name === COURSE_PANEL_NAME)) ? `${COURSE_PANEL_NAME} · 新版` : COURSE_PANEL_NAME
    const nextGroup: StatusPanelGroup = {
      id: crypto.randomUUID(), fields, actions, contextRules, replyChoices, modelActions,
      styles: [{ id: styleId, name, ...appearance }],
    }
    await operations.execute({ type: 'global.save', config: { ...state.global, statusPanels: [...library, nextGroup] } })
  }

  const file: EntityFile = {
    ...entityFile,
    content: {
      ...entityFile.content,
      modules: entityFile.content.modules.map(item =>
        item.moduleId === statusPanelModuleId ? { ...item, config: { ...item.config, styleId } } : item,
      ),
    },
  }
  const imported = await operations.execute({
    type: 'entity.import',
    name: existing ? updatedName : entityFile.content.name,
    modelProfileId: state.global.defaultModelProfileId,
    userPersonaId: state.global.defaultUserPersonaId,
    file,
  })
  if (imported.kind !== 'session') throw new Error('未能开启操作向导练习会话')
  return imported.id
}
