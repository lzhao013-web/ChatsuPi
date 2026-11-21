import type { z } from 'zod'
import type { ModuleDescriptor, ModuleEditor, ModuleGlobalSettings } from '../contracts/presets'
import { createHash } from 'node:crypto'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { ToolInfo } from '../contracts/tools'
import { emptyModuleScope, type ModuleSessionScope } from '../contracts/configuration'

export class ToolError extends Error {}
export interface ToolContribution {
  toolId: string; issue?: string; scopeIdentity?: string | null; tool: AgentTool
  scope: (args: unknown) => Promise<string>
  // 会话级授权范围不能与单次调用的范围重合。
  sessionGrant?: ToolInfo['sessionGrant']
}
export interface ResolvedTool extends ToolContribution { info: ToolInfo }
import type { ModuleInstance, ModuleMode, VariableName } from '../contracts/chat'

export interface Contribution { contributionId: string; name: string; text: string; mode: ModuleMode; template: boolean }
export interface VariableContribution { name: VariableName; value: string }
export interface InitialMessageAlternative { id: string; text: string; template: boolean }
export interface InitialMessage {
  initialMessageId: string; role: 'assistant'; text: string; template: boolean
  alternatives?: InitialMessageAlternative[]
}
interface ModuleOutput { contributions: Contribution[]; variables: VariableContribution[] }
export interface ModuleDefinition<T extends Record<string, unknown>> {
  moduleId: string; name: string; version: string; configVersion: number; repeatable: boolean
  configSchema: z.ZodType<T>; defaultConfig: T; editor: ModuleEditor; globalSettings?: ModuleGlobalSettings
  contributeContext: (config: T, scope: ModuleSessionScope) => Contribution[]
  contributeVariables?: (config: T, scope: ModuleSessionScope) => VariableContribution[]
  contributeInitialMessages?: (config: T) => InitialMessage[]
  contributeTools?: (config: T, scope: ModuleSessionScope) => ToolContribution[]
}
interface RegisteredModule extends ModuleDescriptor {
  resolve: (config: Record<string, unknown>, scope: ModuleSessionScope) => ModuleOutput
  initialMessages: (config: Record<string, unknown>) => InitialMessage[]
  tools: (config: Record<string, unknown>, scope: ModuleSessionScope) => ToolContribution[]
}

export class ModuleRegistry {
  constructor(private readonly scope: ModuleSessionScope = emptyModuleScope, private readonly definitions = new Map<string, RegisteredModule>()) {}
  forSession(scope: ModuleSessionScope): ModuleRegistry { return new ModuleRegistry(scope, this.definitions) }

  register<T extends Record<string, unknown>>(definition: ModuleDefinition<T>): void {
    if (this.definitions.has(definition.moduleId)) throw new Error(`模块重复注册：${definition.moduleId}`)
    const defaultConfig = definition.configSchema.parse(definition.defaultConfig)
    this.definitions.set(definition.moduleId, {
      ...structuredClone(definition.editor), defaultConfig: structuredClone(defaultConfig),
      ...(definition.globalSettings ? { globalSettings: structuredClone(definition.globalSettings) } : {}),
      toolModule: definition.contributeTools !== undefined,
      moduleId: definition.moduleId, name: definition.name, version: definition.version,
      configVersion: definition.configVersion, repeatable: definition.repeatable,
      resolve: (config, scope) => {
        const parsed = definition.configSchema.parse(config)
        return { contributions: definition.contributeContext(parsed, scope), variables: definition.contributeVariables?.(parsed, scope) ?? [] }
      },
      initialMessages: (config) => definition.contributeInitialMessages?.(definition.configSchema.parse(config)) ?? [],
      tools: (config, scope) => definition.contributeTools?.(definition.configSchema.parse(config), scope) ?? [],
    })
  }

  list(): ModuleDescriptor[] {
    return [...this.definitions.values()].map(({ moduleId, name, version, configVersion, repeatable, toolModule, defaultConfig, description, category, fields, hints, variables, globalSettings }) =>
      structuredClone({ moduleId, name, version, configVersion, repeatable, toolModule, defaultConfig, description, category, fields, hints, variables, ...(globalSettings ? { globalSettings } : {}) }))
  }

  issues(instances: ModuleInstance[]): string[] {
    // 外部配置文件可能引用已移除的模块。列表保留这些条目，创建和保存仍严格校验。
    const issues: string[] = []
    for (const instance of instances) {
      try { this.resolve(instance) } catch (error) { issues.push(`${instance.name}：${error instanceof Error ? error.message : '配置无效'}`) }
    }
    if (new Set(instances.map((item) => item.instanceId)).size !== instances.length) issues.push('模块实例 ID 重复')
    for (const definition of this.definitions.values()) if (!definition.repeatable && instances.filter((item) => item.moduleId === definition.moduleId).length > 1) issues.push(`${definition.name} 不允许重复装配`)
    return issues
  }

  private definition(instance: ModuleInstance): RegisteredModule {
    const definition = this.definitions.get(instance.moduleId)
    if (!definition) throw new Error(`模块不可用：${instance.name}（${instance.moduleId}），配置与覆盖已保留`)
    if (instance.configVersion !== definition.configVersion) throw new Error(`模块配置版本不兼容：${instance.name}`)
    return definition
  }
  resolve(instance: ModuleInstance): ModuleOutput & { version: string } {
    const definition = this.definition(instance)
    const output = definition.resolve(instance.config, this.scope)
    if (new Set(output.contributions.map((item) => item.contributionId)).size !== output.contributions.length) throw new Error('模块贡献 ID 重复')
    return { version: definition.version, ...output }
  }
  initialMessages(instance: ModuleInstance): InitialMessage[] {
    const messages = this.definition(instance).initialMessages(instance.config)
    if (new Set(messages.map((item) => item.initialMessageId)).size !== messages.length) throw new Error('模块初始消息 ID 重复')
    return messages
  }

  tools(instance: ModuleInstance): ResolvedTool[] {
    const definition = this.definition(instance)
    const tools = definition.tools(instance.config, this.scope)
    if (new Set(tools.map((item) => item.toolId)).size !== tools.length) throw new Error('工具 ID 重复')
    return tools.map((item) => ({ ...item, info: {
      enabled: true, issue: item.issue ?? null,
      ...(item.sessionGrant ? { sessionGrant: item.sessionGrant } : {}),
      key: createHash('sha256').update(JSON.stringify([instance.instanceId, instance.moduleId, definition.version, instance.configVersion, instance.config, item.toolId, ...(item.scopeIdentity === undefined ? [] : [item.scopeIdentity])])).digest('hex'),
      instanceId: instance.instanceId, moduleId: instance.moduleId, moduleVersion: definition.version, configVersion: instance.configVersion,
      toolId: item.toolId, name: item.tool.name, label: item.tool.label, description: item.tool.description, parameters: item.tool.parameters,
    } }))
  }

  validate(instances: ModuleInstance[]): void {
    const ids = new Set<string>()
    const counts = new Map<string, number>()
    for (const instance of instances) {
      if (ids.has(instance.instanceId)) throw new Error('模块实例 ID 重复')
      ids.add(instance.instanceId)
      this.resolve(instance)
      const count = (counts.get(instance.moduleId) ?? 0) + 1
      if (count > 1 && !this.definitions.get(instance.moduleId)!.repeatable) throw new Error('此模块不允许重复装配')
      counts.set(instance.moduleId, count)
    }
  }
}
