import { publishedTableValue } from './data-table'
import { DataTables } from '../storage/data-tables'
import { ProcessingStore } from '../storage/processing-store'
import { currentResources, contentRefKey, type AutomaticResource, type ContentDraft, type ContentPreview, type ContentRef } from '../contracts/entity-content'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ModuleInstance, Session } from '../contracts/chat'
import { ToolError, type ModuleRegistry, type PreparedToolChange } from '../modules/registry'
import type { ModuleTemplate } from '../contracts/presets'
import { instantiatePreset } from '../modules/presets'
import type { ChatStore } from '../storage/chat-store'
import { MemoryStore } from '../storage/memory-store'
import { sessionModules } from './session-modules'
import { emptyModuleScope, resolveSessionScope, type GlobalConfiguration } from '../contracts/configuration'
import { StatusStore } from '../storage/status-store'
import { panelUpdateMode, describeStatusAutomaticResources, statusResourcePresentation, resolvePanelContent, preserveStatusActionPermissions, statusPanelConfigVersion, statusStyleEntry, inspectStatusStyle, statusValues, statusPanelBindingSchema, statusPanelLibrarySchema, statusValidationMessage, type StatusAssembly, type StatusAssemblyTarget, type StatusPanel, type StatusPreviewRequest } from '../contracts/status-panel'
import type { EntityManagement } from './entity-management'
import type { GlobalSettings } from './global-settings'

export class StatusAssemblyService {
  private readonly memory: MemoryStore
  private readonly status: StatusStore
  constructor(private readonly store: ChatStore, private readonly registry: ModuleRegistry,
    private readonly settings: GlobalSettings, private readonly entities: EntityManagement,
    private readonly configurationSession: (id: string, version: number) => Session) {
    this.memory = new MemoryStore(store.db)
    this.status = new StatusStore(store.db)
  }

  private entityContentDefaults(global: GlobalConfiguration, draft: ContentDraft) {
    const tables = new DataTables(this.store.db)
    const registry = this.registry.forSession({ ...emptyModuleScope, worldBooks: global.worldBooks, statusPanels: global.statusPanels, characterProfiles: global.characterProfiles,
      userPersona: global.personas.find(p => p.id === global.defaultUserPersonaId) ?? null }).forInstances(draft.instances)
    return registry.withRuntimeContext({
      tableMemberId: draft.sceneMemberId,
      tableValue: (instanceId, viewId) => {
        const instance = draft.instances.find(i => i.instanceId === instanceId)
        const config = instance && registry.tableConfig(instance)
        const view = config?.views.find(v => v.id === viewId && v.publish)
        if (!config || !view) return { issue: '数据表视图不可用' }
        const [preview] = tables.preview(config, [view])
        return publishedTableValue(config, view, preview.result)
      },
    }).contentFor(draft)
  }
  previewEntityContent(draft: ContentDraft, refs: ContentRef[], selections: readonly AutomaticResource[] = []): ContentPreview {
    const reader = this.entityContentDefaults(this.store.configs.global(), draft)
    return { items: reader.list(), resources: currentResources(reader, selections), values: Object.fromEntries(refs.map(ref => [contentRefKey(ref), reader.read(ref)])) }
  }
  private panelCandidates(args: StatusAssemblyTarget, moduleId: string) {
    this.store.configs.flush()
    const session = args.kind === 'session' ? this.store.session(args.target) : null
    if (session?.scene) throw new ToolError('请指定实体或单聊。配置公共面板请用场景的 options.instances。')
    const global = this.store.configs.global()
    const entity = this.store.entity(session?.entityId ?? args.target)
    const candidates = entity.instances.filter(instance => instance.moduleId === moduleId)
    return { global, entity, session, candidates }
  }
  private statusAssemblyTarget(args: StatusAssemblyTarget & { create?: boolean }, moduleId: string, target = this.panelCandidates(args, moduleId)) {
    const { global, entity, session, candidates } = target
    const { create } = args
    if (create && args.instanceId) throw new ToolError('追加面板时不能指定已有实例。')
    if (!create && !args.instanceId && candidates.length > 1) throw new ToolError('目标有多块面板，请指定 instanceId。')
    const prior = create ? undefined : candidates.find(instance => !args.instanceId || instance.instanceId === args.instanceId)
    if (args.instanceId && !prior) throw new ToolError('目标没有此面板实例。')
    const config = statusPanelBindingSchema.safeParse(prior?.config).data
    const entry = config?.styleId ? statusStyleEntry(global.statusPanels ?? [], config.styleId) : undefined
    const design = entry && inspectStatusStyle(entry)
    const binding = entry && design?.success ? { ...entry, design: design.data } : undefined
    const issue = prior && prior.configVersion !== statusPanelConfigVersion ? '已有状态面板使用旧版模块配置。请先在实体设置中修复装配。'
      : prior && !config ? '已有状态面板模块配置无效。请先在实体设置中修复装配。'
      : config?.styleId && !entry ? '引用的状态面板样式不存在。请先在实体设置中重新选择样式。'
      : entry && design && !design.success ? `状态面板「${entry.style.name}」无法使用：${statusValidationMessage(design.error)}。请先在状态面板库手动修复。`
      : undefined
    return { global, entity, prior, config, binding, issue, session }
  }
  statusPreviewDesign(source: StatusPreviewRequest['source'], moduleId: string): StatusPanel {
    if (source.kind === 'draft') return source.design
    const { binding, issue } = this.statusAssemblyTarget(source, moduleId)
    if (issue || !binding) throw new ToolError(issue ?? '目标没有绑定状态面板。可以改为预览草稿。')
    return binding.design
  }
  readStatusAssembly(args: StatusAssemblyTarget, moduleId: string) {
    const target = this.panelCandidates(args, moduleId)
    if (!args.instanceId && target.candidates.length > 1) {
      return { entityId: target.entity.id, panels: target.candidates.map(i => {
        const styleId = statusPanelBindingSchema.safeParse(i.config).data?.styleId
        const style = styleId && statusStyleEntry(target.global.statusPanels ?? [], styleId)?.style.name
        return { instanceId: i.instanceId, name: i.name, styleId, style }
      }) }
    }
    const { global, entity, prior, binding, config, issue, session } = this.statusAssemblyTarget(args, moduleId, target)
    return { entity: entity.name, entityId: entity.id, ...(session && { sessionId: session.id }), ...(prior && { instanceId: prior.instanceId }), name: binding?.style.name, basedOn: { globalRevision: global.revision, entityRevision: entity.revision },
      ...(binding && !issue && {
        htmlPath: ['statusPanels', binding.group.id, 'styles', binding.style.id, 'html'],
        cssPath: ['statusPanels', binding.group.id, 'styles', binding.style.id, 'css'],
      }),
      ...(issue && { issue }), contentSources: this.entityContentDefaults(global, entity).list(), contentBindings: config?.contentBindings,
      initialValues: config?.initialValues, update: config && panelUpdateMode(config, binding?.group), design: issue ? null : binding?.design ?? null }
  }
  prepareStatusAssembly(args: StatusAssembly, module: ModuleTemplate): PreparedToolChange {
    const { global, entity, prior, config, binding, issue: targetIssue, session } = this.statusAssemblyTarget(args, module.moduleId)
    if (targetIssue) throw new ToolError(targetIssue)
    if ((binding && !args.basedOn) || (args.basedOn && (args.basedOn.globalRevision !== global.revision || args.basedOn.entityRevision !== entity.revision))) {
      throw new ToolError('请先读取目标当前面板，再基于返回的修订号重新提出修改。', { code: 'version_conflict' })
    }
    if (session) this.configurationSession(session.id, session.version)
    const { actions = binding?.group.actions, contextRules = binding?.group.contextRules,
      replyChoices = binding?.group.replyChoices, modelActions = binding?.group.modelActions, html, css = binding?.style.css } = args.design
    const fields = binding ? preserveStatusActionPermissions(args.design.fields, binding.group.fields) : args.design.fields
    const design = { fields, actions, contextRules, replyChoices, modelActions, html, css }
    if (args.draftId) {
      // 草稿必须原样装配，包含字段按钮权限。旧版直接传 design 的调用仍按原规则继承。
      const changed = (Object.keys(design) as (keyof StatusPanel)[]).filter(key => !isDeepStrictEqual(design[key], args.design[key]))
      if (changed.length) throw new ToolError(`沿用现有面板的 ${changed.join('、')} 会改变已预览草稿。请先读取面板，明确要保留或清空的配置，再用 patch 重新预览并提交新的 draftId。`)
    }
    const style = { id: binding?.style.id ?? randomUUID(), name: args.name, html, css }
    const groupId = binding?.group.id ?? randomUUID()
    const currentLibrary = global.statusPanels ?? []
    const statusPanels = binding ? currentLibrary.map(group => group.id === groupId ? {
      ...group, fields, actions, contextRules, replyChoices, modelActions, styles: group.styles.map(item => item.id === style.id ? style : item),
    } : group) : [...currentLibrary, { id: groupId, fields, actions, contextRules, replyChoices, modelActions, styles: [style] }]
    const checked = statusPanelLibrarySchema.safeParse(statusPanels)
    if (!checked.success) throw new ToolError(statusValidationMessage(checked.error))
    const nextGlobal = { ...global, statusPanels: checked.data, revision: global.revision + 1 }
    const initialValues = { ...config?.initialValues, ...args.initialValues }
    const contentBindings = { ...config?.contentBindings, ...args.contentBindings }
    const instance: ModuleInstance = {
      ...(prior ?? instantiatePreset({ modules: [module] })[0]),
      config: { update: config ? panelUpdateMode(config, binding?.group) : module.config.update, styleId: style.id, ...(Object.keys(contentBindings).length ? { contentBindings } : {}), ...(Object.keys(initialValues).length ? { initialValues } : {}) },
    }
    const nextEntity = { ...entity, instances: prior ? entity.instances.map(i => i === prior ? instance : i) : [...entity.instances, instance] }
    this.settings.validateStatusLibrary(global, nextGlobal, nextEntity)
    const registry = this.registry.forGlobal(nextGlobal)
    registry.validate([instance])
    const siblings = binding ? new Set(binding.group.styles.map(({ id }) => id)) : new Set<string>()
    const references = (items: Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>[]) => items.some(item => {
      const id = this.registry.statusStyleId(item)
      return id ? siblings.has(id) : false
    })
    const impact = () => ({
      entities: this.store.entityCatalog().entities.filter(item => item.id !== entity.id && references(item.instances))
        .map(({ id, name, revision }) => ({ id, name, revision })),
      presets: this.store.configs.presets().presets.filter(item => references(item.modules)).map(({ id, name, revision }) => ({ id, name, revision })),
      scenes: this.store.scenes.groups().flatMap(({ id, name, revision, options }) => {
        const shared = references(options?.instances ?? [])
        const members = Object.entries(options?.members ?? {}).flatMap(([memberId, profile]) =>
          references(profile.instances ?? []) ? [{ memberId, label: profile.name || this.store.configs.readEntity(memberId).name }] : [])
        return shared || members.length ? [{ id, name, revision, shared, members }] : []
      }),
    })
    const affected = impact()
    const added = fields.filter(field => !binding?.group.fields.some(item => item.id === field.id))
    const resourceScopes = describeStatusAutomaticResources(html)
    const text = [
      `实体：${entity.name}${session ? ` · 会话：${session.title}` : '（已有会话的模块参与设置不变）'}`,
      binding ? '更新已有字段组与当前样式，保留实例、字段 ID、会话值和历史请求。' : '新建状态面板并绑定实体。',
      ...(prior && entity.instances.filter(i => i.moduleId === module.moduleId).length > 1 ? [`目标实例：${prior.name}（${prior.instanceId.slice(-8)}）`] : []),
      ...entity.instances.filter(i => i !== prior && references([i])).map(i => `同一实体中共用字段组的面板：${i.name}（${i.instanceId.slice(-8)}）`),
      ...(added.length ? [`新增字段：${added.map(({ label }) => label).join('、')}`] : []),
      ...resourceScopes.map(scope => `自动接管 · ${scope}`),
      ...(!resourceScopes.length && binding && statusResourcePresentation(binding.design.html).automatic.length ? ['不再自动接管资源。'] : []),
      ...(affected.entities.length ? [`同组实体：${affected.entities.map(({ name }) => name).join('、')}`] : []),
      ...(affected.presets.length ? [`同组预设：${affected.presets.map(({ name }) => name).join('、')}`] : []),
      ...affected.scenes.map(s => `同组场景：${s.name || '未命名场景'}（${s.id.slice(-8)}） · ${[...(s.shared ? ['公共面板'] : []), ...s.members.map(m => `成员「${m.label}」`)].join('、')}`),
      ...(!instance.enabled ? ['实体默认仍停用该面板。'] : []),
      ...(session ? ['同时在指定会话启用模块，不改写其他会话的参与设置。'] : []),
    ].join('\n')
    const draftSession = session && { ...session, context: { ...session.context,
      includedInstances: [...new Set([...session.context.includedInstances, instance.instanceId])],
      instanceStates: { ...session.context.instanceStates, [instance.instanceId]: true },
    } }
    const view = draftSession && sessionModules(this.memory, this.status, this.registry.forSession(resolveSessionScope(nextGlobal, draftSession.settings)), nextEntity, draftSession, { tables: new DataTables(this.store.db), processing: new ProcessingStore(this.store.db) }).panels.find(p => p.view.instanceId === instance.instanceId)!.view
    const values = view ? view.values : statusValues(fields, initialValues)
    const reader = this.entityContentDefaults(nextGlobal, nextEntity)
    const content = view ? view.content : resolvePanelContent(html, contentBindings, reader)
    const resources = view ? view.resources : currentResources(reader, statusResourcePresentation(html).automatic)
    return {
      preview: { kind: 'configuration', title: `装配「${style.name}」`, text, statusPanel: { name: style.name, design, values, content, resources } },
      apply: async (signal) => {
        signal?.throwIfAborted()
        this.store.configs.flush()
        if (this.store.configs.global().revision !== global.revision || this.store.entity(entity.id).revision !== entity.revision) {
          throw new ToolError('实体或状态面板库已更新，请重新试用并确认。', { code: 'version_conflict' })
        }
        if (!isDeepStrictEqual(affected, impact())) throw new ToolError('共享面板的引用已变化，请重新试用并确认。', { code: 'version_conflict' })
        const current = session && this.configurationSession(session.id, session.version)
        this.store.transaction(() => {
          this.store.configs.saveGlobal(nextGlobal)
          this.store.saveEntity(nextEntity)
          if (current) {
            current.context.instanceStates[instance.instanceId] = true
            if (!current.context.includedInstances.includes(instance.instanceId)) this.entities.includeModule(current, instance, registry)
            else this.store.saveSession(current)
          }
        })
        const details = session ? { sessionId: session.id } : { entityId: entity.id }
        const result = { status: 'applied', entityId: entity.id, sessionId: session?.id, instanceId: instance.instanceId, groupId, styleId: style.id,
          draftId: args.draftId, defaultEnabled: instance.enabled, basedOn: { globalRevision: nextGlobal.revision, entityRevision: nextEntity.revision + 1 } }
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details }
      },
    }
  }
}
