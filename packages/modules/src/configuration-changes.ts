import type { PreparedToolChange, ToolImageInput } from '@chatsupi/core/modules'
import type { ModuleTemplate } from '@chatsupi/core/preset-contracts'
import type { ConfigurationActions } from './configuration-tools'
import { contextText, instructionText } from './context-text'
import { fileTools } from './file-tools'
import { memory } from './memory'

export function moduleTemplate(definition: Pick<ModuleTemplate, 'moduleId' | 'configVersion'>, name: string, config: Record<string, unknown>): ModuleTemplate {
  return { templateId: crypto.randomUUID(), moduleId: definition.moduleId, configVersion: definition.configVersion, name, config, enabled: true }
}
export function instructionModule(text: string) { return moduleTemplate(contextText, '回答规则', { ...instructionText, template: false, text }) }
export function capabilityModule(kind: 'read_files' | 'entity_memory' | 'session_memory') {
  if (kind === 'read_files') return moduleTemplate(fileTools, '只读文件工具', { ...fileTools.defaultConfig, create: false, edit: false })
  const start = memory.editor.starts!.find(s => s.config.scope === (kind === 'entity_memory' ? 'entity' : 'session'))!
  return moduleTemplate(memory, start.name, start.config)
}
type Destination = Partial<Record<'sessionId' | 'entityId' | 'presetId' | 'sceneId', string>> & { globalSettings?: boolean }
// details 供界面跳转。模型只收到执行回执，不返回审批预览中的旧值或原文。
export function output(message: string, details?: Destination, changes?: Record<string, unknown>) {
  const text = details ? JSON.stringify({ status: 'applied', message, ...details, ...changes }) : message
  return { content: [{ type: 'text' as const, text }], details }
}
export function change(title: string, text: string, apply: () => ReturnType<typeof output> | Promise<ReturnType<typeof output>>, image?: ToolImageInput & { id: string }): PreparedToolChange {
  return { preview: { kind: 'configuration', title, text, ...(image && { image }) }, apply: async signal => { signal?.throwIfAborted(); return apply() } }
}

export function prepareEntityCreation(actions: ConfigurationActions, sourceSessionId: string | undefined, name: string,
  target: { modelProfileId: string } | ReturnType<ConfigurationActions['scene']>, modules: ModuleTemplate[],
  description: string, base?: ReturnType<ConfigurationActions['preset']>) {
  actions.validateModuleAssembly([...(base?.moduleIds ?? []), ...modules.map(m => m.moduleId)])
  const scene = 'sceneId' in target ? target : undefined
  const summary = [
    scene ? `归属：「${scene.name}」专属（场景 ID：${scene.sceneId}）。加入默认名册，不创建单聊，也不加入已有会话。`
      : '归属：通用实体。创建首个单聊，沿用当前会话的模型配置。工作目录为空，不复制人设或授权。',
    ...(base ? [`从预设「${base.name}」复制：${base.modules.join('、') || '无模块'}`] : []),
    `新增模块：${modules.map(m => m.name).join('、') || '无'}`,
    ...(description ? [`\n${description}`] : []),
  ].join('\n')
  return change(`新建「${name}」`, summary, () => {
    const { instanceIds, ...result } = actions.create(name, modules, target, base, sourceSessionId)
    return output(scene ? `已创建场景专属实体「${name}」并加入默认名册。未创建单聊。` : `已创建通用实体「${name}」及首个单聊。`, result, { instanceIds })
  })
}
