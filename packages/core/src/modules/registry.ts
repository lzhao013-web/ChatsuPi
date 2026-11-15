import type { z } from 'zod'
import { createHash } from 'node:crypto'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { ToolInfo } from '../contracts/tools'

export class ToolError extends Error {}
export interface ToolContribution { toolId: string; issue?: string; tool: AgentTool; scope: (args: unknown) => Promise<string> }
export interface ResolvedTool extends ToolContribution { info: ToolInfo }
import type { ModuleInstance, ModuleMode, VariableName } from '../contracts/chat'

export interface Contribution { contributionId: string; name: string; text: string; mode: ModuleMode; template: boolean }
export interface VariableContribution { name: VariableName; value: string }
export interface InitialMessage { initialMessageId: string; role: 'assistant'; text: string; template: boolean }
interface ModuleOutput { contributions: Contribution[]; variables: VariableContribution[] }
export interface ModuleDefinition<T extends Record<string, unknown>> {
  moduleId: string; name: string; version: string; configVersion: number; repeatable: boolean
  configSchema: z.ZodType<T>
  contributeContext: (config: T) => Contribution[]
  contributeVariables?: (config: T) => VariableContribution[]
  contributeInitialMessages?: (config: T) => InitialMessage[]
  contributeTools?: (config: T) => ToolContribution[]
}
interface RegisteredModule {
  toolModule: boolean
  moduleId: string; name: string; version: string; configVersion: number; repeatable: boolean
  resolve: (config: Record<string, unknown>) => ModuleOutput
  initialMessages: (config: Record<string, unknown>) => InitialMessage[]
  tools: (config: Record<string, unknown>) => ToolContribution[]
}
export interface AppPreset { id: string; name: string; createInstances: (name: string) => ModuleInstance[] }

export class ModuleRegistry {
  private readonly definitions = new Map<string, RegisteredModule>()

  register<T extends Record<string, unknown>>(definition: ModuleDefinition<T>): void {
    if (this.definitions.has(definition.moduleId)) throw new Error(`模块重复注册：${definition.moduleId}`)
    this.definitions.set(definition.moduleId, {
      toolModule: definition.contributeTools !== undefined,
      moduleId: definition.moduleId, name: definition.name, version: definition.version,
      configVersion: definition.configVersion, repeatable: definition.repeatable,
      resolve: (config) => {
        const parsed = definition.configSchema.parse(config)
        return { contributions: definition.contributeContext(parsed), variables: definition.contributeVariables?.(parsed) ?? [] }
      },
      initialMessages: (config) => definition.contributeInitialMessages?.(definition.configSchema.parse(config)) ?? [],
      tools: (config) => definition.contributeTools?.(definition.configSchema.parse(config)) ?? [],
    })
  }

  list(): Omit<RegisteredModule, 'resolve' | 'initialMessages' | 'tools'>[] {
    return [...this.definitions.values()].map(({ moduleId, name, version, configVersion, repeatable, toolModule }) => ({ moduleId, name, version, configVersion, repeatable, toolModule }))
  }

  private definition(instance: ModuleInstance): RegisteredModule {
    const definition = this.definitions.get(instance.moduleId)
    if (!definition) throw new Error(`模块不可用：${instance.name}（${instance.moduleId}），配置与覆盖已保留`)
    if (instance.configVersion !== definition.configVersion) throw new Error(`模块配置版本不兼容：${instance.name}`)
    return definition
  }
  resolve(instance: ModuleInstance): ModuleOutput & { version: string } {
    const definition = this.definition(instance)
    const output = definition.resolve(instance.config)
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
    const tools = definition.tools(instance.config)
    if (new Set(tools.map((item) => item.toolId)).size !== tools.length) throw new Error('工具 ID 重复')
    return tools.map((item) => ({ ...item, info: {
      enabled: true, issue: item.issue ?? null,
      key: createHash('sha256').update(JSON.stringify([instance.instanceId, instance.moduleId, definition.version, instance.configVersion, instance.config, item.toolId])).digest('hex'),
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
