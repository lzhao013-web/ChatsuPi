import { randomUUID } from 'node:crypto'
import { checkSummary } from '../contracts/dice'
import type { CompiledContext, ContextItem, ContextPreview, CustomEntry, Entity, ModuleEntry, ModuleInstance, ResolvedContext, ResultTarget, Session } from '../contracts/chat'
import type { ModuleRegistry, VariableContribution } from '../modules/registry'
import { buildBindings, renderTemplate, type MacroRuntime } from './templates'
import { compileOutputCarrier } from './output-carrier'
import { projectArchives } from './archives'
import { isEnabledMainTool, resolveTools, type MainTool } from './tools'
import type { ContextToolGroup, ToolGroup } from '../contracts/tools'
import { matchKeywords, projectReferences } from './references'
import { resolveRegexRules } from '../regex/rules'
import { transformContextReplies } from '../regex/execute'

export function entriesFor(instance: ModuleInstance, registry: ModuleRegistry): ModuleEntry[] {
  if (registry.resourceField(instance)) return []
  return registry.resolve(instance).contributions.map((contribution) => ({
    id: randomUUID(), source: { kind: 'module', instanceId: instance.instanceId, contributionId: contribution.contributionId },
    enabled: true, override: null, mode: structuredClone(contribution.mode), template: contribution.template,
    ...(contribution.memoryScope ? { followPlacement: true as const } : {}),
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

/** 只展开供表演参考的角色设定。其他模块只可提供名称绑定，不展开它们的正文或读取历史、世界书。 */
export function resolveCharacterDefinition(entity: Entity, session: Session, registry: ModuleRegistry): string | undefined {
  const included = new Set(session.context.includedInstances)
  const sources = new Map(entity.instances.flatMap((instance) => {
    if (!included.has(instance.instanceId) || !(session.context.instanceStates[instance.instanceId] ?? instance.enabled) ||
      registry.resourceField(instance) || registry.configurationIssue(instance)) return []
    return [[instance.instanceId, { instance, ...registry.resolve(instance) }] as const]
  }))
  const providers = new Map<string, { instance: ModuleInstance; variables: VariableContribution[] }>()
  const definitions = session.context.entries.flatMap((entry) => {
    if (!('override' in entry)) return []
    const { instanceId, contributionId } = entry.source
    const source = sources.get(instanceId)
    const contribution = source?.contributions.find((item) => item.contributionId === contributionId)
    if (!source || !contribution) return []
    providers.set(instanceId, source)
    return entry.enabled && contribution.characterDefinition ? [{ text: entry.override ?? contribution.text, template: entry.template }] : []
  })
  const { bindings } = buildBindings([...providers.values()], session)
  const macros = registry.macroRuntime(session.context.macroVariables)
  return definitions.flatMap(({ text, template }) => {
    // 与对话上下文一致，展开失败时不把未求值的模板当成有效角色说明。
    try { return [(template ? renderTemplate(text, bindings, macros, session.context.customMacros ?? {}) : text).trim()] }
    catch { return [] }
  }).filter(Boolean).join('\n\n') || undefined
}

/** 解析可编辑条目。位置或来源失效仍返回原条目，供界面修正，不生成可发送的替代内容。 */
export async function resolveContext(entity: Entity, session: Session, registry: ModuleRegistry, target: ResultTarget = { kind: 'append' }, macros = registry.macroRuntime(session.context.macroVariables), regexMilliseconds?: number, mainTools: readonly MainTool[] = [], projected = projectReferences(entity, session, registry)): Promise<ResolvedContext> {
  const messages = new Map(session.messages.map(message => [message.id, message]))
  const entries = session.scene ? [...projected.entries] : projected.entries
  const hidden = new Set(session.context.hiddenMessages)
  if (session.scene) {
    const scene = session.scene
    const text = [`在场成员：${scene.memberIds.map(id => scene.names[id]).join('、')}。本轮由${entity.name}发言。其他成员署名的话是对话记录。`, scene.background, ...scene.memberIds.flatMap(id => {
      const role = scene.options?.members?.[id]?.role
      return role ? [`${scene.names[id]}：${role}`] : []
    })].filter(Boolean).join('\n\n')
    if (scene.situation) entries.unshift({ id: 'scene-situation', source: { kind: 'custom' }, name: '本场情况', mode: { kind: 'system' }, template: false, enabled: true, text: `本场情况：\n${scene.situation}` })
    entries.unshift({id:'scene-public',source:{kind:'custom'},name:'场景与发言者',mode:{kind:'system'},template:false,enabled:true,text})
  }
  const characterEntries = new Set<string>()
  const providers = new Map<string, { instance: ModuleInstance; variables: VariableContribution[] }>()
  const items: ContextItem[] = entries.map((entry) => {
    let text = '', defaultText: string | null = null, label = '', defaultMode: ContextItem['defaultMode'] = null
    let images: ContextItem['images']
    let memoryScope: ContextItem['memoryScope']
    let instanceDisabled = false, sourceDisabled = false, issue: string | null = null, template = false, defaultTemplate: boolean | null = null
    if (entry.source.kind === 'module') {
      const moduleEntry = entry as ModuleEntry
      template = moduleEntry.template
      const instance = entity.instances.find((item) => item.instanceId === moduleEntry.source.instanceId)
      instanceDisabled = !(session.context.instanceStates[moduleEntry.source.instanceId] ?? instance?.enabled ?? true)
      label = instance?.name ?? `无法解析的实例 ${moduleEntry.source.instanceId}`
      text = moduleEntry.override ?? ''
      try {
        const declared = projected.declarations.get(entry.id)
        const { contribution, instance: source, variables } = declared
          ? { contribution: declared, instance: instance!, variables: [] }
          : contributionFor(entity, moduleEntry, registry)
        memoryScope = contribution.memoryScope && session.scene?.options?.instances?.some(i => i.instanceId === source.instanceId) ? 'scene' : contribution.memoryScope
        sourceDisabled = contribution.sourceDisabled === true
        if (contribution.characterDefinition) characterEntries.add(entry.id)
        providers.set(source.instanceId, { instance: source, variables })
        defaultText = contribution.text; defaultMode = contribution.mode; defaultTemplate = contribution.template
        text = moduleEntry.override ?? defaultText; label = `${label} · ${contribution.name}`
      } catch (error) { issue = error instanceof Error ? error.message : '模块贡献无法解析，覆盖已保留' }
    } else if (entry.source.kind === 'custom') {
      const custom = entry as CustomEntry
      text = custom.text; label = custom.name; template = custom.template
    } else {
      const source = entry.source
      if (hidden.has(source.messageId)) return {
        entryId: entry.id, source, label: '不在场期间的消息', text: '', defaultText: null, defaultMode, mode: entry.mode,
        issue: null, position: null, template: false, defaultTemplate, templateText: '', expandedText: null, excluded: 'entry-disabled',
      }
      const message = messages.get(source.messageId)
      if (message) {
        images = message.images
        text = message.dice ? `${message.text}\n${checkSummary(message.dice)}` : message.text
        defaultText = text
        label = message.author === 'model' ? '模型回复' : message.author === 'initial' ? '配置的开场白' : '会话消息'
      }
      else { label = '无法解析的会话消息'; issue = '上下文引用的消息不存在' }
    }
    if (images?.length && (entry.mode.kind !== 'message' || entry.mode.role !== 'user')) issue = '附图需要使用普通用户消息角色。请调整位置或排除这条消息。'
    return {
      ...(images && { images }), ...(memoryScope ? { memoryScope } : {}), entryId: entry.id, source: entry.source, label, text, defaultText, defaultMode, mode: entry.mode, issue, position: null,
      template, defaultTemplate, templateText: text, expandedText: null,
      excluded: target.kind === 'replace' && entry.source.kind === 'message' && entry.source.messageId === target.messageId
        ? 'replacement-target' : instanceDisabled ? 'instance-disabled' : !entry.enabled ? 'entry-disabled' : sourceDisabled ? 'source-disabled' : !text && !images?.length ? 'empty' : null,
    }
  })
  const modelMessages = new Map(session.messages.flatMap((message, index) => message.author === 'model'
    ? [[message.id, { depth: session.messages.length - index - 1, authorId: message.speaker?.id ?? entity.id }] as const] : []))
  const ownRules = resolveRegexRules(entity, session, registry)
  const replies = items.flatMap((item) => {
    const model = item.source.kind === 'message' && modelMessages.get(item.source.messageId)
    return model && item.excluded === null && !item.issue ? [{ id: item.entryId, text: item.text, ...model }] : []
  })
  const transformed = await transformContextReplies(replies, authorId => authorId === entity.id ? ownRules : session.scene?.rulesBySpeaker?.[authorId] ?? [], session.scene?.ruleIssues, regexMilliseconds)
  for (const item of items) {
    const result = transformed.get(item.entryId)
    if (result?.error) item.issue = result.error
    else if (result) { item.text = result.text; if (!item.text && !item.images?.length) item.excluded = 'empty' }
  }
  const ordinaryById = new Map(items.flatMap((item) => item.source.kind === 'message' && item.mode.kind === 'message' ? [[item.source.messageId, item] as const] : []))
  const ordinary = session.messages.flatMap((message) => {
    const item = ordinaryById.get(message.id)
    return item ? [item] : []
  })
  const scan = session.messages.flatMap((message) => {
    const item = ordinaryById.get(message.id)
    return item && item.excluded === null && !item.issue && item.text.trim() ? [{ messageId: message.id, text: item.text }] : []
  })
  for (const item of items) {
    const reference = projected.declarations.get(item.entryId)?.reference
    if (!reference) continue
    item.reference = { bookId: reference.bookId, entryName: reference.entryName }
    if (item.excluded === 'instance-disabled' || item.excluded === 'entry-disabled') continue
    if (reference.inactive) { item.excluded = reference.inactive; continue }
    if (item.excluded !== null) continue
    const activation = reference.condition ? matchKeywords(reference.condition, scan) : 'constant' as const
    if (activation) item.reference.activation = activation
    else item.excluded = 'condition-unmet'
  }
  if (session.scene) for (const [index, item] of items.entries()) {
    if (item.source.kind !== 'message' || item.excluded !== null) continue
    const speaker = messages.get(item.source.messageId)?.speaker
    if (!speaker || speaker.id === entity.id) continue
    const entry = entries[index]
    if (item.mode.kind === 'message' && item.mode.role === 'assistant' && !(entry && 'explicitRole' in entry && entry.explicitRole)) item.mode = {kind:'message',role:'user'}
    item.text = `[${speaker.name}] ${item.text}`; item.templateText = item.text
  }
  const variables = buildBindings([...providers.values()], session)
  const historyByBoundary = new Map<number, string[]>()
  const effectiveIndices = ordinary.flatMap((item, index) => item.excluded === null && !item.issue ? [index] : [])
  const prefix = [0]
  const boundaries = new Map<string, number>()
  for (const [index, item] of ordinary.entries()) {
    if (item.source.kind === 'message') boundaries.set(item.source.messageId, index)
    prefix.push(prefix.at(-1)! + (item.excluded === null && !item.issue ? 1 : 0))
  }
  for (const item of items) {
    if (item.mode.kind !== 'history') continue
    const rule = item.mode.position
    let boundary: number
    if (rule === 'start') boundary = 0
    else if (rule === 'end') boundary = ordinary.length
    else if (rule.kind === 'anchor') {
      const index = boundaries.get(rule.messageId)
      if (index === undefined) { item.issue ??= '位置失效：锚点已删除或不再是普通消息，请重新定位或停用该条目'; continue }
      boundary = index + (rule.side === 'after' ? 1 : 0)
    } else if (rule.depth >= effectiveIndices.length) boundary = 0
    else if (rule.depth === 0) boundary = effectiveIndices.at(-1)! + 1
    else boundary = effectiveIndices[effectiveIndices.length - rule.depth]
    item.position = { boundary, ordinaryCount: ordinary.length, effectiveBefore: prefix[boundary]!, effectiveCount: effectiveIndices.length }
    const peers = historyByBoundary.get(boundary)
    if (peers) peers.push(item.entryId)
    else historyByBoundary.set(boundary, [item.entryId])
  }
  const before: string[] = [], after: string[] = [], system: string[] = []
  for (const item of items.filter((item) => item.mode.kind === 'system')) {
    const relative = projected.declarations.get(item.entryId)?.reference?.relativeTo
    ;(relative === 'before' ? before : relative === 'after' ? after : system).push(item.entryId)
  }
  const characterAt = system.findIndex((id) => characterEntries.has(id) && items.some((item) => item.entryId === id && item.excluded === null && !item.issue))
  const order = characterAt === -1 ? [...before, ...system, ...after]
    : [...system.slice(0, characterAt), ...before, system[characterAt]!, ...after, ...system.slice(characterAt + 1)]
  for (const { info, systemInstruction } of mainTools) {
    const text = systemInstruction?.trim()
    if (!text) continue
    const entryId = `tool-instruction:${info.instanceId}:${info.name}`
    items.push({
      entryId, label: `${info.label} · 使用规则`, source: { kind: 'tool', instanceId: info.instanceId, name: info.name },
      mode: { kind: 'system' }, text, templateText: text, template: false, expandedText: null,
      defaultText: null, defaultMode: null, defaultTemplate: null, position: null, excluded: null, issue: null,
    })
    order.push(entryId)
  }
  for (let boundary = 0; boundary <= ordinary.length; boundary++) {
    for (const entryId of historyByBoundary.get(boundary) ?? []) order.push(entryId)
    if (boundary < ordinary.length) order.push(ordinary[boundary].entryId)
  }
  // 无效位置仍可编辑，但不冒充系统区或其他有效历史位置。
  const ordered = new Set(order)
  for (const item of items) if (!ordered.has(item.entryId)) order.push(item.entryId)
  const byId = new Map(items.map((item) => [item.entryId, item]))
  for (const id of order) {
    const item = byId.get(id)!
    if (item.excluded !== null || item.issue) continue
    try {
      item.expandedText = item.template ? renderTemplate(item.templateText, variables.bindings, macros, session.context.customMacros ?? {}) : item.text
      item.text = item.expandedText
      if (!item.text && !item.images?.length) item.excluded = 'empty'
    } catch (error) { item.issue = error instanceof Error ? error.message : '模板展开失败' }
  }
  return { items, order, ...variables, macroVariables: macros.snapshot(), ...(projected.errors.length ? { resourceErrors: projected.errors } : {}), ...(projected.selections.length ? { selectedResources: projected.selections } : {}) }
}

export interface AttemptContext { excludedRuns: ReadonlySet<string>; checkpoint?: readonly ToolGroup[] }

interface PreviewOptions {
  projected?: ReturnType<typeof projectReferences>
  mainTools?: () => MainTool[]
  deferCarrier?: boolean
  attempt?: AttemptContext
}

export async function previewContext(entity: Entity, session: Session, registry: ModuleRegistry, target: ResultTarget = { kind: 'append' }, groups: ContextToolGroup[] = [], allowTools = true, regexMilliseconds?: number, options: PreviewOptions = {}): Promise<ContextPreview> {
  const moduleErrors = entity.instances.flatMap((instance) => {
    if (!session.context.includedInstances.includes(instance.instanceId) || !(session.context.instanceStates[instance.instanceId] ?? instance.enabled)) return []
    const issue = registry.configurationIssue(instance)
    return issue ? [`${instance.name}：${issue}。请修复或在本会话停用此模块`] : []
  })
  if (moduleErrors.length) return { ok: false, error: moduleErrors.join('\n'), items: [], order: [], bindings: [], variableErrors: [] }
  const macros = registry.macroRuntime(session.context.macroVariables)
  const mainTools = allowTools ? options.mainTools?.() ?? resolveTools(entity, session, registry).filter(isEnabledMainTool) : []
  const resolved = await resolveContext(entity, session, registry, target, macros, regexMilliseconds, mainTools, options.projected)
  const invalid = resolved.items.filter((item) => item.issue && !['instance-disabled', 'entry-disabled', 'replacement-target', 'condition-unmet', 'source-disabled', 'unsupported'].includes(item.excluded ?? ''))
  if (invalid.length || resolved.variableErrors.length || resolved.resourceErrors?.length) return { ok: false, ...resolved, error: [...resolved.variableErrors, ...resolved.resourceErrors ?? [], ...invalid.map((item) => `${item.label}：${item.issue}`)].join('\n') }
  projectArchives(resolved, session, groups)
  return assembleContext(entity, session, registry, target, groups, allowTools && !options.deferCarrier, resolved, macros, options.attempt)
}

export const historyContent = (label: string, text: string) => `[历史内注入：${label}]\n${text}\n[/历史内注入]`

export function assembleContext(entity: Entity, session: Session, registry: ModuleRegistry, target: ResultTarget, groups: ContextToolGroup[], allowTools: boolean, resolved: ResolvedContext, macros: MacroRuntime, attempt?: AttemptContext): ContextPreview {
  const replacedToolGroupIds: string[] = [], retriedToolGroupIds: string[] = []
  const enabledGroups = groups.filter((group) => {
    if (attempt?.checkpoint?.some(item => item.id === group.id)) return false
    if (target.kind === 'replace' && group.replyId === target.messageId) { replacedToolGroupIds.push(group.id); return false }
    if (attempt?.excludedRuns.has(group.runId)) { retriedToolGroupIds.push(group.id); return false }
    return !group.otherVersion && session.settings.toolHistoryMode !== 'none' && group.enabled && !resolved.archivedTools?.includes(group.id)
  })
  if (enabledGroups.some((group) => group.beforeMessageId !== null && !resolved.items.some((item) => item.source.kind === 'message' && item.source.messageId === group.beforeMessageId && item.mode.kind === 'message'))) return { ok: false, ...resolved, error: '工具历史的位置失效，请在工具记录中重新定位或排除' }
  const result: CompiledContext = { ...resolved, macroVariables: macros.snapshot(), messages: [], mapping: [], replacedToolGroupIds, ...(retriedToolGroupIds.length ? { retriedToolGroupIds } : {}) }
  const nativeMessages = (group: ToolGroup, keepText: boolean) => group.messages.map(message => {
    // 只对跨轮历史中需要去掉台词的消息写时复制。进入执行器时再统一深拷贝，预览不复制图片。
    const native = !keepText && group.textInReply && message.role === 'assistant'
      ? { ...message, content: message.content.filter(block => block.type !== 'text') } : message
    // 预览只标明图片所在位置，图片数据保留在原生工具结果中。
    const content = native.role === 'toolResult'
      ? native.content.map(part => part.type === 'image' ? { type: part.type, mimeType: part.mimeType } : part)
      : native.content
    return { role: native.role, content: JSON.stringify(content), native, toolGroupId: group.id }
  })
  const addGroups = (before: string | null) => {
    for (const group of enabledGroups) if (group.beforeMessageId === before) result.messages.push(...nativeMessages(group, false))
  }
  const itemsById = new Map(resolved.items.map((item) => [item.entryId, item]))
  const system = resolved.order.map((id) => itemsById.get(id)!).filter((item) => item.mode.kind === 'system' && item.excluded === null)
  if (system.length) {
    // 发送前处理可能追加系统条目，重新装配时仍把工具规则放在系统区末尾。
    system.sort((a, b) => Number(a.source.kind === 'tool') - Number(b.source.kind === 'tool'))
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
    const item = itemsById.get(id)!
    if (item.source.kind === 'message' && item.mode.kind === 'message') addGroups(item.source.messageId)
    if (item.excluded !== null || item.mode.kind === 'system') continue
    const content = item.mode.kind === 'history' && !item.reference ? historyContent(item.label, item.text) : item.text
    result.mapping.push({ entryId: item.entryId, messageIndex: result.messages.length, start: 0, end: content.length })
    result.messages.push({ role: item.mode.role, content, ...(item.images && { images: item.images }) })
  }
  addGroups(null)
  if (allowTools) {
    try {
      result.outputCarrier = compileOutputCarrier(entity, session, registry, result.messages, resolved.bindings, macros)
      result.macroVariables = macros.snapshot()
    } catch (error) {
      return { ok: false, ...resolved, error: error instanceof Error ? error.message : '正文传输模块编译失败' }
    }
  }
  for (const group of attempt?.checkpoint ?? []) {
    const messages = nativeMessages(group, true)
    result.messages.push(...messages)
    result.outputCarrier?.messages.push(...messages)
  }
  return { ok: true, value: result }
}

export async function compileContext(entity: Entity, session: Session, registry: ModuleRegistry, target: ResultTarget = { kind: 'append' }, groups: ContextToolGroup[] = [], allowTools = true, regexMilliseconds?: number): Promise<CompiledContext> {
  const preview = await previewContext(entity, session, registry, target, groups, allowTools, regexMilliseconds)
  if (!preview.ok) throw new Error(preview.error)
  return preview.value
}
