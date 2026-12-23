import type { ModuleInstance, SessionContext } from './conversation'
import type { ModuleTemplate } from './presets'
import { processingFlowId, type ProcessingFlow, type ProcessingStep } from './processing'

export type FlowMigration = { owner: string; steps: string[] }
const legacy = (item: ModuleInstance | ModuleTemplate) => item.configVersion === 1 && (item.moduleId === 'before-generation' || item.moduleId === 'after-response')

/** 旧实例身份成为步骤身份。跨步骤引用、视觉联动、历史版本与补跑快照无需改写。 */
export function mergeProcessing<T extends ModuleInstance | ModuleTemplate>(items: T[], migrations?: FlowMigration[]): T[] {
  const steps = items.filter(legacy)
  if (!steps.length) return items
  const owner = crypto.randomUUID(), flow: ProcessingFlow = { before: [], after: [] }
  const ids = steps.map(item => {
    const id = 'instanceId' in item ? item.instanceId : item.templateId
    flow[item.moduleId === 'before-generation' ? 'before' : 'after'].push({ id, name: item.name, enabled: item.enabled, step: item.config.step as ProcessingStep })
    return id
  })
  migrations?.push({ owner, steps: ids })
  const first = steps[0]
  const replacement = { ...first, ...('instanceId' in first ? { instanceId: owner } : { templateId: owner }),
    name: '处理流程', moduleId: processingFlowId, enabled: true, config: { flow } }
  return items.flatMap(item => item === first ? [replacement] : legacy(item) ? [] : [item])
}

export function migrateParticipation(context: Pick<SessionContext, 'includedInstances' | 'instanceStates' | 'processingStates'>, migrations: FlowMigration[]) {
  const included = new Set(context.includedInstances)
  let changed = false
  for (const { owner, steps } of migrations) {
    if (!steps.some(id => included.has(id))) continue
    const states: Record<string, boolean | null> = {}
    for (const id of steps) {
      if (!included.delete(id)) states[id] = null
      else if (id in context.instanceStates) states[id] = context.instanceStates[id]
      delete context.instanceStates[id]
    }
    if (Object.keys(states).length) (context.processingStates ??= {})[owner] = states
    included.add(owner)
    changed = true
  }
  if (changed) context.includedInstances = [...included]
  return changed
}
