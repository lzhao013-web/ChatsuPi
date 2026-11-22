import type { Entity, Session } from '../contracts/chat'
import type { RuntimeRegexRule } from '../contracts/regex'
import type { ModuleRegistry } from '../modules/registry'

/** 规则只由本会话纳入且启用的模块提供，按实例顺序和规则顺序组成处理链。 */
export function resolveRegexRules(entity: Entity, session: Session, registry: ModuleRegistry): RuntimeRegexRule[] {
  return entity.instances.filter((instance) => session.context.includedInstances.includes(instance.instanceId)
    && (session.context.instanceStates[instance.instanceId] ?? instance.enabled)).flatMap((instance) =>
    registry.regexRules(instance).map((rule) => ({ ...rule, origin: instance.name })))
}
