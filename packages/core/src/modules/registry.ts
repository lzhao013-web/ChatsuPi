import { characterProfileId, moduleFieldValues } from '../contracts/character'
import type { MemoryConfig } from '../contracts/memory'
import { statusStyle } from '../contracts/status-panel'
import type { z } from 'zod'
import type { ModuleDescriptor, ModuleEditor, ModuleGlobalSettings, WorldBookBinding } from '../contracts/presets'
import { createHash } from 'node:crypto'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { ToolInfo } from '../contracts/tools'
import { emptyModuleScope, type ModuleSessionScope, type GlobalConfiguration } from '../contracts/configuration'

export class ToolError extends Error {}
export interface ToolContribution {
  toolId: string; issue?: string; issueAction?: ToolInfo['issueAction']; scopeIdentity?: string | null; tool: AgentTool
  approvalText?: { fields: (args: unknown) => Record<string, string>; execute: (callId: string, args: unknown, fields: Record<string, string>, signal: AbortSignal) => ReturnType<AgentTool['execute']> }
  scope: (args: unknown) => Promise<string>
  // 会话级授权范围不能与单次调用的范围重合。
  sessionGrant?: ToolInfo['sessionGrant']
}
export interface ResolvedTool extends ToolContribution { info: ToolInfo; targetInfo?: (args: unknown) => ToolInfo }
import type { ModuleInstance, ModuleMode, VariableName } from '../contracts/chat'
import type { KeywordLogic } from '../contracts/world-books'
import type { RegexRule } from '../contracts/regex'

export interface KeywordCondition {
  keys: string[]; secondaryKeys: string[]; logic: KeywordLogic; depth: number; caseSensitive: boolean; wholeWords: boolean
}
export interface Contribution {
  contributionId: string; name: string; text: string; mode: ModuleMode; template: boolean
  memoryScope?: MemoryConfig['scope']
  characterDefinition?: true
  sourceDisabled?: true
  reference?: { order: number; bookId: string; entryName: string; relativeTo?: 'before' | 'after'; inactive?: 'source-disabled' | 'unsupported'; condition?: KeywordCondition }
}
export interface VariableContribution { name: VariableName; value: string }
export interface InitialMessageAlternative { id: string; text: string; template: boolean }
export interface InitialMessage {
  initialMessageId: string; role: 'assistant'; text: string; template: boolean
  alternatives?: InitialMessageAlternative[]
}
export interface OutputCarrierDefinition {
  description: string; parameterDescription: string; template: boolean
  messages: { role: 'system' | 'user' | 'assistant'; content: string; enabled: boolean }[]
  contextPrefix: string; contextSuffix: string; messagePrefix: string; messageSuffix: string
}
interface ModuleOutput { contributions: Contribution[]; variables: VariableContribution[] }
export interface ModuleDefinition<T extends Record<string, unknown>> {
  moduleId: string; name: string; version: string; configVersion: number; repeatable: boolean
  configSchema: z.ZodType<T>; defaultConfig: T; editor: ModuleEditor; globalSettings?: ModuleGlobalSettings; experimental?: true
  resourceBinding?: WorldBookBinding & { field: keyof T & string }
  usesWorkspaceDirectory?: true
  memoryBook?: (config: T) => MemoryConfig
  statusStyleId?: (config: T) => string | null
  contributeContext?: (config: T, scope: ModuleSessionScope, instanceId: string) => Contribution[]
  contributeVariables?: (config: T, scope: ModuleSessionScope) => VariableContribution[]
  contributeInitialMessages?: (config: T) => InitialMessage[]
  contributeTools?: (config: T, scope: ModuleSessionScope) => ToolContribution[]
  contributeOutputCarrier?: (config: T) => OutputCarrierDefinition
  contributeRegexRules?: (config: T) => RegexRule[]
}
interface RegisteredModule extends ModuleDescriptor {
  configurationIssue: (config: Record<string, unknown>) => string | null
  normalize: (config: Record<string, unknown>) => Record<string, unknown>
  memoryConfig?: (config: Record<string, unknown>) => MemoryConfig
  statusStyleId?: (config: Record<string, unknown>) => string | null
  resolve: (config: Record<string, unknown>, scope: ModuleSessionScope, instanceId: string) => ModuleOutput
  initialMessages: (config: Record<string, unknown>) => InitialMessage[]
  tools: (config: Record<string, unknown>, scope: ModuleSessionScope) => ToolContribution[]
  outputCarrier: (config: Record<string, unknown>) => OutputCarrierDefinition | undefined
  regexRules: (config: Record<string, unknown>) => RegexRule[]
}

export class ModuleRegistry {
  constructor(private readonly scope: ModuleSessionScope = emptyModuleScope, private readonly definitions = new Map<string, RegisteredModule>()) {}
  forSession(scope: ModuleSessionScope): ModuleRegistry { return new ModuleRegistry(scope, this.definitions) }

  forGlobal(global: GlobalConfiguration): ModuleRegistry {
    return this.forSession({ ...emptyModuleScope, characterProfiles: global.characterProfiles, statusPanels: global.statusPanels ?? [] })
  }

  register<T extends Record<string, unknown>>(definition: ModuleDefinition<T>): void {
    if (this.definitions.has(definition.moduleId)) throw new Error(`模块重复注册：${definition.moduleId}`)
    for (const start of definition.editor.starts ?? []) definition.configSchema.parse(start.config)
    const defaultConfig = definition.configSchema.parse(definition.defaultConfig)
    this.definitions.set(definition.moduleId, {
      ...structuredClone(definition.editor), defaultConfig: structuredClone(defaultConfig),
      ...(definition.globalSettings ? { globalSettings: structuredClone(definition.globalSettings) } : {}),
      ...(definition.experimental ? { experimental: true } : {}),
      hasContextEntries: !!definition.contributeContext && !definition.resourceBinding,
      hasTools: !!definition.contributeTools || !!definition.memoryBook,
      ...(definition.memoryBook ? { memoryConfig: (config: Record<string, unknown>) => definition.memoryBook!(definition.configSchema.parse(config)) } : {}),
      ...(definition.statusStyleId ? { statusStyleId: (config: Record<string, unknown>) => definition.statusStyleId!(definition.configSchema.parse(config)) } : {}),
      ...(definition.resourceBinding ? { resourceBinding: structuredClone(definition.resourceBinding) } : {}),
      ...(definition.usesWorkspaceDirectory ? { usesWorkspaceDirectory: true } : {}),
      moduleId: definition.moduleId, name: definition.name, version: definition.version,
      configVersion: definition.configVersion, repeatable: definition.repeatable,
      configurationIssue: (config) => {
        const result = definition.configSchema.safeParse(config)
        return result.success ? null : `模块配置无效：${result.error.issues.map((issue) => issue.path.length ? `${issue.path.join('.')}：${issue.message}` : issue.message).join('，')}`
      },
      normalize: (config) => {
        const result = definition.configSchema.safeParse(config)
        return result.success ? result.data : config
      },
      resolve: (config, scope, instanceId) => {
        const parsed = definition.configSchema.parse(config)
        return { contributions: definition.contributeContext?.(parsed, scope, instanceId) ?? [], variables: definition.contributeVariables?.(parsed, scope) ?? [] }
      },
      initialMessages: (config) => definition.contributeInitialMessages?.(definition.configSchema.parse(config)) ?? [],
      tools: (config, scope) => definition.contributeTools?.(definition.configSchema.parse(config), scope) ?? [],
      outputCarrier: (config) => definition.contributeOutputCarrier?.(definition.configSchema.parse(config)),
      regexRules: (config) => definition.contributeRegexRules?.(definition.configSchema.parse(config)) ?? [],
    })
  }

  list(): ModuleDescriptor[] {
    return [...this.definitions.values()].map(({ moduleId, name, version, configVersion, repeatable, hasContextEntries, hasTools, usesWorkspaceDirectory, resourceBinding, defaultConfig, description, category, fields, hints, variables, starts, globalSettings, experimental, configLibrary }) =>
      structuredClone({ moduleId, name, version, configVersion, repeatable, hasContextEntries, hasTools, defaultConfig, description, category, fields, hints, variables,
        ...(configLibrary ? { configLibrary } : {}), ...(starts ? { starts } : {}), ...(usesWorkspaceDirectory ? { usesWorkspaceDirectory } : {}), ...(resourceBinding ? { resourceBinding } : {}),
        ...(globalSettings ? { globalSettings } : {}), ...(experimental ? { experimental } : {}) }))
  }

  /** 为编辑器展开已知配置的兼容格式。无效或缺失模块原样保留，问题仍由 issues 展示。 */
  normalize<T extends Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>>(item: T): T {
    const definition = this.definitions.get(item.moduleId)
    return definition?.configVersion === item.configVersion ? { ...item, config: definition.normalize(item.config) } : item
  }

  issues(instances: ModuleInstance[]): string[] {
    // 外部配置文件可能引用已移除的模块。列表保留这些条目，创建和保存仍严格校验。
    const issues: string[] = []
    for (const instance of instances) {
      const issue = this.configurationIssue(instance)
      if (issue) { issues.push(`${instance.name}：${issue}`); continue }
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
  configurationIssue(instance: ModuleInstance): string | null {
    const definition = this.definitions.get(instance.moduleId)
    if (!definition) return `模块不可用（${instance.moduleId}），配置与覆盖已保留`
    if (instance.configVersion !== definition.configVersion) return '模块配置版本不兼容，原配置已保留'
    const values = moduleFieldValues(definition, instance.config, this.scope.characterProfiles)
    if (!values) return '引用的角色设定不存在，请重新选择。'
    const issue = definition.configurationIssue(values)
    if (issue) return issue
    const styleId = definition.statusStyleId?.(instance.config)
    return styleId && this.scope.statusPanels && !statusStyle(this.scope.statusPanels, styleId) ? '引用的状态栏样式不存在' : null
  }
  characterProfileId(instance: Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>) {
    const definition = this.definitions.get(instance.moduleId)
    return definition?.configVersion === instance.configVersion ? characterProfileId(definition, instance.config) : undefined
  }
  private effectiveConfig(definition: RegisteredModule, config: Record<string, unknown>) {
    const values = moduleFieldValues(definition, config, this.scope.characterProfiles)
    if (!values) throw new Error('引用的角色设定不存在，请重新选择。')
    return values
  }
  memoryConfig(instance: ModuleInstance): MemoryConfig | undefined { return this.definitions.get(instance.moduleId)?.memoryConfig?.(instance.config) }
  statusStyleId(instance: Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>): string | null | undefined {
    const definition = this.definitions.get(instance.moduleId)
    if (definition?.configVersion === instance.configVersion && definition.statusStyleId && !definition.configurationIssue(instance.config)) return definition.statusStyleId(instance.config)
  }
  statusPanel(instance: ModuleInstance) {
    const id = this.statusStyleId(instance)
    return id && this.scope.statusPanels ? statusStyle(this.scope.statusPanels, id) : undefined
  }
  resourceField(instance: Pick<ModuleInstance, 'moduleId' | 'configVersion'>): string | undefined {
    const definition = this.definitions.get(instance.moduleId)
    if (definition?.configVersion !== instance.configVersion) return undefined
    return definition.resourceBinding?.field
  }
  resolve(instance: ModuleInstance, selectedResources?: string[]): ModuleOutput & { version: string } {
    const definition = this.definition(instance)
    const resourceField = this.resourceField(instance)
    const config = selectedResources !== undefined && resourceField ? { ...instance.config, [resourceField]: selectedResources } : instance.config
    const output = definition.resolve(this.effectiveConfig(definition, config), this.scope, instance.instanceId)
    if (new Set(output.contributions.map((item) => item.contributionId)).size !== output.contributions.length) throw new Error('模块贡献 ID 重复')
    return { version: definition.version, ...output }
  }
  initialMessages(instance: ModuleInstance): InitialMessage[] {
    const definition = this.definition(instance)
    const messages = definition.initialMessages(this.effectiveConfig(definition, instance.config))
    if (new Set(messages.map((item) => item.initialMessageId)).size !== messages.length) throw new Error('模块初始消息 ID 重复')
    return messages
  }

  tools(instance: ModuleInstance): ResolvedTool[] {
    const definition = this.definition(instance)
    const tools = definition.tools(instance.config, this.scope)
    if (new Set(tools.map((item) => item.toolId)).size !== tools.length) throw new Error('工具 ID 重复')
    return tools.map((item) => ({ ...item, info: {
      enabled: true, issue: item.issue ?? null,
      ...(item.issueAction ? { issueAction: item.issueAction } : {}),
      ...(item.sessionGrant ? { sessionGrant: item.sessionGrant } : {}),
      key: createHash('sha256').update(JSON.stringify([instance.instanceId, instance.moduleId, definition.version, instance.configVersion, instance.config, item.toolId, ...(item.scopeIdentity === undefined ? [] : [item.scopeIdentity])])).digest('hex'),
      instanceId: instance.instanceId, moduleId: instance.moduleId, moduleVersion: definition.version, configVersion: instance.configVersion,
      toolId: item.toolId, name: item.tool.name, label: item.tool.label, description: item.tool.description, parameters: item.tool.parameters,
    } }))
  }

  outputCarrier(instance: ModuleInstance): OutputCarrierDefinition | undefined {
    return this.definition(instance).outputCarrier(instance.config)
  }

  regexRules(instance: ModuleInstance): RegexRule[] {
    return this.definition(instance).regexRules(instance.config)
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
