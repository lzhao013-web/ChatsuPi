import type { ChatCommand, ChatResult, ChatState, Entity } from '@chatsupi/core/chat-contracts'
import { entityFileSchema, type EntityFile } from '@chatsupi/core/exchange'
import { statusPanelModuleId, statusStyleEntry, type StatusPanel, type StatusPanelGroup } from '@chatsupi/core/status-panel'
import rawPracticeEntity from '../../../../../../examples/entities/ChatsuPi操作向导.chatsupi.entity.json?raw'
import { steps } from './practice-course'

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

// 前两版只改了说明文字。严格匹配整份原版设计，既不覆写进度，也不接管自定义面板。
function legacyCourse(current: string) {
  return current.replaceAll('在左侧「实体」下展开「操作练习」，找到这段会话', '在左侧「你的对话」里找到它')
    .replaceAll('请选择「AI 向导」。', '另一个「ChatsuPi 向导」负责这件事。')
    .replaceAll('选择接入方式或打开已有连接', '选已有连接或「添加连接」')
    .replaceAll('点输入框旁的「选择模型」或模型名', '点输入框旁的模型名')
    .replaceAll('保存连接后，从列表添加模型', '点「保存并继续」，从列表添加模型')
    .replaceAll('选择「ChatGPT 订阅」。点「保存并继续」', '添加连接，接入方式选「ChatGPT 订阅」。点「保存并继续」')
    .replaceAll('内置的「AI 向导」能用配置工具', '内置的「ChatsuPi 向导」能用配置工具')
}

let courseDesigns: Set<string> | undefined
export function isCoursePanel(design: StatusPanel) {
  if (design.fields[0]?.id !== 'step' || design.modelActions || design.replyChoices || design.contextRules) return false
  const { group, style } = loadPracticeTemplate()
  if (design.css !== style.css) return false
  if (!courseDesigns) {
    const current = JSON.stringify([style.html, group.fields, group.actions])
    const connect = steps.find(step => step.id === 'connect')!
    const previous = current
      .replaceAll(connect.result, '添加模型后点「保存全局设置」。回到这里，点输入框旁的「选择模型」或模型名，选中刚才添加的模型。')
      .replaceAll(connect.help, '已有对应连接？展开「连接与凭据」，填入 API Key，点「保存凭据」。新连接按服务商说明选择接入方式，兼容接口还要填接口地址。保存连接后，从列表添加模型，或点「手动添加模型」填写供应商模型 ID。不要把密钥发进聊天。')
      .replaceAll(connect.alternatives![0][1], '选择「ChatGPT 订阅」。点「保存并继续」，再点「登录 ChatGPT」，在浏览器里授权。回来后点「查看内置模型」，添加账户可用的模型。')
    courseDesigns = new Set([current, previous, legacyCourse(previous)])
  }
  return courseDesigns.has(JSON.stringify([design.html, design.fields, design.actions]))
}

// 只有当前练习展示新版操作说明，历史快照和用户保存的面板保持原样。
export function courseDisplay(design: StatusPanel): StatusPanel {
  const { style } = loadPracticeTemplate()
  return typeof style.html === 'string' && design.html !== style.html && isCoursePanel(design) ? { ...design, html: style.html } : design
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

export function lastPracticeSession(state: Pick<ChatState, 'sessions'>, entityId: string) {
  return state.sessions.filter(item => item.kind === 'direct' && item.sceneId === entityId)
    .reverse().sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))[0]
}

export interface PracticeOptions { newEdition?: boolean; modelProfileId?: string }

export async function openPracticeGuide(
  state: Pick<ChatState, 'entities' | 'entityLibrary' | 'sessions' | 'guideEntityId' | 'global'>,
  operations: {
    select: (sessionId: string) => Promise<void>
    execute: (command: ChatCommand) => Promise<ChatResult>
  },
  { newEdition, modelProfileId }: PracticeOptions = {},
): Promise<string> {
  const existing = findPracticeEntity(state)
  if (existing && (!newEdition || hasCurrentCourse(existing, state))) {
    const directSession = lastPracticeSession(state, existing.id)
    if (directSession) {
      await operations.select(directSession.id)
      return directSession.id
    }
    const created = await operations.execute({ type: 'session.create', entityId: existing.id, modelProfileId })
    if (created.kind !== 'session') throw new Error('未能创建练习会话')
    return created.id
  }

  const file = practiceFile(state.global.statusPanels ?? [])
  const imported = await operations.execute({
    type: 'entity.import',
    name: existing ? updatedName : file.content.name,
    modelProfileId: modelProfileId ?? state.global.defaultModelProfileId,
    userPersonaId: state.global.defaultUserPersonaId,
    file,
  })
  if (imported.kind !== 'session') throw new Error('未能开启操作向导练习会话')
  return imported.id
}
