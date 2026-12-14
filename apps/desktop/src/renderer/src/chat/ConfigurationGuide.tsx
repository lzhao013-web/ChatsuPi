import type { ChatState, SessionSummary, ToolCallView, ToolReceipt } from '@chatsupi/core/chat-contracts'

import type { SettingsPage } from './GlobalSettings'

export interface GuideReference { kind: 'session' | 'entity' | 'preset' | 'scene' | 'global'; id: string; label: string; page?: SettingsPage }
const kinds = { session: '会话', entity: '实体', preset: '预设', scene: '场景', global: '应用' }
export const referenceLabel = (ref: GuideReference) => `${kinds[ref.kind]}：${ref.label}`
export function sessionReference(state: ChatState, target: SessionSummary): GuideReference {
  const scene = state.scenes.find(s => s.id === target.sceneId)
  const owner = scene ? scene.name || scene.memberIds.map(id => state.entities.find(e => e.id === id)?.name).join('、') : state.entities.find(e => e.id === target.entityId)?.name
  return { kind: 'session', id: target.id, label: `${owner ?? '配置异常'} / ${target.title}` }
}
/** 入口只取自已成功执行的配置工具结果，不解析模型回复中的链接。 */
export function configurationDestinations(calls: ToolCallView[], state: ChatState) {
  const results = new Map<string, Map<string, GuideReference>>()
  for (const call of calls) {
    if (call.status !== 'succeeded' || call.tool?.moduleId !== 'configuration-tools') continue
    const changed = 'result' in call ? call.changePreview?.kind === 'configuration' : !!call.configuration
    if (!changed && call.tool.toolId !== 'local-settings-page') continue
    const details: ToolReceipt | undefined = 'result' in call ? JSON.parse(call.result).details : call.details
    const links = results.get(call.runId) ?? new Map<string, GuideReference>()
    if (details?.sceneId) {
      const scene = state.scenes.find(s => s.id === details.sceneId)
      if (scene) links.set(`scene:${scene.id}`, { kind: 'scene', id: scene.id, label: scene.name || '场景设置' })
    }
    let ref: GuideReference | undefined
    if (details?.sessionId) { const s = state.sessions.find(s => s.id === details.sessionId); if (s) ref = sessionReference(state, s) }
    else if (details?.entityId) { const e = state.entities.find(e => e.id === details.entityId); if (e) ref = { kind: 'entity', id: e.id, label: e.name } }
    else if (details?.presetId) { const p = state.presets.find(p => p.id === details.presetId); if (p) ref = { kind: 'preset', id: p.id, label: p.name } }
    else if (details?.globalSettings) ref = { kind: 'global', id: 'global', label: '全局设置' }
    else if (details?.localPage) {
      const local = details.localPage, module = state.modules.find(m => m.globalSettings?.editor === local)
      const page = local === 'models' || local === 'local-data' ? local : module ? `module:${module.moduleId}` as const : null
      if (page) ref = { kind: 'global', id: page, page, label: module?.globalSettings?.label ?? (page === 'models' ? '模型配置' : '本地数据') }
    }
    if (ref) links.set(`${ref.kind}:${ref.id}`, ref)
    if (links.size) results.set(call.runId, links)
  }
  return results
}
