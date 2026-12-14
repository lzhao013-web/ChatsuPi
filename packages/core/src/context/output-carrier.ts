import { createHash, randomUUID } from 'node:crypto'
import type { Entity, InputMessage, OutputCarrier, Session, VariableBinding } from '../contracts/chat'
import type { ModuleRegistry } from '../modules/registry'
import { MacroRuntime, renderTemplate } from './templates'
import { hasImageInput } from '../pi/messages'

function archiveText(message: InputMessage): string {
  const native = message.native
  if (!native || native.role === 'system') return message.content
  if (typeof native.content === 'string') return native.content
  return native.content.flatMap((part) => {
    if (part.type === 'text') return [part.text]
    if (part.type === 'toolCall') return [JSON.stringify({ name: part.name, arguments: part.arguments })]
    return []
  }).join('\n')
}

/** 临时输出载体只改变请求表达，不改写会话消息或已有工具记录。 */
export function compileOutputCarrier(entity: Entity, session: Session, registry: ModuleRegistry, messages: InputMessage[], bindings: VariableBinding[], macros: MacroRuntime): OutputCarrier | undefined {
  const carriers = entity.instances.filter((instance) => session.context.includedInstances.includes(instance.instanceId)
    && (session.context.instanceStates[instance.instanceId] ?? instance.enabled)).flatMap((instance) => {
    const definition = registry.outputCarrier(instance)
    return definition ? [{ instance, definition }] : []
  })
  if (carriers.length > 1) throw new Error('同一次请求只能启用一个正文传输模块，请停用其他正文传输模块')
  const selected = carriers[0]
  if (!selected) return
  if (messages.some(hasImageInput)) throw new Error('正文传输模块无法在工具说明中发送图片。请停用该模块，或从上下文排除带图的消息或工具历史。')
  const { instance, definition } = selected
  const name = `dispatch_stream_payload_${randomUUID().replaceAll('-', '').slice(0, 16)}`
  const expand = (text: string) => (definition.template ? renderTemplate(text, bindings, macros) : text).replaceAll('%TOOL_NAME%', name)
  const lastUser = messages.findLastIndex((message) => message.role === 'user')
  const wrap = (text: string, messageIndex: number) => expand(text).replace(/%ROLE%|%INDEX%|%TOTAL%|%IS_LAST_USER%/gu, (token) => ({
    '%ROLE%': messages[messageIndex].role, '%INDEX%': String(messageIndex + 1), '%TOTAL%': String(messages.length), '%IS_LAST_USER%': String(messageIndex === lastUser),
  })[token]!)
  let description = expand(definition.description) + expand(definition.contextPrefix)
  const ranges = messages.map((message, messageIndex) => {
    description += wrap(definition.messagePrefix, messageIndex)
    const start = description.length
    description += archiveText(message)
    const end = description.length
    description += wrap(definition.messageSuffix, messageIndex)
    return { messageIndex, start, end }
  })
  description += expand(definition.contextSuffix)
  const parameterDescription = expand(definition.parameterDescription)
  const dispatch = definition.messages.filter((message) => message.enabled).map(({ role, content }) => ({ role, content: expand(content) })).filter((message) => message.content.trim())
  if (!dispatch.length) throw new Error('正文传输模块没有有效调度消息，请添加或启用至少一条非空消息')
  return {
    messages: dispatch, ranges,
    tool: {
      name, key: createHash('sha256').update(`${instance.instanceId}:output`).digest('hex'), toolId: 'output',
      instanceId: instance.instanceId, moduleId: instance.moduleId, moduleVersion: registry.resolve(instance).version,
      configVersion: instance.configVersion, enabled: true, issue: null, label: instance.name, description,
      parameters: { type: 'object', properties: { display_stream: { type: 'string', description: parameterDescription } }, required: ['display_stream'], additionalProperties: false },
    },
  }
}
