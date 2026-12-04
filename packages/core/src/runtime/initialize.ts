import { randomUUID } from 'node:crypto'
import type { ChatMessage, Entity, Session } from '../contracts/chat'
import type { ModuleRegistry } from '../modules/registry'
import { buildBindings, renderTemplate, MacroRuntime } from '../context/templates'

/** 仅在新会话事务中调用。模块声明内容，核心创建消息身份并保存来源。 */
export function initializeMessages(entity: Entity, session: Session, registry: ModuleRegistry): void {
  const included = entity.instances.filter((instance) => session.context.includedInstances.includes(instance.instanceId))
  const sources = included.map((instance) => ({ instance, output: registry.resolve(instance) }))
  const initial = sources.filter(({ instance }) => session.context.instanceStates[instance.instanceId] ?? instance.enabled)
    .flatMap(({ instance, output }) => registry.initialMessages(instance).map((declaration) => ({ instance, output, declaration })))
  if (!initial.length) return
  const { bindings, variableErrors } = buildBindings(sources.map(({ instance, output }) => ({ instance, variables: output.variables })), session)
  if (variableErrors.length) throw new Error(variableErrors.join('\n'))
  const now = new Date()
  const renderInitial = (text: string, template: boolean) => {
    const runtime = new MacroRuntime(session.context.macroVariables, undefined, now)
    return { text: template ? renderTemplate(text, bindings, runtime) : text, variables: runtime.snapshot() }
  }
  const commitVariables = (variables: Record<string, string>) => {
    if (JSON.stringify(variables) !== JSON.stringify(session.context.macroVariables ?? {})) session.context.macroVariables = variables
  }
  for (const { instance, output, declaration } of initial) {
    const rawAlternatives = declaration.alternatives?.filter((item) => item.text.trim().length > 0) ?? []
    if (rawAlternatives.length > 1) {
      const candidates = rawAlternatives.map((item) => renderInitial(item.text, item.template))
      const renderedAlternatives = rawAlternatives.map((item, index) => ({
        id: item.id, template: item.text, templateEnabled: item.template, renderedText: candidates[index].text,
      }))
      commitVariables(candidates[0].variables)
      const first = renderedAlternatives[0]
      const message: ChatMessage = {
        id: randomUUID(), text: first.renderedText, author: 'initial', runId: null, status: 'complete', edited: false, createdAt: new Date().toISOString(),
        greetingIndex: 0,
        initialization: structuredClone({
          instanceId: instance.instanceId, moduleId: instance.moduleId, moduleVersion: output.version,
          configVersion: instance.configVersion, config: instance.config, initialMessageId: declaration.initialMessageId,
          template: first.template, templateEnabled: first.templateEnabled, bindings, renderedText: first.renderedText,
          alternatives: renderedAlternatives,
        }),
      }
      session.messages.push(message)
      session.context.entries.push({ id: randomUUID(), source: { kind: 'message', messageId: message.id }, enabled: true, mode: { kind: 'message', role: declaration.role } })
      continue
    }
    const sourceText = rawAlternatives[0]?.text ?? declaration.text
    const sourceTemplate = rawAlternatives[0]?.template ?? declaration.template
    if (!sourceText.trim()) continue
    const rendered = renderInitial(sourceText, sourceTemplate)
    const text = rendered.text
    commitVariables(rendered.variables)
    const message: ChatMessage = {
      id: randomUUID(), text, author: 'initial', runId: null, status: 'complete', edited: false, createdAt: new Date().toISOString(),
      initialization: structuredClone({ instanceId: instance.instanceId, moduleId: instance.moduleId, moduleVersion: output.version,
        configVersion: instance.configVersion, config: instance.config, initialMessageId: declaration.initialMessageId,
        template: sourceText, templateEnabled: sourceTemplate, bindings, renderedText: text }),
    }
    session.messages.push(message)
    session.context.entries.push({ id: randomUUID(), source: { kind: 'message', messageId: message.id }, enabled: true, mode: { kind: 'message', role: declaration.role } })
  }
}
