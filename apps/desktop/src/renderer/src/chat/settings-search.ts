import type { ChatState, ModuleInstance } from '@chatsupi/core/chat-contracts'
import { globalPages } from './global-pages'
import { sceneLabel } from './entity-library'
import { enabledWorldBookBinding } from './SessionWorldBooks'
import { ownerPages, sessionPages, type GlobalTarget, type EntityTarget, type SceneTarget, type SessionTarget } from './settings-targets'

export interface SettingsMatch {
  title: string
  subtitle: string
  target: EntityTarget | SceneTarget | SessionTarget | GlobalTarget
}

export function searchSettings(state: ChatState, query: string): SettingsMatch[] {
  if (!query.trim()) return []
  const words = query.trim().toLowerCase().split(/[\s的]+/).filter(Boolean)
  if (!words.length) return []
  const matches: SettingsMatch[] = []
  const names = new Map(state.entities.map(entity => [entity.id, entity.name]))
  const modules = new Map(state.modules.map(module => [module.moduleId, module.name]))
  const add = (title: string, subtitle: string, target: SettingsMatch['target'], keywords = '') => {
    const text = `${title} ${subtitle} ${keywords}`.toLowerCase()
    if (words.every(word => text.includes(word))) matches.push({ title, subtitle, target })
  }
  const addModules = (instances: ModuleInstance[] | undefined, subtitle: string, target: EntityTarget | SceneTarget) => {
    for (const item of instances ?? []) add(item.name, subtitle, { ...target, page: 'modules', instanceId: item.instanceId }, `模块 ${modules.get(item.moduleId) ?? ''}`)
  }
  for (const { id, label, keywords } of globalPages(state).all) add(label, '全局设置', { kind: 'global', initialPage: id }, keywords)
  if (state.session) {
    const subtitle = `会话 · ${state.session.title}`
    const session = (title: string, page: SessionTarget['page'], focus: SessionTarget['focus']) => add(title, subtitle, { kind: 'session-settings', page, focus })
    add('会话标题', subtitle, { kind: 'session-settings', page: 'basic', focus: 'title' }, '重命名会话')
    session('会话模型', 'basic', 'model')
    session('用户人设', 'basic', 'persona')
    session('自定义宏', 'context', 'macros')
    if (enabledWorldBookBinding(state.currentEntity, state.modules, state.moduleIssues)) session('会话世界书', 'context', 'books')
    session('工作目录', 'context', 'directory')
    session('会话背景', 'display', 'background')
    if (state.session.scene) session('本场情况', 'basic', 'situation')
    for (const { id, label } of sessionPages(!!state.session.scene)) {
      add(label, subtitle, { kind: 'session-settings', page: id })
    }
  }
  for (const scene of state.scenes) {
    const subtitle = `场景 · ${sceneLabel(scene, names)}`
    const target: SceneTarget = { kind: 'scene-settings', scene }
    add('公共背景', subtitle, { ...target, focus: 'background' }, '场景设置')
    add('默认阵容', subtitle, { ...target, page: 'roster' }, '成员 分组')
    for (const { id, label } of ownerPages) add(label, subtitle, { ...target, page: id }, id === 'basic' ? '场景名称 默认模型' : '')
    for (const memberId of scene.memberIds) {
      const profile = scene.options?.members?.[memberId]
      const name = profile?.name || names.get(memberId)
      if (!name) continue
      const member = { ...target, memberId }
      const original = names.get(memberId) ?? ''
      add(`${name}的模型`, subtitle, { ...member, focus: 'model' }, `成员 发言 ${original}`)
      add(`${name}的头像`, subtitle, { ...member, focus: 'avatar' }, `成员 图片 ${original}`)
      add(`${name}的成员设置`, subtitle, member, `名称 分组 身份 ${original}`)
      addModules(profile?.instances, `${subtitle} · ${name}`, member)
    }
    addModules(scene.options?.instances, subtitle, target)
  }
  for (const entity of state.entities) {
    const subtitle = `实体 · ${entity.name}`
    const target: EntityTarget = { kind: 'entity', entity }
    add(`${entity.name}的头像`, subtitle, { ...target, page: 'basic', focus: 'avatar' }, '图片')
    for (const { id, label } of ownerPages) add(label, subtitle, { ...target, page: id }, id === 'basic' ? '名称 实体设置' : '')
    addModules(entity.instances, subtitle, target)
  }
  const exact = (match: SettingsMatch) => Number(match.title.toLowerCase() === query.trim().toLowerCase())
  return matches.sort((a, b) => exact(b) - exact(a))
}
