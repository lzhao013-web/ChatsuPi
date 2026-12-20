import { handoffTool, type Handoff } from './handoff'
import type { Entity, Session } from '../contracts/chat'
import { toolPreferenceKey } from '../contracts/tools'
import type { ModuleRegistry, ReplyActionsTool, ResolvedTool } from '../modules/registry'
import { turnParameters } from '../pi/tool-turn'

export function resolveTools(entity: Entity, session: Session, registry: ModuleRegistry, shared: ResolvedTool[] = [], stage?: (handoff: Handoff) => void): ResolvedTool[] {
  const tools = entity.instances.filter((instance) => session.context.includedInstances.includes(instance.instanceId) &&
    (session.context.instanceStates[instance.instanceId] ?? instance.enabled)).flatMap((instance) => registry.tools(instance))
  tools.push(...shared)
  const handoff = handoffTool(session, entity.id, stage)
  if (handoff) tools.push(handoff)
  const names = tools.filter(item => !item.info.afterReply).map(item => item.tool.name)
  if (new Set(names).size !== names.length || names.some((name) => !/^[a-zA-Z0-9_-]{1,64}$/.test(name))) throw new Error('工具名称冲突或不符合接口约束')
  return tools.map((item) => {
    const parameters = 'afterReply' in item.tool ? item.tool.parameters : turnParameters(item.tool.parameters)
    const enabled = item.info.moduleManaged || !session.context.disabledTools.includes(toolPreferenceKey(item.info))
    return { ...item, tool: { ...item.tool, parameters }, info: { ...item.info, parameters, enabled } }
  })
}

export type MainTool = ResolvedTool & { tool: Exclude<ResolvedTool['tool'], ReplyActionsTool> }
export const isEnabledMainTool = (item: ResolvedTool): item is MainTool => !('afterReply' in item.tool) && item.info.enabled && !item.info.issue
