import type { ModuleInstance, Session, VariableBinding } from '../contracts/chat'
import type { VariableContribution } from '../modules/registry'
import { MacroRuntime, macroReferences } from './macros'
export { MacroRuntime } from './macros'

export function buildBindings(providers: { instance: ModuleInstance; variables: VariableContribution[] }[], session: Session): { bindings: VariableBinding[]; variableErrors: string[] } {
  const bindings = providers.flatMap(({ instance, variables }) => variables.map(({ name, value }): VariableBinding => {
    const override = session.context.variableOverrides[instance.instanceId]?.[name]
    return { name, instanceId: instance.instanceId, moduleId: instance.moduleId, label: instance.name, defaultValue: value,
      value: override ?? value, overridden: override !== undefined, active: session.context.instanceStates[instance.instanceId] ?? instance.enabled }
  }))
  const variableErrors = (['char', 'user'] as const).flatMap((name) => {
    const active = bindings.filter((binding) => binding.name === name && binding.active)
    return active.length > 1 ? [`变量 {{${name}}} 有重复提供者：${active.map((binding) => binding.label).join('、')}`] : []
  })
  return { bindings, variableErrors }
}

/** 静态检查宏语法并收集名称依赖，不执行随机或变量写入。 */
export function templateReferences(source: string, custom?: Set<string>): Set<VariableBinding['name']> {
  return macroReferences(source, custom)
}

/** 只求值模板中的显式宏，名称和变量的替换值不作为新模板执行。 */
export function renderTemplate(source: string, bindings: VariableBinding[], runtime = new MacroRuntime(), custom?: Record<string, string>): string {
  return runtime.render(source, (name) => {
    const providers = bindings.filter((binding) => binding.name === name && binding.active)
    if (providers.length === 0) throw new Error(`缺少变量 {{${name}}}：请纳入并启用其提供实例，或关闭此条目的模板模式`)
    if (providers.length > 1) throw new Error(`变量 {{${name}}} 有重复提供者，未猜测优先级`)
    if (!providers[0].value.trim()) throw new Error(`变量 {{${name}}} 的有效名称为空，请修改名称绑定`)
    return providers[0].value
  }, custom)
}
