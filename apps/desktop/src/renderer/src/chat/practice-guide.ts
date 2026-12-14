import type { ChatCommand, ChatResult, ChatState, Entity } from '@chatsupi/core/chat-contracts'
import { entityFileSchema, type EntityFile } from '@chatsupi/core/exchange'
import { statusPanelModuleId, statusStyleEntry, type StatusPanel, type StatusPanelGroup } from '@chatsupi/core/status-panel'
import rawPracticeEntity from '../../../../../../examples/entities/ChatsuPi操作向导.chatsupi.entity.json?raw'

export const PRACTICE_ENTITY_NAME = 'ChatsuPi 操作向导'
export const COURSE_PANEL_NAME = '课程导航'
const updatedName = `${PRACTICE_ENTITY_NAME} · 新版`

let cachedTemplate: EntityFile | undefined
function loadPracticeTemplate() {
  const file = cachedTemplate ??= entityFileSchema.parse(JSON.parse(rawPracticeEntity))
  const styleId = file.content.modules.find(item => item.moduleId === statusPanelModuleId)?.config.styleId
  const course = typeof styleId === 'string' && statusStyleEntry(file.content.statusPanels ?? [], styleId)
  if (!course) throw new Error('操作向导缺少绑定的课程导航面板')
  return { file, ...course }
}

// 自定义布局和动作仍用普通面板渲染，不把同名面板当成内置课程。
export function isCoursePanel(design: StatusPanel) {
  if (design.fields[0]?.id !== 'step') return false
  const { group, style } = loadPracticeTemplate()
  return design.html === style.html && design.css === style.css && !design.modelActions && !design.replyChoices && !design.contextRules
    && JSON.stringify(design.fields) === JSON.stringify(group.fields) && JSON.stringify(design.actions) === JSON.stringify(group.actions)
}

function courseStyles(library: readonly StatusPanelGroup[]) {
  return library.flatMap(group => group.styles.flatMap(style => typeof style.html === 'string' && !('layout' in style) && isCoursePanel({
    ...group, html: style.html, css: style.css,
  }) ? [{ group, style }] : []))
}

function practiceFile(library: readonly StatusPanelGroup[]): EntityFile {
  const { file, group, style } = loadPracticeTemplate()
  const current = courseStyles(library)[0]
  if (!current && !library.some(item => item.styles.some(s => s.name === COURSE_PANEL_NAME))) return file

  // 复用单独导入或改过名的原版课程；只有同名而内容不同才给随附样式改名。
  const target = current?.style ?? { ...style, name: `${COURSE_PANEL_NAME} · 新版` }
  return {
    ...file,
    content: {
      ...file.content,
      statusPanels: [{ ...(current?.group ?? group), styles: [target] }],
      modules: file.content.modules.map(item => item.moduleId === statusPanelModuleId
        ? { ...item, config: { ...item.config, styleId: target.id } } : item),
    },
  }
}

export function hasCurrentCourse(entity: Entity, state: Pick<ChatState, 'global'>) {
  const styles = courseStyles(state.global.statusPanels ?? [])
  return entity.instances.some(item => item.moduleId === statusPanelModuleId && styles.some(({ style }) => style.id === item.config.styleId))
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

  const file = practiceFile(state.global.statusPanels ?? [])
  const imported = await operations.execute({
    type: 'entity.import',
    name: existing ? updatedName : file.content.name,
    modelProfileId: state.global.defaultModelProfileId,
    userPersonaId: state.global.defaultUserPersonaId,
    file,
  })
  if (imported.kind !== 'session') throw new Error('未能开启操作向导练习会话')
  return imported.id
}
