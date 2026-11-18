import type { ModuleInstance, Session, VariableBinding } from '../contracts/chat'
import type { VariableContribution } from '../modules/registry'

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

function substituteVariables(source: string, resolve: (name: VariableBinding['name']) => string): string {
  return source.replace(/(\\)?\{\{([\s\S]*?)\}\}/g, (_match, escaped: string | undefined, name: string) => {
    if (name !== 'char' && name !== 'user') throw new Error(`未知模板变量 {{${name}}}，只支持 {{char}} 和 {{user}}`)
    return escaped ? `{{${name}}}` : resolve(name)
  })
}

/** 验证变量语法并收集未转义的引用，不要求会话已经绑定名称。 */
export function templateReferences(source: string): Set<VariableBinding['name']> {
  const names = new Set<VariableBinding['name']>()
  substituteVariables(source, (name) => { names.add(name); return '' })
  return names
}

/** 只对原模板扫描一次。替换值不递归解析，转义只适用于两个白名单变量。 */
export function renderTemplate(source: string, bindings: VariableBinding[]): string {
  return substituteVariables(source, (name) => {
    const providers = bindings.filter((binding) => binding.name === name && binding.active)
    if (providers.length === 0) throw new Error(`缺少变量 {{${name}}}：请纳入并启用其提供实例，或关闭此条目的模板模式`)
    if (providers.length > 1) throw new Error(`变量 {{${name}}} 有重复提供者，未猜测优先级`)
    if (!providers[0].value.trim()) throw new Error(`变量 {{${name}}} 的有效名称为空，请修改名称绑定`)
    return providers[0].value
  })
}
