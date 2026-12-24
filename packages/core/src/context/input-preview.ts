import { attachmentLabel } from '../pi/messages'
import { memoryScopeLabel } from '../contracts/memory'
import { builtinTextCounter, type TokenCountSelection, type TokenInput } from './token-count'
import type { ChatInputPreview, CompiledContext, ContextItem, Entity, InputSource, Session, ToolInfo } from '../contracts/chat'
import type { ContextToolGroup } from '../contracts/tools'
import type { ModuleDescriptor } from '../contracts/presets'

const previewText = (text: string, count?: number) => count ? [text, `附图 ${count} 张`].filter(Boolean).join('\n') : text
const toolDeclaration = ({ name, description, parameters }: ToolInfo) => ({ name, description, parameters })

export function prepareInputTokens(compiled: CompiledContext, tools: ToolInfo[]) {
  const messages = (compiled.outputCarrier?.messages ?? compiled.messages).map(({ native, content, images: attachments }) => {
    if (!native) return { text: [content, ...(attachments ?? []).map((image, i) => attachmentLabel(i, image.resourceId))].join('\n'), images: attachments?.length ?? 0 }
    let images = 0
    const parts = (typeof native.content === 'string' ? [{ type: 'text' as const, text: native.content }] : native.content).flatMap((part) => {
      if (part.type === 'image') { images++; return [] }
      if (part.type === 'text') return [part.text]
      if (part.type === 'thinking') return [part.thinking]
      return [`${part.name}\n${JSON.stringify(part.arguments)}`]
    })
    return { text: parts.join('\n'), images }
  })
  const allTools = [...tools, ...compiled.outputCarrier ? [compiled.outputCarrier.tool] : []]
  const definitions = allTools.map(toolDeclaration)
  const input: TokenInput = { messages, toolText: definitions.length ? JSON.stringify(definitions) : '' }
  return { input, allTools, definitions }
}

function costs({ messages }: TokenInput, counts: number[], serviceTokens?: number) {
  const totalText = counts.reduce((sum, count) => sum + count, 0)
  // 服务返回整段输入的文本计数。用本地计数作为权重分摊，保证各项相加等于总数。
  if (serviceTokens !== undefined && totalText > 0) {
    let weight = 0, allocated = 0
    counts.forEach((count, index) => {
      weight += count
      const end = Math.round(serviceTokens * weight / totalText)
      counts[index] = end - allocated
      allocated = end
    })
  }
  const toolsCost = counts.pop()!
  const messageCosts = messages.map(({ images }, index) => counts[index] + images * 1372)
  return { messages: messageCosts, toolsCost, total: messageCosts.reduce((sum, count) => sum + count, toolsCost) }
}

type SelectCounter = (input: TokenInput) => TokenCountSelection
const defaultCounter: SelectCounter = () => ({ countTexts: builtinTextCounter('') })

function measureInput(compiled: CompiledContext, tools: ToolInfo[], select: SelectCounter) {
  const prepared = prepareInputTokens(compiled, tools)
  const { input } = prepared
  const { countTexts, serviceTokens } = select(input)
  const counts = countTexts([...input.messages.map(({ text }) => text), input.toolText])
  const allocate = (values: number[]) => allocateInput(compiled, prepared, costs(input, values, serviceTokens))
  return Array.isArray(counts) ? allocate(counts) : counts.then(allocate)
}

function allocateInput(compiled: CompiledContext, { input, allTools, definitions }: ReturnType<typeof prepareInputTokens>, count: ReturnType<typeof costs>) {
  const messages = compiled.outputCarrier?.messages ?? compiled.messages
  const tokensBySource: Record<string, number> = {}
  const ranges = new Map<number, typeof compiled.mapping>()
  for (const mapping of compiled.mapping) {
    const mapped = ranges.get(mapping.messageIndex)
    if (mapped) mapped.push(mapping)
    else ranges.set(mapping.messageIndex, [mapping])
  }
  messages.forEach((message, index) => {
    const id = message.toolGroupId
    if (id !== undefined) {
      tokensBySource[id] = (tokensBySource[id] ?? 0) + count.messages[index]
    } else if (compiled.outputCarrier) {
      tokensBySource[`carrier-guidance-${index}`] = count.messages[index]
    } else {
      // 合并消息只估算一次，按正文边界分摊，保留分隔符和取整开销。
      let allocated = 0
      for (const { entryId, end } of ranges.get(index)!) {
        const upTo = message.content.length ? Math.round(count.messages[index] * end / message.content.length) : count.messages[index]
        tokensBySource[entryId] = upTo - allocated
        allocated = upTo
      }
    }
  })
  if (compiled.outputCarrier) {
    for (const item of compiled.items) if (item.excluded === null) tokensBySource[item.entryId] = 0
  }
  let allocated = 0, length = 1
  allTools.forEach((tool, index) => {
    length += JSON.stringify(definitions[index]).length + 1 // 逗号或末尾括号
    const upTo = Math.round(count.toolsCost * length / input.toolText.length)
    tokensBySource[tool.key] = upTo - allocated
    allocated = upTo
  })
  return { total: count.total, tokensBySource, ranges, messages, allTools, definitions }
}

export function estimateInput(compiled: CompiledContext, tools: ToolInfo[], select: SelectCounter = defaultCounter) {
  const measured = measureInput(compiled, tools, select)
  const summary = ({ total, tokensBySource }: ReturnType<typeof allocateInput>) => ({ total, tokensBySource })
  return measured instanceof Promise ? measured.then(summary) : summary(measured)
}

const excludedReasons = {
  compressed: '已由历史摘要替代', processed: '已被发送前处理替换', 'instance-disabled': '模块未启用', 'entry-disabled': '已排除上下文', empty: '正文为空', 'replacement-target': '将替换此回复，旧正文不参与',
  'condition-unmet': '未命中世界书关键词', 'source-disabled': '世界书条目已停用', unsupported: '导入设置待处理',
} as const

export function inputSourceIdentity(session: Session, entity: Entity, modules: ModuleDescriptor[], draftId: string | null) {
  const entries = new Map(session.context.entries.map((entry) => [entry.id, entry]))
  const messages = new Map(session.messages.map((message, index) => [message.id, { message, index }]))
  const instances = new Map(entity.instances.map((instance) => [instance.instanceId, instance]))
  const moduleNames = new Map(modules.map((module) => [module.moduleId, module.name]))
  return (item: ContextItem): Pick<InputSource, 'title' | 'origin' | 'activation'> => {
    if (item.archiveId) return { title: item.label, origin: '上下文压缩 · 当前成员' }
    if (item.processedBy) return { title: item.label, origin: `发送前处理 · ${item.processedBy}` }
    if (item.entryId === 'scene-situation') return { title: item.label, origin: '本场设置 · 当前会话' }
    if (item.entryId === 'scene-public') return { title:item.label,origin:'场景公共资料' }
    if (item.source.kind === 'tool') return { title: item.label, origin: `${instances.get(item.source.instanceId)?.name ?? '工具模块'} · ${item.source.name}` }
    if (item.source.kind === 'custom') return { title: item.label, origin: '手动添加 · 当前会话' }
    if (item.source.kind === 'module') {
      const instance = instances.get(item.source.instanceId)
      const entry = entries.get(item.entryId)
      const label = instance ? moduleNames.get(instance.moduleId) ?? instance.moduleId : '模块'
      if (item.memoryScope) return { title: item.label, origin: `${label} · ${memoryScopeLabel(item.memoryScope)}` }
      const trigger = item.reference?.activation
      const activation = trigger === 'constant' ? '世界书 · 常驻' : trigger
        ? `世界书 · ${trigger.messageId === draftId ? '当前草稿' : `第 ${messages.get(trigger.messageId)!.index + 1} 条消息`}命中「${trigger.keyword}」` : undefined
      return { ...(activation ? { activation } : {}), title: item.label, origin: `${label} · ${entry && 'override' in entry && entry.override !== null ? '会话覆盖' : '实体默认'}` }
    }
    if (item.source.messageId === draftId) return { title: '当前草稿', origin: '聊天输入框 · 尚未保存' }
    const found = messages.get(item.source.messageId)!
    const label = { user: '你的消息', manual: '手动消息', model: '助手回复', initial: '模块开场白' }[found.message.author]
    return { title: `第 ${found.index + 1} 条 · ${label}`, origin: '当前会话' }
  }
}

export async function describeInput(compiled: CompiledContext, session: Session, entity: Entity, modules: ModuleDescriptor[], tools: ToolInfo[], groups: ContextToolGroup[], draftId: string | null, select: SelectCounter = defaultCounter): Promise<Pick<Extract<ChatInputPreview, { ok: true }>, 'total' | 'sources' | 'excluded' | 'messages'>> {
  const { total, tokensBySource, ranges, messages, allTools, definitions } = await measureInput(compiled, tools, select)
  const sources: InputSource[] = []
  const excluded: Extract<ChatInputPreview, { ok: true }>['excluded'] = []
  const identity = inputSourceIdentity(session, entity, modules, draftId)
  const instances = new Map(entity.instances.map((instance) => [instance.instanceId, instance]))
  const items = new Map(compiled.items.map((item) => [item.entryId, item]))
  const messageEntries = new Map(compiled.items.flatMap(item => item.source.kind === 'message' && !item.excluded ? [[item.source.messageId, item.entryId] as const] : []))
  const addItem = (item: ContextItem, position: string, embedded = false) => {
    const trigger = item.reference?.activation
    const draft = item.source.kind === 'message' && item.source.messageId === draftId
    sources.push({
      id: item.entryId, ...identity(item), tokens: tokensBySource[item.entryId], position,
      content: previewText(item.text, item.images?.length),
      kind: draft ? 'draft' : item.mode.kind === 'message' ? 'history' : item.mode.kind === 'history' ? 'reference' : 'system',
      role: item.mode.kind === 'system' ? 'system' : item.mode.role,
      ...(embedded && { transport: 'embedded' }),
      ...(trigger && trigger !== 'constant' && { triggerId: messageEntries.get(trigger.messageId) }),
      ...(item.template && item.templateText !== item.text && { templateText: item.templateText }),
    })
  }
  const grouped = new Map<string, InputSource>()
  const groupNames = new Map(groups.map((group, index) => [group.id, `第 ${index + 1} 组工具记录`]))
  messages.forEach((message, index) => {
    const id = message.toolGroupId
    if (id !== undefined) {
      const existing = grouped.get(id)
      const names = message.native?.role === 'assistant' ? message.native.content.filter((part) => part.type === 'toolCall').map((part) => part.name) : []
      if (existing) {
        existing.content += `\n\n${message.content}`
      } else {
        const entry: InputSource = { id, kind: 'tools', title: groupNames.get(id)!, origin: names.length ? `历史调用与结果 · ${[...new Set(names)].join('、')}` : '历史调用与结果', position: `从模型输入第 ${index + 1} 段开始`, tokens: tokensBySource[id], content: message.content }
        grouped.set(id, entry)
        sources.push(entry)
      }
      return
    }
    if (compiled.outputCarrier) {
      const key = `carrier-guidance-${index}`
      sources.push({
        id: key, transport: 'dispatch', role: message.role, kind: message.role === 'system' ? 'system' : 'reference',
        title: '正文传输调度', origin: compiled.outputCarrier.tool.label, position: `模型输入第 ${index + 1} 段`,
        tokens: tokensBySource[key], content: message.content,
      })
      return
    }
    for (const [partIndex, { entryId }] of ranges.get(index)!.entries()) {
      const item = items.get(entryId)!
      addItem(item, item.mode.kind === 'system' ? `合并后的系统指令，第 ${partIndex + 1} 段`
        : item.mode.kind === 'history' ? `模型输入第 ${index + 1} 段，以${item.mode.role === 'user' ? '用户' : '助手'}消息角色插入`
          : `模型输入第 ${index + 1} 段，${item.mode.role === 'user' ? '用户' : '助手'}消息`)
    }
  })
  if (compiled.outputCarrier) {
    for (const id of compiled.order) {
      const item = items.get(id)!
      if (item.excluded === null) addItem(item, '已移入临时工具说明，Token 计入该工具定义', true)
    }
  }
  allTools.forEach((tool, index) => {
    sources.push({ id: tool.key, kind: 'tools', title: tool.label, origin: `${instances.get(tool.instanceId)?.name ?? '工具模块'} · ${compiled.outputCarrier?.tool.name === tool.name ? '正文传输定义，包含完整上下文' : '本次工具定义'}`, position: '随请求单独发送，不是对话消息', toolDefinition: true, tokens: tokensBySource[tool.key], content: JSON.stringify(definitions[index], null, 2) })
  })
  for (const item of compiled.items) if (item.excluded) excluded.push({ id: item.entryId, title: identity(item).title, reason: excludedReasons[item.excluded] })
  const replacedGroups = new Set(compiled.replacedToolGroupIds)
  const retriedGroups = new Set(compiled.retriedToolGroupIds)
  const includedGroups = new Set(compiled.messages.map(message => message.toolGroupId))
  for (const group of groups) {
    const reason = includedGroups.has(group.id) ? null : replacedGroups.has(group.id) ? '将替换此回复，旧工具调用及结果不参与'
      : retriedGroups.has(group.id) ? '本轮从头重试，旧工具调用及结果不参与'
        : group.otherVersion ? '不属于当前采用的回复版本'
          : compiled.archivedTools?.includes(group.id) ? '上下文压缩已归档此批次' : session.settings.toolHistoryMode === 'none' ? '本会话设置为不带历史工具调用' : !group.enabled ? '已排除工具历史' : null
    if (reason) excluded.push({ id: group.id, title: groupNames.get(group.id)!, reason })
  }
  return { total, sources, excluded, messages: messages.map(({ role, content, images }) => ({ role, content: previewText(content, images?.length) })) }
}
