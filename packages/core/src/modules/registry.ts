import { MacroRuntime } from '../context/macros'
import type { VisualResult } from '../contracts/visuals'
import type { DisplayResource, ReplyResource, ResourcePresentation, ResourcePublication, ResourceSlot } from '../contracts/entity-content'
import type { SessionContext } from '../contracts/chat'
import { entityContentReader, type ContentSource, type PublishedContent } from './entity-content'
import { characterProfileId, moduleFieldValues } from '../contracts/character'
import type { TableConfig } from '../contracts/data-table'
import type { MemoryConfig } from '../contracts/memory'
import { inspectStatusStyle, statusStyleEntry, statusValidationMessage, statusRangeIssue, statusStyle, statusValues, statusValueIssue, panelUpdateMode, type PanelBatch, type PanelProposal, type StatusPanelBinding } from '../contracts/status-panel'
import type { z } from 'zod'
import type { ModuleDescriptor, ModuleEditor, ModuleGlobalSettings, ShareBinding, WorldBookBinding } from '../contracts/presets'
import { createHash } from 'node:crypto'
import type { AgentTool, ToolExecutionMode } from '@earendil-works/pi-agent-core'
import type { GrantDuration, GrantRange, ToolChangePreview, ToolImageInput, ToolInfo, ToolRequestPreview } from '../contracts/tools'
import { emptyModuleScope, type ModuleSessionScope, type GlobalConfiguration } from '../contracts/configuration'

export type { ToolImageInput } from '../contracts/tools'
export type { ImageContent } from '@earendil-works/pi-ai'
export type { ToolExecutionMode } from '@earendil-works/pi-agent-core'
export type ModuleToolResult = Awaited<ReturnType<AgentTool['execute']>> & { resources?: ResourcePublication[] }
export interface ToolExecutionContext {
  modelAcceptsImages: boolean
  reportProgress?: (text: string) => void
  proposePanelUpdate?: (proposal: PanelProposal | PanelBatch) => void
}
export interface ToolRule {
  range: GrantRange
  durations: readonly GrantDuration[]
  /** 同一工具内的稳定资源身份。目标 ID 由核心另行绑定。 */
  identity: readonly (string | number | null)[]
  scope: string
  action?: string
  label?: string
  notice?: string
  confirmLabel?: string
}
export interface ToolPolicy { rules: ToolRule[]; notice?: string; onceLabel?: string; confirmOnce?: boolean; preview?: ToolRequestPreview }
interface ModuleTool extends Omit<AgentTool, 'execute'> {
  execute: (...args: [...Parameters<AgentTool['execute']>, context?: ToolExecutionContext]) => Promise<ModuleToolResult>
  /** 以解析后的参数声明授权范围。自动执行仅用于不披露用户数据、没有外部副作用的操作。 */
  approvalPolicy?: (args: unknown, target?: { id: string; label: string }, signal?: AbortSignal) => 'automatic' | ToolPolicy | Promise<ToolPolicy>
}
export type ToolFailureCode = 'invalid_arguments' | 'target_not_found' | 'version_conflict' | 'unavailable' | 'denied' | 'cancelled' | 'unknown' | 'failed'
export class ToolError extends Error {
  readonly code?: ToolFailureCode
  constructor(message: string, options?: ErrorOptions & { code?: ToolFailureCode }) {
    super(message, options)
    this.code = options?.code
  }
}
/** 只供本机核对，不把预览中的资源信息作为错误发给模型。 */
export class LocalPreviewError extends ToolError {}
export interface PreparedToolChange {
  preview: ToolChangePreview
  /** 仅在本次提议获准后调用，不再从模型参数重建操作。 */
  apply: (signal?: AbortSignal) => Promise<ModuleToolResult>
}
export interface ReviewableTool extends Omit<AgentTool, 'execute'> {
  /** 准备预览本身会透露私有信息时，先单独确认本次检查，不授予写入权限。 */
  preparationCheck?: (args: unknown) => { scope: string; notice: string; onceLabel: string } | undefined
  /** 声明预览所需的图片。resourceId 引用参与上下文的消息附图或本轮工具产出，不是本机素材 ID。 */
  imageInput?: (args: unknown) => (ToolImageInput & { resourceId?: string }) | undefined
  prepareChange: (args: unknown, signal?: AbortSignal, localImageId?: string) => Promise<PreparedToolChange>
}
/** 只声明界面数据。没有可执行回调，不能作为免授权的业务工具。 */
export interface ReplyActionsTool extends Omit<AgentTool, 'execute'> {
  afterReply: true
}
export interface ToolContribution<T extends ModuleTool | ReviewableTool | ReplyActionsTool = ModuleTool | ReviewableTool | ReplyActionsTool> {
  toolId: string; issue?: string; issueAction?: ToolInfo['issueAction']; tool: T
  /**
   * 声明同批次多个工具调用能否并发执行，默认 'sequential'。
   * 仅应对无状态冲突的只读查询或独立媒体生成工具设为 'parallel'；
   * 授权和参数准备仍按顺序逐个完成，同批混入任意 'sequential' 工具时整批退回串行。
   */
  executionMode?: ToolExecutionMode
  /** 仅在本轮向主模型提供此工具时，将使用规则作为普通文本追加到系统区。 */
  systemInstruction?: string
  /** 需要按错误类别决定后续操作的工具可选择结构化失败回执。 */
  failureFormat?: 'json'
  /** 显式声明时替代整份实例配置，应包含所有会改变执行边界的配置和服务标识。 */
  scopeIdentity?: string | null
  /** 可接收本轮已发布资源的位置。执行时只可投递到这些位置。 */
  resourceSlots?: readonly ResourceSlot[]
  /** 本轮当前工具的产出保存后调用，可追加供模型在后续调用中使用的说明。 */
  onResourcesPublished?: (resources: readonly DisplayResource[]) => string | undefined
  moduleManaged?: ToolInfo['moduleManaged']
  /** 在 SDK 尝试转换参数类型前校验模型原始入参，不含回合控制字段。 */
  validateArguments?: (args: unknown) => void
  /** 按本次调用解析对象。多项匹配由用户选择，授权和执行只使用选中项的参数。 */
  resolveTargets?: (args: unknown) => { id: string; label: string; hint?: string; args: unknown }[] | undefined
  approvalText?: { fields: (args: unknown) => Record<string, string>; execute: (callId: string, args: unknown, fields: Record<string, string>, signal: AbortSignal, context?: ToolExecutionContext) => Promise<ModuleToolResult> }
  /** 仅用于本次预览和记录，不作为授权标识。 */
  scope: (args: unknown) => Promise<string>
  /** 只有明确声明且目标已解析的修改，才能在本轮对同一目标复用。 */
  repeatForTarget?: { label: string; notice: string }
}
export interface ResolvedTool extends ToolContribution { info: ToolInfo; targetInfo?: (args: unknown) => ToolInfo }
import type { ModuleInstance, ModuleMode, VariableName } from '../contracts/chat'
import type { KeywordLogic } from '../contracts/world-books'
import type { ProcessingContribution } from '../contracts/processing'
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
  scenePolicy?: ModuleDescriptor['scenePolicy']
  sceneDefaultConfig?: T
  moduleId: string; name: string; version: string; configVersion: number; repeatable: boolean
  configSchema: z.ZodType<T>; defaultConfig: T; editor: ModuleEditor; globalSettings?: ModuleGlobalSettings; experimental?: true
  resourceBinding?: WorldBookBinding & { field: keyof T & string }
  shareBindings?: Partial<Record<keyof T & string, ShareBinding>>
  usesWorkspaceDirectory?: true
  dataTable?: (config: T) => TableConfig
  memoryBook?: (config: T) => MemoryConfig
  diceSheet?: (config: T) => import('../contracts/dice').CharacterSheet
  statusBinding?: (config: T) => StatusPanelBinding
  presentContent?: (config: T, scope: ModuleSessionScope) => ResourcePresentation | undefined
  contributeVisuals?: (config: T, scope: ModuleSessionScope) => VisualResult | undefined
  publishContent?: (config: T, scope: Omit<ModuleSessionScope, 'content'>, instanceId: string) => PublishedContent[]
  contributeContext?: (config: T, scope: ModuleSessionScope, instanceId: string) => Contribution[]
  contributeVariables?: (config: T, scope: ModuleSessionScope) => VariableContribution[]
  contributeInitialMessages?: (config: T) => InitialMessage[]
  contributeTools?: (config: T, scope: ModuleSessionScope, instanceId?: string) => ToolContribution[]
  contributeOutputCarrier?: (config: T) => OutputCarrierDefinition
  contributeProcessor?: (config: T, scope: ModuleSessionScope) => ProcessingContribution[]
  contributeRegexRules?: (config: T) => RegexRule[]
}
interface BoundConfig {
  config: Record<string, unknown>
  tableConfig?: TableConfig
  memoryConfig?: MemoryConfig
  diceSheet?: import('../contracts/dice').CharacterSheet
  statusBinding?: StatusPanelBinding
  resolve: (scope: ModuleSessionScope, instanceId: string) => ModuleOutput
  presentation?: (scope: ModuleSessionScope) => ResourcePresentation | undefined
  visuals?: (scope: ModuleSessionScope) => VisualResult | undefined
  published?: (scope: ModuleSessionScope, instanceId: string) => PublishedContent[]
  initialMessages: () => InitialMessage[]
  tools: (scope: ModuleSessionScope, instanceId: string) => ToolContribution[]
  outputCarrier: () => OutputCarrierDefinition | undefined
  processor?: (scope: ModuleSessionScope) => ProcessingContribution[]
  regexRules: () => RegexRule[]
}
type Binding = BoundConfig | { issue: string }
type ConfigSource = Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>
interface RegisteredModule extends ModuleDescriptor { bind: (values: Record<string, unknown>) => Binding }

export class ModuleRegistry {
  constructor(private readonly scope: ModuleSessionScope = emptyModuleScope, private readonly definitions = new Map<string, RegisteredModule>(), private readonly bindings?: ReadonlyMap<ConfigSource, Binding>) {}
  forSession(scope: ModuleSessionScope): ModuleRegistry { return new ModuleRegistry(scope, this.definitions) }
  macroRuntime(variables?: Record<string, string>, now?: Date) {
    return MacroRuntime.withSources(this.scope.randomSources, variables, now)
  }

  /** 只绑定本次读取的实例，下一次读取重新解析外部配置与库引用。 */
  forInstances(instances: ModuleInstance[]) {
    return new ModuleRegistry(this.scope, this.definitions, new Map(instances.map((item) => [item, this.bind(item)])))
  }
  withRuntimeContext(context: Pick<ModuleSessionScope, 'memoryText' | 'messageImages' | 'sessionIllustrations' | 'otherEntityImages' | 'entityAppearance' | 'imageLibrary' | 'sessionId' | 'sceneId' | 'dice' | 'statusText' | 'statusCurrent' | 'statusUpdate' | 'publicField' | 'tableValue' | 'tableMemberId'>) {
    return new ModuleRegistry({ ...this.scope, ...context }, this.definitions, this.bindings)
  }

  contentFor(entity: ContentSource, context?: SessionContext, replies?: readonly ReplyResource[]) {
    // 发布者从自身配置和当前作用域产出叶子值，不递归读取其他模块。
    const scope = { ...this.scope, entityAppearance: entity.appearance, imageLibrary: entity.imageLibrary, content: undefined }
    return entityContentReader(entity, context, instance => {
      const field = this.resourceField(instance), selected = context?.resourceSelections?.[instance.instanceId]
      const bound = this.bind(field && selected ? { ...instance, config: { ...instance.config, [field]: selected } } : instance)
      if ('issue' in bound || !bound.published) return undefined
      const items = bound.published(scope, instance.instanceId)
      let output: ModuleOutput | undefined
      const resolve = () => output ??= bound.resolve(scope, instance.instanceId)
      return { items, context: id => resolve().contributions.find(c => c.contributionId === id), variable: name => resolve().variables.find(v => v.name === name)?.value }
    }, replies)
  }
  withEntityContent(entity: ContentSource, context?: SessionContext, replies?: readonly ReplyResource[]) {
    return new ModuleRegistry({ ...this.scope, content: this.contentFor(entity, context, replies) }, this.definitions, this.bindings)
  }

  forGlobal(global: GlobalConfiguration): ModuleRegistry {
    return this.forSession({ ...emptyModuleScope, randomSources: global.randomSources, characterProfiles: global.characterProfiles, statusPanels: global.statusPanels ?? [], worldBooks: global.worldBooks ?? [] })
  }

  register<T extends Record<string, unknown>>(definition: ModuleDefinition<T>): void {
    if (this.definitions.has(definition.moduleId)) throw new Error(`模块重复注册：${definition.moduleId}`)
    for (const start of definition.editor.starts ?? []) definition.configSchema.parse(start.config)
    const defaultConfig = definition.configSchema.parse(definition.defaultConfig)
    this.definitions.set(definition.moduleId, {
      ...structuredClone(definition.editor), scenePolicy: definition.scenePolicy, defaultConfig: structuredClone(defaultConfig),
      ...(definition.sceneDefaultConfig ? { sceneDefaultConfig: definition.configSchema.parse(definition.sceneDefaultConfig) } : {}),
      ...(definition.globalSettings ? { globalSettings: structuredClone(definition.globalSettings) } : {}),
      ...(definition.experimental ? { experimental: true } : {}),
      hasContextEntries: !!definition.contributeContext && !definition.resourceBinding,
      hasTools: !!definition.contributeTools || !!definition.memoryBook || !!definition.dataTable,
      ...(definition.memoryBook ? { memoryBook: true as const } : {}),
      ...(definition.resourceBinding ? { resourceBinding: structuredClone(definition.resourceBinding) } : {}),
      ...(definition.shareBindings && { shareBindings: structuredClone(definition.shareBindings) }),
      ...(definition.usesWorkspaceDirectory ? { usesWorkspaceDirectory: true } : {}),
      moduleId: definition.moduleId, name: definition.name, version: definition.version,
      configVersion: definition.configVersion, repeatable: definition.repeatable,
      bind(values) {
        const parsed = definition.configSchema.safeParse(values)
        if (!parsed.success) return { issue: '模块配置无效：' + parsed.error.issues.map((issue) => issue.path.length ? `${issue.path.join('.')}：${issue.message}` : issue.message).join('，') }
        const config = parsed.data
        return { config, tableConfig: definition.dataTable?.(config), diceSheet: definition.diceSheet?.(config), memoryConfig: definition.memoryBook?.(config), statusBinding: definition.statusBinding?.(config),
          presentation: definition.presentContent?.bind(undefined, config),
          visuals: definition.contributeVisuals?.bind(undefined, config),
          published: definition.publishContent?.bind(undefined, config),
          resolve: (scope, id) => ({ contributions: definition.contributeContext?.(config, scope, id) ?? [], variables: definition.contributeVariables?.(config, scope) ?? [] }),
          initialMessages: () => definition.contributeInitialMessages?.(config) ?? [],
          tools: (scope, id) => definition.contributeTools?.(config, scope, id) ?? [],
          processor: definition.contributeProcessor?.bind(undefined, config),
          outputCarrier: () => definition.contributeOutputCarrier?.(config), regexRules: () => definition.contributeRegexRules?.(config) ?? [],
        }
      },
    })
  }

  scenePolicy(instance: ModuleInstance) { return this.definitions.get(instance.moduleId)?.scenePolicy }
  list(): ModuleDescriptor[] {
    return [...this.definitions.values()].map(({ scenePolicy, sceneDefaultConfig, moduleId, name, version, configVersion, repeatable, hasContextEntries, hasTools, memoryBook, usesWorkspaceDirectory, resourceBinding, shareBindings, defaultConfig, description, category, fields, hints, variables, starts, groups, globalSettings, experimental, configLibrary }) =>
      structuredClone({ ...(scenePolicy && { scenePolicy }), ...(sceneDefaultConfig && { sceneDefaultConfig }),
        moduleId, name, version, configVersion, repeatable, hasContextEntries, hasTools, defaultConfig, description, category, fields, hints, variables,
        ...(memoryBook ? { memoryBook } : {}), ...(configLibrary ? { configLibrary } : {}), ...(starts ? { starts } : {}), ...(usesWorkspaceDirectory ? { usesWorkspaceDirectory } : {}), ...(resourceBinding ? { resourceBinding } : {}), ...(shareBindings && { shareBindings }),
        ...(groups ? { groups } : {}), ...(globalSettings ? { globalSettings } : {}), ...(experimental ? { experimental } : {}) }))
  }

  /** 为编辑器展开已知配置的兼容格式。无效或缺失模块原样保留，问题仍由 issues 展示。 */
  normalize<T extends Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>>(item: T): T {
    const definition = this.definitions.get(item.moduleId)
    if (definition?.configVersion !== item.configVersion || characterProfileId(definition, item.config)) return item
    const bound = this.bind(item)
    return 'issue' in bound ? item : { ...item, config: bound.config }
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

  private bind(instance: ConfigSource): Binding {
    const prepared = this.bindings?.get(instance)
    if (prepared) return prepared
    const definition = this.definitions.get(instance.moduleId)
    if (!definition) return { issue: `模块不可用（${instance.moduleId}），配置与覆盖已保留` }
    if (definition.configVersion !== instance.configVersion) return { issue: '模块配置版本不兼容，原配置已保留' }
    const values = moduleFieldValues(definition, instance.config, this.scope.characterProfiles)
    return values ? definition.bind(values) : { issue: '引用的角色设定不存在，请重新选择。' }
  }
  private required(instance: ModuleInstance): BoundConfig {
    const binding = this.bind(instance)
    if ('issue' in binding) throw new ToolError(instance.name + '：' + binding.issue)
    return binding
  }
  configurationIssue(instance: ConfigSource): string | null {
    const binding = this.bind(instance)
    if ('issue' in binding) return binding.issue
    const panel = binding.statusBinding
    if (!panel?.styleId || !this.scope.statusPanels) return null
    const resolved = statusStyleEntry(this.scope.statusPanels, panel.styleId)
    if (!resolved) return '引用的状态面板样式不存在'
    const checked = inspectStatusStyle(resolved)
    if (!checked.success) return statusValidationMessage(checked.error)
    for (const [id, value] of Object.entries(panel.initialValues ?? {})) {
      const field = resolved.group.fields.find((item) => item.id === id)
      if (!field) return `初始值引用了不存在的字段「${id}」`
      const issue = statusValueIssue(field, value)
      if (issue) return `初始值：${issue}`
    }
    return statusRangeIssue(resolved.group.fields, statusValues(resolved.group.fields, panel.initialValues))
  }
  characterProfileId(instance: Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>) {
    const definition = this.definitions.get(instance.moduleId)
    return definition?.configVersion === instance.configVersion ? characterProfileId(definition, instance.config) : undefined
  }
  diceSheet(instance: ModuleInstance) {
    const bound = this.bind(instance)
    return 'issue' in bound ? undefined : bound.diceSheet
  }
  tableConfig(instance: ModuleInstance): TableConfig | undefined {
    const bound = this.bind(instance)
    return 'issue' in bound ? undefined : bound.tableConfig
  }
  memoryConfig(instance: ModuleInstance): MemoryConfig | undefined {
    const bound = this.bind(instance)
    return 'issue' in bound ? undefined : bound.memoryConfig
  }
  statusStyleId(instance: ConfigSource) {
    const bound = this.bind(instance)
    return 'issue' in bound ? undefined : bound.statusBinding?.styleId
  }
  statusPanel(instance: ModuleInstance) {
    const bound = this.bind(instance)
    if ('issue' in bound || !bound.statusBinding?.styleId || !this.scope.statusPanels) return undefined
    const panel = statusStyle(this.scope.statusPanels, bound.statusBinding.styleId)
    return panel && { ...panel, update: panelUpdateMode(bound.statusBinding, panel.group), initialValues: bound.statusBinding.initialValues, contentBindings: bound.statusBinding.contentBindings }
  }
  visuals(instance: ModuleInstance) {
    const bound = this.bind(instance)
    return 'issue' in bound ? undefined : bound.visuals?.(this.scope)
  }
  presentation(instance: ModuleInstance) {
    const bound = this.bind(instance)
    return 'issue' in bound ? undefined : bound.presentation?.(this.scope)
  }
  resourceField(instance: Pick<ModuleInstance, 'moduleId' | 'configVersion'>): string | undefined {
    const definition = this.definitions.get(instance.moduleId)
    if (definition?.configVersion !== instance.configVersion) return undefined
    return definition.resourceBinding?.field
  }
  resolve(instance: ModuleInstance, selectedResources?: string[]): ModuleOutput & { version: string } {
    const field = this.resourceField(instance)
    const bound = this.required(field && selectedResources !== undefined ? { ...instance, config: { ...instance.config, [field]: selectedResources } } : instance)
    const output = bound.resolve(this.scope, instance.instanceId)
    if (new Set(output.contributions.map((item) => item.contributionId)).size !== output.contributions.length) throw new Error('模块贡献 ID 重复')
    return { version: this.definitions.get(instance.moduleId)!.version, ...output }
  }
  initialMessages(instance: ModuleInstance): InitialMessage[] {
    const messages = this.required(instance).initialMessages()
    if (new Set(messages.map((item) => item.initialMessageId)).size !== messages.length) throw new Error('模块初始消息 ID 重复')
    return messages
  }

  tools(instance: ModuleInstance): ResolvedTool[] {
    const tools = this.required(instance).tools(this.scope, instance.instanceId)
    const definition = this.definitions.get(instance.moduleId)!
    if (new Set(tools.map((item) => item.toolId)).size !== tools.length) throw new Error('工具 ID 重复')
    return tools.map((item) => ({ ...item, info: {
      enabled: true, issue: item.issue ?? null,
      ...('afterReply' in item.tool ? { afterReply: true as const } : {}),
      ...(item.issueAction ? { issueAction: item.issueAction } : {}),
      ...(item.moduleManaged ? { moduleManaged: item.moduleManaged } : {}),
      key: createHash('sha256').update(JSON.stringify([instance.instanceId, instance.moduleId, definition.version, instance.configVersion, item.toolId,
        item.scopeIdentity === undefined ? instance.config : item.scopeIdentity])).digest('hex'),
      instanceId: instance.instanceId, moduleId: instance.moduleId, moduleVersion: definition.version, configVersion: instance.configVersion,
      toolId: item.toolId, name: item.tool.name, label: item.tool.label, description: item.tool.description, parameters: item.tool.parameters,
    } }))
  }

  outputCarrier(instance: ModuleInstance): OutputCarrierDefinition | undefined {
    return this.required(instance).outputCarrier()
  }

  processors(instance: ModuleInstance) { return this.required(instance).processor?.(this.scope) ?? [] }

  regexRules(instance: ModuleInstance): RegexRule[] {
    return this.required(instance).regexRules()
  }

  validateModuleAssembly(moduleIds: readonly string[], target: 'entity' | 'scene' = 'entity'): void {
    const seen = new Set<string>()
    for (const id of moduleIds) {
      const definition = this.definitions.get(id)
      if (target === 'scene' && !definition?.scenePolicy) throw new ToolError(`「${definition?.name ?? id}」不支持场景装配`)
      if (target === 'entity' && definition?.scenePolicy === 'only') throw new ToolError(`「${definition.name}」只能装配到场景`)
      if (seen.has(id) && definition && !definition.repeatable) {
        throw new ToolError(`模块「${definition.name}」不允许重复装配。请移除提议中的重复能力，或检查已有模块的配置与启用状态。`)
      }
      seen.add(id)
    }
  }

  validateBookBindings(items: readonly ConfigSource[], books: readonly { id: string }[]): void {
    const known = new Set(books.map(book => book.id))
    for (const item of items) {
      const field = this.resourceField(item)
      if (field && Array.isArray(item.config[field]) && item.config[field].some(id => !known.has(id))) {
        throw new ToolError('不能绑定或删除正在引用的世界书，请先调整实体、会话或预设的选书')
      }
    }
  }

  validate(instances: ModuleInstance[], target: 'entity' | 'scene' = 'entity'): void {
    if (this.scope.worldBooks) this.validateBookBindings(instances, this.scope.worldBooks)
    const registry = this.forInstances(instances)
    const ids = new Set<string>()
    for (const instance of instances) {
      if (ids.has(instance.instanceId)) throw new ToolError(`模块「${instance.name}」的实例 ID 重复。新增实例时请使用新 ID。`)
      ids.add(instance.instanceId)
      const issue = registry.configurationIssue(instance)
      if (issue) throw new ToolError(`${instance.name}：${issue}`)
      const table = registry.tableConfig(instance)
      if (table && (target === 'scene') !== (table.scope === 'scene' || table.scope === 'member')) throw new ToolError('数据表保存范围与装配位置不符')
      registry.resolve(instance)
    }
    this.validateModuleAssembly(instances.map(i => i.moduleId), target)
    for (const instance of instances) for (const node of registry.processors(instance)) {
      if (ids.has(node.id)) throw new ToolError(`「${node.name}」的步骤 ID 与其他步骤或模块重复`)
      ids.add(node.id)
    }
  }
}
