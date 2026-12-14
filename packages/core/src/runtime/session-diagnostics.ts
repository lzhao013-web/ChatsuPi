import { isDeepStrictEqual } from 'node:util'
import type { ContextPreview, ModuleInstance, Session } from '../contracts/chat'
import { memoryScopeLabel } from '../contracts/memory'
import type { ModuleDescriptor } from '../contracts/presets'
import type { ModuleRegistry } from '../modules/registry'
import { memoryOperations, memoryTarget } from './memory'
import { activeInstance } from './scene-profile'
import type { sessionModules } from './session-modules'
import type { availableSessionTools } from './session-view'

export interface DiagnosticView extends Pick<ReturnType<typeof availableSessionTools>, 'tools' | 'mainTools'> {
  books: ReturnType<typeof sessionModules>['books']
  preview?: ContextPreview
}

// 只统计实际编译结果。命中词、命中消息、书名、条目和编译错误都可能包含用户内容。
function bookSummary(session: Session, instance: ModuleInstance, field: string, active: boolean, preview?: ContextPreview) {
  const override = session.context.resourceSelections?.[instance.instanceId]
  const defaults = instance.config[field] as string[]
  const selectedCount = (override ?? defaults).length
  const selection = { source: override ? 'session' : 'default', defaultCount: defaults.length, selectedCount }
  if (!active) return { ...selection, effectiveCount: 0, reason: '模块未参与选书。' }
  if (!selectedCount) return { ...selection, effectiveCount: 0, reason: override ? '本会话明确不选书，不跟随默认选择。' : '默认未选书。' }
  if (!preview?.ok) return { ...selection, reason: '已保存的上下文编译失败，无法确认世界书命中。' }
  const compiled = preview.value
  const effectiveCount = compiled.selectedResources?.find(s => s.instanceId === instance.instanceId)?.ids.length ?? 0
  const injected = new Set(compiled.mapping.map(m => m.entryId))
  const hits = { constant: 0, keyword: 0 }
  const excluded: Record<string, number> = {}
  for (const item of compiled.items) {
    if (item.source.kind !== 'module' || item.source.instanceId !== instance.instanceId || !item.reference) continue
    if (item.excluded) excluded[item.excluded] = (excluded[item.excluded] ?? 0) + 1
    else if (item.reference.activation && injected.has(item.entryId)) hits[item.reference.activation === 'constant' ? 'constant' : 'keyword']++
  }
  return { ...selection, effectiveCount, hits, excluded,
    ...(effectiveCount < selectedCount && { reason: '场景和成员选书重复时优先使用成员的配置，不重复注入。' }),
    ...(excluded['condition-unmet'] && { condition: '扫描范围内参与输入的普通消息未满足关键词条件。扫描深度为 0 时不匹配。' }),
  }
}

function contextSummary(session: Session, instanceId: string, preview?: ContextPreview) {
  const items = preview?.ok ? preview.value.items : preview?.items
  return session.context.entries.flatMap(entry => {
    if (!('override' in entry) || entry.source.instanceId !== instanceId) return []
    const item = items?.find(i => i.entryId === entry.id)
    return [{ entryId: entry.id, enabled: entry.enabled, template: entry.template, mode: entry.mode.kind,
      ...(item?.defaultTemplate != null && item.defaultTemplate !== entry.template && { defaultTemplate: item.defaultTemplate }),
      ...(item?.defaultMode && !isDeepStrictEqual(entry.mode, item.defaultMode) && { placementDiffers: true, defaultMode: item.defaultMode.kind }),
      overridden: entry.override !== null, ...(entry.override === '' && { emptyOverride: true }),
      ...(item?.excluded && { excluded: item.excluded }), ...(item?.issue && { issue: '条目解析失败' }),
    }]
  })
}

export function diagnoseInstance(session: Session, instance: ModuleInstance, descriptor: ModuleDescriptor, registry: ModuleRegistry, view?: DiagnosticView) {
  const { instanceId } = instance, { context, scene } = session
  const shared = scene?.options?.instances?.some(i => i.instanceId === instanceId)
  const source = shared ? 'scene' : scene?.options?.members?.[session.entityId]?.instances ? 'member' : 'entity'
  const included = context.includedInstances.includes(instanceId)
  const sessionEnabled = context.instanceStates[instanceId] ?? null
  const enabled = sessionEnabled ?? instance.enabled
  const invalid = !!registry.configurationIssue(instance)
  const field = registry.resourceField(instance)
  const active = activeInstance(context, instance) && !invalid && (!field || instance.enabled)
  const reasons: string[] = []
  if (source === 'member') reasons.push('场景成员使用独立装配，不跟随实体默认模块。')
  if (!included) reasons.push('已装配，尚未纳入本会话。新增实体模块不会自动纳入已有会话。')
  if (!enabled) reasons.push(sessionEnabled === false ? '本会话已停用该实例。' : '实例默认停用，本会话跟随默认值。')
  if (enabled && field && !instance.enabled) reasons.push('世界书还需在装配处启用，单独打开会话开关不能选书。')
  if (invalid) reasons.push('模块配置或引用无效，请在装配处检查。')
  const state = { instanceId, source, included, defaultEnabled: instance.enabled, sessionEnabled, enabled, active, reasons }
  if (invalid) return state
  if (field) return { ...state, worldBooks: bookSummary(session, instance, field, active, view?.preview) }

  const tools = view?.tools.filter(t => t.instanceId === instanceId || (t.shared && t.moduleId === instance.moduleId)).map(tool => ({
    name: tool.name, enabled: tool.enabled, visible: view.mainTools.some(t => t.info === tool),
    ...(tool.afterReply && { afterReply: true }), ...(tool.issue && { issue: tool.issueAction ?? 'configuration' }),
  })) ?? []
  const memory = registry.memoryConfig(instance)
  if (memory) {
    const book = view?.books.find(b => b.instanceId === instanceId)
    const scope = memoryTarget(session, instanceId, memory).scope
    const readOnly = context.readOnlyMemory?.includes(instanceId) ?? false
    const supported = book ? memoryOperations(book) : []
    const operations = tools.some(t => t.visible) ? supported : []
    if (readOnly) reasons.push('本会话已设为只读，模型不能在这本记忆本里写入或删除条目。')
    if (!memory.write) reasons.push('记忆本配置未开放写入和删除。')
    if (!memory.read) reasons.push('记忆本配置未开放按需读取。')
    else if (active && !supported.includes('read')) reasons.push('当前没有可按需读取的已启用条目。')
    if (supported.length && !operations.length) reasons.push('本会话已停用共享记忆工具。')
    return { ...state, tools: supported.length ? tools : [], memory: { scope, sharing: memoryScopeLabel(scope), readOnly,
      configured: { read: memory.read, write: memory.write }, operations } }
  }
  const entries = descriptor.hasContextEntries ? contextSummary(session, instanceId, view?.preview) : undefined
  if (entries?.some(e => e.overridden)) {
    if (entries.some(e => e.emptyOverride)) reasons.push('本会话用空正文覆盖了默认正文，条目不会发送。清空文字不等于恢复默认。')
    reasons.push('已覆盖的条目不跟随默认正文。要重新跟随，在会话的「上下文」展开对应条目，点「恢复默认」下的「正文」。')
  }
  if (entries?.some(e => e.defaultTemplate !== undefined)) reasons.push('模板开关与默认值不同。只恢复模板用 entry.reset 的 template。')
  if (entries?.some(e => e.placementDiffers)) reasons.push('注入位置或角色与默认值不同。只恢复位置用 entry.reset 的 placement。')
  if (entries?.some(e => !e.enabled)) reasons.push('停用的条目不参与输入。')
  if (view?.preview?.ok === false) reasons.push('已保存的上下文编译失败，请在会话的上下文预览中检查。')
  if (active && descriptor.hasTools && !tools.length) reasons.push('当前模块配置没有提供工具。')
  if (tools.some(t => !t.enabled)) reasons.push('本会话关闭的工具对模型不可见。')
  if (descriptor.usesWorkspaceDirectory && !session.settings.workspaceDirectory) reasons.push('尚未选择会话工作目录，依赖目录的工具对模型不可见。')
  const switches = descriptor.usesWorkspaceDirectory && descriptor.fields.filter(f => f.kind === 'boolean')
  return { ...state, entries, ...(descriptor.hasTools && { tools }),
    ...(switches && switches.length && { capabilities: Object.fromEntries(switches.map(f => [f.key, instance.config[f.key] === true])) }),
  }
}
