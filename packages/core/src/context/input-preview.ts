import { attachmentLabel } from '../pi/messages'
import { memoryScopeLabel } from '../contracts/memory'
import { countDefault, type TokenCountSelection, type TokenInput } from './token-count'
import type { ChatInputPreview, CompiledContext, ContextItem, Entity, InputSource, Session, ToolGroup, ToolInfo } from '../contracts/chat'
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

function costs({ messages, toolText }: TokenInput, { countText, serviceTokens }: TokenCountSelection) {
  const counts = [...messages.map(({ text }) => text), toolText].map(countText)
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
const defaultCounter: SelectCounter = () => ({ countText: countDefault })

export function estimateInput(compiled: CompiledContext, tools: ToolInfo[], select: SelectCounter = defaultCounter): number {
  const { input } = prepareInputTokens(compiled, tools)
  return costs(input, select(input)).total
}

const excludedReasons = {
  processed: '已被发送前处理替换', 'instance-disabled': '模块未启用', 'entry-disabled': '已排除上下文', empty: '正文为空', 'replacement-target': '将替换此回复，旧正文不参与',
  'condition-unmet': '未命中世界书关键词', 'source-disabled': '世界书条目已停用', unsupported: '导入设置待处理',
} as const

export function inputSourceIdentity(session: Session, entity: Entity, modules: ModuleDescriptor[], draftId: string | null) {
  const entries = new Map(session.context.entries.map((entry) => [entry.id, entry]))
  const messages = new Map(session.messages.map((message, index) => [message.id, { message, index }]))
  const instances = new Map(entity.instances.map((instance) => [instance.instanceId, instance]))
  const moduleNames = new Map(modules.map((module) => [module.moduleId, module.name]))
  return (item: ContextItem): Pick<InputSource, 'title' | 'origin' | 'activation'> => {
    if (item.processedBy) return { title: item.label, origin: `发送前处理 · ${item.processedBy}` }
    if (item.entryId === 'scene-situation') return { title: item.label, origin: '本场设置 · 当前会话' }
    if (item.entryId === 'scene-public') return { title:item.label,origin:'场景公共资料' }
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

export function describeInput(compiled: CompiledContext, session: Session, entity: Entity, modules: ModuleDescriptor[], tools: ToolInfo[], groups: ToolGroup[], draftId: string | null, select: SelectCounter = defaultCounter): Pick<Extract<ChatInputPreview, { ok: true }>, 'total' | 'sources' | 'excluded' | 'messages'> {
  const { input, allTools, definitions } = prepareInputTokens(compiled, tools)
  const count = costs(input, select(input))
  const sources: InputSource[] = []
  const excluded: Extract<ChatInputPreview, { ok: true }>['excluded'] = []
  const identity = inputSourceIdentity(session, entity, modules, draftId)
  const instances = new Map(entity.instances.map((instance) => [instance.instanceId, instance]))
  const items = new Map(compiled.items.map((item) => [item.entryId, item]))
  const ranges = new Map<number, typeof compiled.mapping>()
  for (const mapping of compiled.mapping) {
    const mapped = ranges.get(mapping.messageIndex)
    if (mapped) mapped.push(mapping)
    else ranges.set(mapping.messageIndex, [mapping])
  }
  const grouped = new Map<string, InputSource>()
  const groupNames = new Map(groups.map((group, index) => [group.id, `第 ${index + 1} 组工具记录`]))
  if (compiled.outputCarrier) {
    compiled.outputCarrier.messages.forEach((message, index) => sources.push({
      id: `carrier-guidance-${index}`, kind: message.role === 'system' ? 'system' : 'reference', title: '正文传输调度', origin: compiled.outputCarrier!.tool.label,
      position: `模型输入第 ${index + 1} 段`, tokens: count.messages[index]!, content: message.content,
    }))
    for (const item of compiled.items) if (item.excluded === null) sources.push({
      id: item.entryId, ...identity(item), kind: item.mode.kind === 'system' ? 'system' : item.mode.kind === 'message' ? 'history' : 'reference',
      position: '已移入临时工具说明，Token 计入该工具定义', tokens: 0, content: item.text,
    })
  } else compiled.messages.forEach((message, index) => {
    const id = message.toolGroupId
    if (id !== undefined) {
      const existing = grouped.get(id)
      const names = message.native?.role === 'assistant' ? message.native.content.filter((part) => part.type === 'toolCall').map((part) => part.name) : []
      if (existing) {
        existing.tokens += count.messages[index]!
        existing.content += `\n\n${message.content}`
      } else {
        const entry: InputSource = { id, kind: 'tools', title: groupNames.get(id)!, origin: names.length ? `历史调用与结果 · ${[...new Set(names)].join('、')}` : '历史调用与结果', position: `从模型输入第 ${index + 1} 段开始`, tokens: count.messages[index]!, content: message.content }
        grouped.set(id, entry)
        sources.push(entry)
      }
      return
    }
    let allocated = 0
    for (const [partIndex, { entryId, end }] of ranges.get(index)!.entries()) {
      const item = items.get(entryId)!
      const isDraft = item.source.kind === 'message' && item.source.messageId === draftId
      // 同一合并消息只估算一次，按正文边界分摊，保留分隔符和取整开销。
      const upTo = message.content.length ? Math.round(count.messages[index]! * end / message.content.length) : count.messages[index]!
      sources.push({
        id: entryId, ...identity(item), tokens: upTo - allocated, content: previewText(item.text, item.images?.length),
        kind: isDraft ? 'draft' : item.mode.kind === 'message' ? 'history' : item.mode.kind === 'history' ? 'reference' : 'system',
        position: item.mode.kind === 'system' ? `合并后的系统指令，第 ${partIndex + 1} 段`
          : item.mode.kind === 'history' ? `模型输入第 ${index + 1} 段，以${item.mode.role === 'user' ? '用户' : '助手'}消息角色插入`
            : `模型输入第 ${index + 1} 段，${item.mode.role === 'user' ? '用户' : '助手'}消息`,
      })
      allocated = upTo
    }
  })
  let allocated = 0
  let length = 1
  const definitionsLength = input.toolText.length
  allTools.forEach((tool, index) => {
    length += JSON.stringify(definitions[index]).length + 1 // 逗号或末尾括号
    const upTo = Math.round(count.toolsCost * length / definitionsLength)
    sources.push({ id: tool.key, kind: 'tools', title: tool.label, origin: `${instances.get(tool.instanceId)?.name ?? '工具模块'} · ${compiled.outputCarrier?.tool.name === tool.name ? '正文传输定义，包含完整上下文' : '本次工具定义'}`, position: '随请求单独发送，不是对话消息', toolDefinition: true, tokens: upTo - allocated, content: JSON.stringify(definitions[index], null, 2) })
    allocated = upTo
  })
  for (const item of compiled.items) if (item.excluded) excluded.push({ id: item.entryId, title: identity(item).title, reason: excludedReasons[item.excluded] })
  const replacedGroups = new Set(compiled.replacedToolGroupIds)
  const retriedGroups = new Set(compiled.retriedToolGroupIds)
  const includedGroups = new Set(compiled.messages.map(message => message.toolGroupId))
  for (const group of groups) {
    const reason = includedGroups.has(group.id) ? null : replacedGroups.has(group.id) ? '将替换此回复，旧工具调用及结果不参与'
      : retriedGroups.has(group.id) ? '本轮从头重试，旧工具调用及结果不参与'
        : session.settings.toolHistoryMode === 'none' ? '本会话设置为不带历史工具调用' : !group.enabled ? '已排除工具历史' : null
    if (reason) excluded.push({ id: group.id, title: groupNames.get(group.id)!, reason })
  }
  return { total: count.total, sources, excluded, messages: (compiled.outputCarrier?.messages ?? compiled.messages).map(({ role, content, images }) => ({ role, content: previewText(content, images?.length) })) }
}
