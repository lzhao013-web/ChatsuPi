import { randomUUID } from 'node:crypto'
import type { CompiledContext, ContextItem, ContextPreview, CustomEntry, Entity, ModuleEntry, ModuleInstance, ResolvedContext, ResultTarget, Session } from '../contracts/chat'
import type { ModuleRegistry, VariableContribution } from '../modules/registry'
import { buildBindings, renderTemplate } from './templates'
import type { ContextToolGroup } from '../contracts/tools'

export function entriesFor(instance: ModuleInstance, registry: ModuleRegistry): ModuleEntry[] {
  return registry.resolve(instance).contributions.map((contribution) => ({
    id: randomUUID(), source: { kind: 'module', instanceId: instance.instanceId, contributionId: contribution.contributionId },
    enabled: true, override: null, mode: structuredClone(contribution.mode), template: contribution.template,
  }))
}

export function contributionFor(entity: Entity, entry: ModuleEntry, registry: ModuleRegistry) {
  const instance = entity.instances.find((item) => item.instanceId === entry.source.instanceId)
  if (!instance) throw new Error('上下文引用的模块实例不存在，未自动删除覆盖')
  const output = registry.resolve(instance)
  const contribution = output.contributions.find((item) => item.contributionId === entry.source.contributionId)
  if (!contribution) throw new Error(`贡献无法解析：${instance.name}，已保留覆盖`)
  return { instance, contribution, variables: output.variables }
}

/** 解析可编辑条目。位置或来源失效仍返回原条目，供界面修正，不生成可发送的替代内容。 */
export function resolveContext(entity: Entity, session: Session, registry: ModuleRegistry, target: ResultTarget = { kind: 'append' }): ResolvedContext {
  const providers = new Map<string, { instance: ModuleInstance; variables: VariableContribution[] }>()
  const items: ContextItem[] = session.context.entries.map((entry) => {
    let text = '', defaultText: string | null = null, label = '', defaultMode: ContextItem['defaultMode'] = null
    let instanceDisabled = false, issue: string | null = null, template = false, defaultTemplate: boolean | null = null
    if (entry.source.kind === 'module') {
      const moduleEntry = entry as ModuleEntry
      template = moduleEntry.template
      const instance = entity.instances.find((item) => item.instanceId === moduleEntry.source.instanceId)
      instanceDisabled = !(session.context.instanceStates[moduleEntry.source.instanceId] ?? instance?.enabled ?? true)
      label = instance?.name ?? `无法解析的实例 ${moduleEntry.source.instanceId}`
      text = moduleEntry.override ?? ''
      try {
        const { contribution, instance: source, variables } = contributionFor(entity, moduleEntry, registry)
        providers.set(source.instanceId, { instance: source, variables })
        defaultText = contribution.text; defaultMode = contribution.mode; defaultTemplate = contribution.template
        text = moduleEntry.override ?? defaultText; label = `${label} · ${contribution.name}`
      } catch (error) { issue = error instanceof Error ? error.message : '模块贡献无法解析，覆盖已保留' }
    } else if (entry.source.kind === 'custom') {
      const custom = entry as CustomEntry
      text = custom.text; label = custom.name; template = custom.template
    } else {
      const source = entry.source
      const message = session.messages.find((item) => item.id === source.messageId)
      if (message) { text = message.text; defaultText = text; label = message.author === 'model' ? '模型回复' : message.author === 'initial' ? '配置的开场白' : '会话消息' }
      else { label = '无法解析的会话消息'; issue = '上下文引用的消息不存在' }
    }
    return {
      entryId: entry.id, source: entry.source, label, text, defaultText, defaultMode, mode: entry.mode, issue, position: null,
      template, defaultTemplate, templateText: text, expandedText: null,
      excluded: target.kind === 'replace' && entry.source.kind === 'message' && entry.source.messageId === target.messageId
        ? 'replacement-target' : instanceDisabled ? 'instance-disabled' : !entry.enabled ? 'entry-disabled' : !text ? 'empty' : null,
    }
  })
  const variables = buildBindings([...providers.values()], session)
  for (const item of items) {
    if (item.excluded !== null || item.issue) continue
    try {
      item.expandedText = item.template ? renderTemplate(item.templateText, variables.bindings) : item.text
      item.text = item.expandedText
      if (!item.text) item.excluded = 'empty'
    } catch (error) { item.issue = error instanceof Error ? error.message : '模板展开失败' }
  }
  const ordinary = session.messages.flatMap((message) => {
    const item = items.find((item) => item.source.kind === 'message' && item.source.messageId === message.id && item.mode.kind === 'message')
    return item ? [item] : []
  })
  const effectiveIndices = ordinary.flatMap((item, index) => item.excluded === null && !item.issue ? [index] : [])
  for (const item of items) {
    if (item.mode.kind !== 'history') continue
    const rule = item.mode.position
    let boundary: number
    if (rule === 'start') boundary = 0
    else if (rule === 'end') boundary = ordinary.length
    else if (rule.kind === 'anchor') {
      const index = ordinary.findIndex((item) => item.source.kind === 'message' && item.source.messageId === rule.messageId)
      if (index < 0) { item.issue ??= '位置失效：锚点已删除或不再是普通消息，请重新定位或停用该条目'; continue }
      boundary = index + (rule.side === 'after' ? 1 : 0)
    } else if (rule.depth >= effectiveIndices.length) boundary = 0
    else if (rule.depth === 0) boundary = effectiveIndices.at(-1)! + 1
    else boundary = effectiveIndices[effectiveIndices.length - rule.depth]
    item.position = { boundary, ordinaryCount: ordinary.length, effectiveBefore: effectiveIndices.filter((index) => index < boundary).length, effectiveCount: effectiveIndices.length }
  }
  const order = items.filter((item) => item.mode.kind === 'system').map((item) => item.entryId)
  for (let boundary = 0; boundary <= ordinary.length; boundary++) {
    order.push(...items.filter((item) => item.mode.kind === 'history' && item.position?.boundary === boundary).map((item) => item.entryId))
    if (boundary < ordinary.length) order.push(ordinary[boundary].entryId)
  }
  // 无效位置仍可编辑，但不冒充系统区或其他有效历史位置。
  order.push(...items.filter((item) => !order.includes(item.entryId)).map((item) => item.entryId))
  return { items, order, ...variables }
}

export function previewContext(entity: Entity, session: Session, registry: ModuleRegistry, target: ResultTarget = { kind: 'append' }, groups: ContextToolGroup[] = []): ContextPreview {
  const resolved = resolveContext(entity, session, registry, target)
  const invalid = resolved.items.filter((item) => item.issue && !['instance-disabled', 'entry-disabled', 'replacement-target'].includes(item.excluded ?? ''))
  if (invalid.length || resolved.variableErrors.length) return { ok: false, ...resolved, error: [...resolved.variableErrors, ...invalid.map((item) => `${item.label}：${item.issue}`)].join('\n') }
  const replacedToolGroupIds: string[] = []
  const enabledGroups = groups.filter((group) => {
    if (!group.enabled) return false
    if (target.kind !== 'replace' || group.replyId !== target.messageId) return true
    replacedToolGroupIds.push(group.id)
    return false
  })
  if (enabledGroups.some((group) => group.beforeMessageId !== null && !resolved.items.some((item) => item.source.kind === 'message' && item.source.messageId === group.beforeMessageId && item.mode.kind === 'message'))) return { ok: false, ...resolved, error: '工具历史的位置失效，请在工具记录中重新定位或排除' }
  const result: CompiledContext = { ...resolved, messages: [], mapping: [], replacedToolGroupIds }
  const addGroups = (before: string | null) => {
    for (const group of enabledGroups.filter((item) => item.beforeMessageId === before)) for (const message of group.messages) {
      result.messages.push({ role: message.role, content: JSON.stringify(message.content), native: structuredClone(message), toolGroupId: group.id })
    }
  }
  const effective = resolved.items.filter((item) => item.excluded === null)
  const system = effective.filter((item) => item.mode.kind === 'system')
  if (system.length) {
    let combined = ''
    for (const item of system) {
      if (combined) combined += '\n\n'
      const start = combined.length
      combined += item.text
      result.mapping.push({ entryId: item.entryId, messageIndex: 0, start, end: combined.length })
    }
    result.messages.push({ role: 'system', content: combined })
  }
  for (const id of resolved.order) {
    const item = resolved.items.find((item) => item.entryId === id)!
    if (item.source.kind === 'message' && item.mode.kind === 'message') addGroups(item.source.messageId)
    if (item.excluded !== null || item.mode.kind === 'system') continue
    const content = item.mode.kind === 'history' ? `[历史内注入：${item.label}]\n${item.text}\n[/历史内注入]` : item.text
    result.mapping.push({ entryId: item.entryId, messageIndex: result.messages.length, start: 0, end: content.length })
    result.messages.push({ role: item.mode.role, content })
  }
  addGroups(null)
  return { ok: true, value: result }
}

export function compileContext(entity: Entity, session: Session, registry: ModuleRegistry, target: ResultTarget = { kind: 'append' }, groups: ContextToolGroup[] = []): CompiledContext {
  const preview = previewContext(entity, session, registry, target, groups)
  if (!preview.ok) throw new Error(preview.error)
  return preview.value
}
