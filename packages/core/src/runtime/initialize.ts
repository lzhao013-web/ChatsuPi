import { randomUUID } from 'node:crypto'
import type { ChatMessage, Entity, Session } from '../contracts/chat'
import type { ModuleRegistry } from '../modules/registry'
import { buildBindings, renderTemplate } from '../context/templates'

/** 仅在新会话事务中调用。模块声明内容，核心创建消息身份并保存来源。 */
export function initializeMessages(entity: Entity, session: Session, registry: ModuleRegistry): void {
  const included = entity.instances.filter((instance) => session.context.includedInstances.includes(instance.instanceId))
  const sources = included.map((instance) => ({ instance, output: registry.resolve(instance) }))
  const initial = sources.filter(({ instance }) => session.context.instanceStates[instance.instanceId] ?? instance.enabled)
    .flatMap(({ instance, output }) => registry.initialMessages(instance).map((declaration) => ({ instance, output, declaration })))
  if (!initial.length) return
  const { bindings, variableErrors } = buildBindings(sources.map(({ instance, output }) => ({ instance, variables: output.variables })), session)
  if (variableErrors.length) throw new Error(variableErrors.join('\n'))
  for (const { instance, output, declaration } of initial) {
    if (!declaration.text.trim()) continue
    const text = declaration.template ? renderTemplate(declaration.text, bindings) : declaration.text
    const message: ChatMessage = {
      id: randomUUID(), text, author: 'initial', runId: null, status: 'complete', edited: false, createdAt: new Date().toISOString(),
      initialization: structuredClone({ instanceId: instance.instanceId, moduleId: instance.moduleId, moduleVersion: output.version,
        configVersion: instance.configVersion, config: instance.config, initialMessageId: declaration.initialMessageId,
        template: declaration.text, templateEnabled: declaration.template, bindings, renderedText: text }),
    }
    session.messages.push(message)
    session.context.entries.push({ id: randomUUID(), source: { kind: 'message', messageId: message.id }, enabled: true, mode: { kind: 'message', role: declaration.role } })
  }
}
