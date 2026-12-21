import { z } from 'zod'
import { visualDesignShape, type VisualTrialData } from '@chatsupi/core/visuals'
import { inspectVisualLink, prepareVisualLink } from './guide-visuals'
import { zhCN } from 'zod/locales'
import { modelRemovalImpact, moduleRemovalImpact } from '@chatsupi/core/configuration-impact'
import { chatCommandSchema, sceneMember, type ChatCommand, type ChatResult, type Entity, type Session, type Scene, type SceneOptions } from '@chatsupi/core/chat-contracts'
import { globalConfigurationSchema, sessionSettingsSchema, type GlobalConfiguration } from '@chatsupi/core/configuration'
import { builtinRandomSource, randomSourceGuide, type RandomSource } from '@chatsupi/core/random-sources'
import { presetContentSchema } from '@chatsupi/core/preset-contracts'
import { instantiatePreset } from '@chatsupi/core/presets'
import type { ChatStore } from '@chatsupi/core/chat-store'
import { ToolError, type ModuleRegistry } from '@chatsupi/core/modules'
import { sceneSessionMemberIds, validateSceneOptions, validateStatusPanelDesigns } from '@chatsupi/core/chat'
import { statusPanelLibraryAuthoringSchema } from '@chatsupi/core/status-panel'
import { sessionSettingActions, type SettingsAccess, type SettingsRead, type SettingsScope } from '@chatsupi/modules'
import { fieldAt, fieldLookupHint, listing, patchSettings, record, resolveSettingValue } from './settings-path'

const scopeNames = { global: '全局', entity: '实体', scene: '场景', session: '会话', preset: '预设' }
function without<T>(shape: Record<string,T>, ...keys: string[]) { return Object.fromEntries(Object.entries(shape).filter(([k]) => !keys.includes(k))) }
function commandShape(type: ChatCommand['type']): Record<string,z.ZodType> { return chatCommandSchema.options.find(s => s.shape.type.value === type)!.shape }
const entitySceneId = z.uuid().nullable().describe('所属场景 ID，null 表示通用实体。单独用 set 修改，设为专属时加入目标默认名册，不改变已有会话。')
const protectedGlobalFields = ['revision', 'schemaVersion', 'autoApproveAllTools']
const shapes: Record<SettingsScope, Record<string,z.ZodType>> = {
  global: {
    ...without(globalConfigurationSchema.shape, ...protectedGlobalFields),
    randomSources: globalConfigurationSchema.shape.randomSources.describe([
      randomSourceGuide,
      'list 列出只读内置源和自定义源，按 ["randomSources", ID] 查 value 读取一个源。数组本身只保存自定义源。',
      '新增用 append，value 示例：{"id":"$new:天气","name":"天气","entries":[{"text":"晴天","weight":3},{"text":"小雨","weight":1}]}。名称唯一，选项是不重复的非空单行文本。缺省权重为 1，至少一项大于 0。按 ID 修改或移除，改名不会更新已有宏。',
      '单独修改权重用 set，path 为 ["randomSources", 源ID, "entries", 从0开始的下标字符串, "weight"]。不重复抽取时每次按余下的权重重新计算。',
      '给实体的上下文文本启用宏：在同一次 update_app_settings 中设置 instances / 实例ID / config 下的 text 和 template（布尔值 true）。',
    ].join('\n')),
  },
  entity: { ...without(commandShape('entity.save'), 'id', 'type', 'revision', 'confirmedRemovedIds', 'confirmedSessionIds'), pinned: z.boolean(), sceneId: entitySceneId },
  scene: without(commandShape('scene.save'), 'type', 'revision', 'id'), preset: without(presetContentSchema.shape, 'importSource'), session: sessionSettingsSchema.in.shape,
}
function checked<T extends ChatCommand['type']>(input: { type: T } & Record<string,unknown>): Extract<ChatCommand, { type: T }> {
  const parsed = chatCommandSchema.safeParse(input, { error: issue => {
    if (issue.code === 'invalid_type' && typeof issue.input === 'string') {
      if (issue.expected === 'boolean') return '需要布尔值，请直接传 true 或 false，不要加引号。'
      if (issue.expected === 'number' || issue.expected === 'int') return '需要数字，请直接传数值，不要加引号。'
      if (issue.expected === 'object' || issue.expected === 'array') return `请直接传入${issue.expected === 'object' ? '对象' : '数组'}，不要转成字符串。`
    }
    return zhCN().localeError(issue)
  } })
  if (!parsed.success) throw new ToolError(parsed.error.issues.map(i => `${i.path.join('.') || '设置'}：${i.message}`).join('\n'))
  return parsed.data as Extract<ChatCommand, { type: T }>
}
const schemaOf = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' })

const memberPaths = ['context', 'tools', 'toolGroups'] as const
type MemberPath = typeof memberPaths[number]
const isMemberPath = (path: string): path is MemberPath => memberPaths.some(field => field === path)

function environment({ name, options }: Pick<Scene, 'name' | 'options'>) {
  return { name, appearance: options?.appearance, imageLibrary: options?.imageLibrary, instances: options?.instances ?? [] }
}

function checkSceneImages(before: SceneOptions, after: SceneOptions, imageId?: string, selected?: string[]) {
  const check = (path: string[], old: string | null | undefined, next: string | null | undefined) => {
    const picked = selected?.length === path.length && path.every((key, index) => selected[index] === key)
    if (picked ? next !== imageId : next != null && next !== old) {
      throw new ToolError('更换场景或成员图片请使用 image 操作，并保留本机选择的素材以供预览。')
    }
  }
  for (const key of ['cover', 'background'] as const) check(['options', 'appearance', key], before.appearance?.[key], after.appearance?.[key])
  for (const [memberId, profile] of Object.entries(after.members ?? {})) {
    if (profile.imageLibrary?.some(a => !before.members?.[memberId]?.imageLibrary?.some(b => b.id === a.id))) throw new ToolError('请使用场景成员图片工具添加成员素材。')
    for (const key of ['avatar', 'portrait', 'background'] as const) check(['options', 'members', memberId, key], before.members?.[memberId]?.[key], profile[key])
  }
  const added = selected?.[1] === 'imageLibrary' ? imageId : undefined
  if (after.imageLibrary?.some(a => a.id !== added && !before.imageLibrary?.some(b => b.id === a.id))) throw new ToolError('添加场景素材请使用 image 操作。')
  if (selected && (added ? !after.imageLibrary?.some(a => a.id === added) : fieldAt(after, selected.slice(1)) !== imageId)) throw new ToolError('请保留预览中的场景图片。')
}

export function guideSettings(store: ChatStore, registry: ModuleRegistry,
  session: (id: string, memberId?: string) => Session,
  readMemberSettings: (session: Session, field: MemberPath) => unknown,
  save: (c: ChatCommand) => Promise<ChatResult> | ChatResult): SettingsAccess {
  const sceneName = (s: Scene) => s.name || s.memberIds.map(id => s.options?.members?.[id]?.name ?? store.configs.readEntity(id).name).join('、')
  const sceneNames = () => new Map(store.scenes.groups().map(s => [s.id, sceneName(s)]))
  function sessionCatalogue(filter?: SettingsRead['sessionFilter']) {
    const scenes = sceneNames()
    const title = filter?.title?.toLowerCase()
    const recent = filter?.recent || filter?.recentDays
    const since = filter?.recentDays && Date.now() - filter.recentDays * 86_400_000
    let rows = store.sessions()
    if (filter) {
      rows = rows.filter(s => (!filter.entity || (s.kind === 'direct' && s.entityId === filter.entity))
        && (!filter.scene || (s.kind === 'group' && s.sceneId === filter.scene))
        && (!title || s.title.toLowerCase().includes(title))
        && (!recent || (s.lastOpenedAt !== null && (since === undefined || s.lastOpenedAt >= since))))
      if (recent) rows = rows.reverse().sort((a, b) => b.lastOpenedAt! - a.lastOpenedAt!).slice(0, filter.recent)
    }
    return rows.map(s => {
      const ownerName = scenes.get(s.sceneId) ?? store.configs.readEntity(s.entityId).name
      const summary = { id: s.id, name: s.title, kind: s.kind }
      return filter ? { ...summary, ownerId: s.sceneId, ownerName, ...(recent && { lastOpenedAt: new Date(s.lastOpenedAt!).toISOString() }) }
        : { ...summary, hint: ownerName }
    })
  }
  function catalogue(scope: Exclude<SettingsScope,'global'>) {
    if (scope === 'entity') {
      const library = store.library.entries()
      return store.entityCatalog().entities.map(({ id, name }) => ({ id, name, ...(library[id]?.sceneId && { sceneId: library[id].sceneId }) }))
    }
    if (scope === 'preset') return store.configs.presets().presets.map(({ id, name }) => ({ id, name }))
    if (scope === 'scene') return Array.from(sceneNames(), ([id, name]) => ({ id, name }))
    return sessionCatalogue()
  }
  function snapshot(scope: SettingsScope, id: string): { version: number; label: string; fields: Record<string,unknown> } {
    if (scope === 'global') { const global = store.configs.global(); return { version: global.revision, label: '全局设置', fields: without<unknown>(global, ...protectedGlobalFields) } }
    if (scope === 'session') { const s = session(id); return { version: s.version, label: `会话「${s.title}」`, fields: { ...s.settings } } }
    if (scope === 'scene') { const { revision, name, background, memberIds, options } = store.scenes.group(id); return { version: revision, label: `场景「${name || memberIds.map(i => store.configs.readEntity(i).name).join('、')}」`, fields: { name, background, memberIds, options: options ?? {} } } }
    if (scope === 'entity') { const e = store.entity(id); return { version: e.revision, label: `实体「${e.name}」`, fields: { ...without<unknown>({ ...e }, 'revision', 'id'), pinned: store.pinnedEntityIds().includes(id), sceneId: store.library.entries()[id]?.sceneId ?? null } } }
    const preset = store.configs.presets().presets.find(p => p.id === id)
    if (!preset) throw new ToolError('预设不存在。', { code: 'target_not_found' })
    return { version: preset.revision, label: `预设「${preset.name}」`, fields: { name: preset.name, description: preset.description, modules: preset.modules } }
  }
  function prepared(command: ChatCommand, text: string, guard?: () => void) {
    return { text, apply: async () => {
      guard?.()
      const result = await save(command)
      if (result.kind === 'done' && result.entryId) return { entryId: result.entryId }
    } }
  }
  function memberTarget(s: Session, memberScoped: boolean, memberId?: string): string | undefined {
    if (memberId !== undefined && (!memberScoped || !s.scene)) throw new ToolError('这项查询或操作不接受 memberId。单聊和整场设置请省略此字段。')
    if (!memberScoped || !s.scene) return undefined
    if (!memberId) throw new ToolError('请先查询 session / roster，再指定要操作的成员 memberId。')
    if (!s.scene.memberIds.includes(memberId)) throw new ToolError('指定成员不在这段多人会话中，请重新查询成员名单。')
    return memberId
  }
  function actionSession(id: string, memberScoped: boolean, memberId?: string): Session {
    const current = session(id), member = memberTarget(current, memberScoped, memberId)
    return member && member !== current.entityId ? session(id, member) : current
  }
  function sessionDefaults(global: GlobalConfiguration, members: Entity[], options?: SceneOptions) {
    const modelLabel = (id: string) => {
      const model = global.models.find(m => m.id === id)!
      return `${global.connections.find(c => c.id === model.connectionId)?.name} / ${model.name}`
    }
    const order = members.map(({ id, name }, index) => {
      const member = options?.members?.[id]
      return `${index + 1}. ${name}（${id}）${member?.name ? ` → ${member.name}` : ''}${member?.modelProfileId ? ` · 指定模型：${modelLabel(member.modelProfileId)}` : ''}`
    })
    const model = modelLabel(options?.modelProfileId ?? global.defaultModelProfileId)
    return { order, model, check() {
      if (global.revision !== store.configs.global().revision || members.some(e => store.historicalEntity(e.id)?.revision !== e.revision)) {
        throw new ToolError('成员或全局设置已变化，请重新预览。', { code: 'version_conflict' })
      }
    } }
  }
  return {
    createScene({ name, memberIds, background = '', options: initialOptions }) {
      const ids = new Map<string, string>()
      const command = checked({ type: 'scene.create', name, memberIds, background,
        options: resolveSettingValue(initialOptions, ids) })
      const options = command.options ?? {}, global = store.configs.global()
      const catalog = new Map(store.entityCatalog().entities.map(e => [e.id, e]))
      const library = store.library.entries()
      const members = memberIds.map((id, i) => {
        const entity = catalog.get(id)
        if (!entity || library[id]?.sceneId) throw new ToolError(`memberIds.${i}：请从 catalog / entity 中选择可用的通用实体，不能使用其他场景的专属实体。`)
        return entity
      })
      checkSceneImages({}, options)
      validateSceneOptions(registry.forGlobal(global), command, global)
      const defaults = sessionDefaults(global, members, options)
      const lines = ['新建独立场景及首个会话。不会转换已有单聊、复制聊天记录或授予工具权限。']
      if ([...sceneNames().values()].includes(name)) lines.push('已有同名场景。本次将另建一个，不覆盖原场景。')
      lines.push('默认阵容与首个会话的发言顺序：', ...defaults.order)
      lines.push(`首个会话模型：${defaults.model}。发言时会将上下文发送给所选服务，可能产生费用。`,
        `公共背景：\n${background || '（空）'}`)
      if (command.options) lines.push(`初始场景设置：\n${JSON.stringify(options, null, 2)}`)
      const visualTrial = prepareVisualLink(registry, global, environment({ name }), environment(command), lines, options.memberFields ?? [])
      return { text: lines.join('\n'), visualTrial, createdIds: ids.size ? Object.fromEntries(ids) : undefined, apply: async () => {
        defaults.check()
        const result = await save(command)
        if (result.kind !== 'session' || !result.sceneId) throw new ToolError('未收到新场景和会话的 ID，请查询目录核对结果。')
        return { sceneId: result.sceneId, sessionId: result.id }
      } }
    },
    initialSession({ scope, target, initialId, action }) {
      const source = scope === 'session' ? session(target) : undefined
      const ownerId = source ? source.scene?.id ?? source.entityId : target
      const kind = source ? source.scene ? 'scene' : 'entity' : scope
      const owner = snapshot(kind, ownerId)
      const list = store.initial.summaries(ownerId)
      const initial = list.find(item => item.id === initialId)
      if (initialId && !initial) throw new ToolError('找不到这个初始会话，请重新查询所属实体或场景的 initialSessions。')
      const lines = [`${owner.label}（${ownerId}）`]
      if (initial) lines.push(`初始会话「${initial.title}」（${initial.id}），已保存 ${initial.messageCount} 条消息。`)
      let command: ChatCommand
      if (action.kind === 'save' && source) {
        if (list.some(i => i.sourceId === source.id && i.id !== initialId)) throw new ToolError('此会话已有起点，请查 initialSessions，明确要更新的 initialId。')
        lines.push(`将「${source.title}」（${source.id}）${initial ? '保存到上述起点，覆盖原内容' : '转为初始会话'}。名称：${action.title ?? initial?.title ?? source.title}。`,
          `今后导出时会分享当前 ${source.messages.length} 条消息（含已排除的消息）、${source.messages.reduce((n, m) => n + (m.images?.length ?? 0), 0)} 张附图、上下文覆盖和本场配置。请确认不含私人信息。`,
          '不分享后续聊天、运行记录、工作目录和授权。不会向当前模型返回消息正文。')
        command = checked({ type: 'session.initial', sessionId: source.id, version: source.version, title: action.title,
          ...(initial && { replace: { id: initial.id, revision: initial.revision } }) })
      } else if (initial && action.kind !== 'save') {
        const impact = {
          start: '按起点新建独立会话，沿用本机新会话设置，不复制工作目录或工具授权。',
          convert: initial.sourceId ? '移除起点，保留原会话及后续聊天。' : '创建普通会话并移除起点。',
          delete: '删除起点，不删除已有会话。', copy: '复制为新的可分享起点。',
          append: '将以下消息追加到起点，随文件导出。起点脱离原会话独立保存，不改已有聊天。', rename: '只修改起点名称。', move: '调整起点的导出和导入顺序。',
        }
        lines.push(impact[action.kind], JSON.stringify(action, null, 2))
        command = checked({ type: 'initial.manage', ownerId, id: initial.id, revision: initial.revision, action })
      } else throw new ToolError('请核对初始会话操作与目标。')
      return { text: lines.join('\n'), apply: async () => {
        if (snapshot(kind, ownerId).version !== owner.version || source && session(source.id).title !== source.title) throw new ToolError('会话或归属已变化，请重新确认。', { code: 'version_conflict' })
        const result = await save(command)
        return { ...(result.kind === 'session' && { sessionId: result.id }), initialId: result.kind === 'done' ? result.initialId : undefined }
      } }
    },
    createSession({ scope, target, title, memberIds, situation, asInitial }) {
      const scene = scope === 'scene' ? store.scenes.group(target) : undefined
      if (!scene && store.library.entries()[target]?.sceneId) throw new ToolError('场景专属实体不能新建单聊。请在所属场景中另开会话。')
      const command = scene ? checked({ type: 'scene.session', sceneId: target, memberIds, title, situation, asInitial })
        : checked({ type: 'session.create', entityId: target, title, asInitial })
      const members = (scene ? sceneSessionMemberIds(scene, memberIds) : [target]).map(id => store.entity(id))
      const global = store.configs.global(), defaults = sessionDefaults(global, members, scene?.options)
      const lines = [scene ? `已有场景「${sceneName(scene)}」（${target}）` : `已有实体「${members[0].name}」（${target}）`,
        `会话名称：${title ?? '使用默认名称'}`]
      if (scene) {
        lines.push(`本场发言顺序${memberIds ? '' : '（默认阵容）'}：`, ...defaults.order, `本场情况：\n${situation || '（空）'}`,
          '不修改场景默认阵容或公共背景。')
      }
      if (asInitial) lines.push('同时保存为初始会话。开场消息和会话配置将随实体或场景导出，后续聊天不自动分享。')
      const persona = global.personas.find(p => p.id === global.defaultUserPersonaId)
      lines.push(`会话模型：${defaults.model}。用户人设：${persona?.name ?? '无'}。`,
        '工作目录为空。不复制已有会话的消息、上下文覆盖或授权。')
      return { text: lines.join('\n'), apply: async () => {
        if (scene ? store.scenes.groups().find(s => s.id === target)?.revision !== scene.revision : store.library.entries()[target]?.sceneId) {
          throw new ToolError('场景或实体归属已变化，请重新预览。', { code: 'version_conflict' })
        }
        defaults.check()
        const result = await save(command)
        if (result.kind !== 'session') throw new ToolError('未收到新会话的 ID，请查询目录核对结果。')
        return { sessionId: result.id, ...(result.initialId && { initialId: result.initialId }) }
      } }
    },
    readMember({ scope, mode, target, path: [first], memberId }) {
      const memberScoped = scope === 'session' && mode !== 'schema' && isMemberPath(first)
      if (memberScoped) {
        const member = memberTarget(session(target!), true, memberId)
        return member ? session(target!).scene?.names[member] ?? store.entity(member).name : undefined
      }
      if (memberId) throw new ToolError('只有多人会话的 context、tools 和 toolGroups 查询接受 memberId。')
    },
    targets(scope, query) {
      if (scope === 'global') return []
      const rows = catalogue(scope), found = rows.find(row => row.id === query)
      return (found ? [found] : rows.filter(row => row.name === query)).map(row => ({ id: row.id, label: `${scopeNames[scope]}：${row.name}`, hint: 'hint' in row ? String(row.hint) : undefined }))
    },
    async read({ scope, target, path, mode, memberId, sessionFilter }) {
      const [first, ...rest] = path
      let root: unknown
      if (scope === 'catalog') {
        if (sessionFilter) return sessionCatalogue(sessionFilter)
        const kinds = ['entity', 'session', 'scene', 'preset', 'modules'] as const
        if (!first) return kinds
        const kind = kinds.find(k => k === first)
        if (!kind) throw new ToolError(`没有名为「${first}」的配置目录。path 的第一项应为 ${kinds.join('、')} 之一。`)
        if (mode === 'list' && kind === 'entity' && rest.length === 0) return catalogue('entity').map((item, index) => ({ index, ...item }))
        if (mode === 'list' && kind === 'session' && rest.length === 0) return sessionCatalogue().map(({ id, name, kind }, index) => ({ index, id, name, kind }))
        root = fieldAt(kind === 'modules' ? registry.list() : catalogue(kind), rest)
      } else if (scope === 'session' && first === 'actions') {
        if (!rest.length) return sessionSettingActions
        const action = sessionSettingActions.find(a => a === rest[0]); if (!action) throw new ToolError(`没有名为「${rest[0]}」的会话设置操作。用 mode: "schema"、path: ["actions"] 可列出操作名。`)
        if (rest.length !== 1) throw new ToolError(`要查看「${action}」的参数，请用 mode: "schema"、path: ${JSON.stringify(['actions', action])}。`)
        return schemaOf(z.strictObject(without(commandShape(action), 'type', 'sessionId', 'version', 'memberId')))
      } else if ((scope === 'entity' || scope === 'scene') && first === 'initialSessions') {
        if (mode === 'schema') return { description: '用 list 查询初始会话 ID、名称、消息条数和来源会话 ID。用 manage_initial_session 管理。' }
        if (rest.length || mode !== 'list') throw new ToolError('初始会话只支持 path:["initialSessions"]、mode:"list"，不读取聊天正文。')
        return store.initial.summaries(target!).map(({ id, title, messageCount, sourceId }) => ({ id, title, messageCount, sourceId }))
      } else if (scope === 'scene' && first === 'visualLink') {
        if (mode === 'schema') return schemaOf(visualDesignShape)
        const scene = store.scenes.group(target!)
        root = fieldAt(inspectVisualLink(registry.forGlobal(store.configs.global()), environment(scene), scene.options?.memberFields ?? []), rest)
      } else if (scope === 'entity' && first === 'visualLink') {
        if (mode === 'schema') return schemaOf(visualDesignShape)
        root = fieldAt(inspectVisualLink(registry.forGlobal(store.configs.global()), store.entity(target!)), rest)
      } else if (mode === 'schema') {
        if (!first) return Object.keys(shapes[scope])
        if (!Object.hasOwn(shapes[scope], first)) throw new ToolError(`${scopeNames[scope]}设置没有名为「${first}」的可编辑顶层字段。${fieldLookupHint(first, Object.keys(shapes[scope]))}`)
        if (rest.length) throw new ToolError(`schema 只接受顶层字段。请用 path: ${JSON.stringify([first])} 查看「${first}」及其子字段的结构。`)
        return schemaOf(scope === 'global' && first === 'statusPanels' ? statusPanelLibraryAuthoringSchema : shapes[scope][first])
      } else if (scope === 'global' && first === 'randomSources') {
        const sources = store.configs.global().randomSources
        if (mode === 'list' && !rest.length) {
          const summary = ({ id, name, entries }: RandomSource) => ({ id, name, entryCount: entries.length })
          // 内置源只按 ID 读取，不占用自定义源的可编辑下标。
          return [{ ...summary(builtinRandomSource), builtin: true }, ...(sources ?? []).map((s, index) => ({ ...summary(s), builtin: false, index }))]
        }
        root = rest[0] === builtinRandomSource.id ? fieldAt(builtinRandomSource, rest.slice(1)) : fieldAt(sources, rest)
        if (mode === 'list' && Array.isArray(root)) return { entryCount: root.length }
      } else if (scope === 'session' && (first === 'roster' || isMemberPath(first))) {
        const s = actionSession(target!, first !== 'roster', memberId)
        const memberIds = s.scene?.memberIds ?? [s.entityId]
        root = fieldAt(first === 'roster'
          ? { entityId: s.entityId, memberIds, members: memberIds.map(id => ({ id, name: s.scene?.names[id] ?? store.entity(id).name })), nextSpeakerId: s.scene?.nextSpeakerId, situation: s.scene?.situation }
          : readMemberSettings(s, first), rest)
      } else {
        if (first && !Object.hasOwn(shapes[scope], first)) throw new ToolError(`${scopeNames[scope]}设置没有名为「${first}」的可读顶层字段。${fieldLookupHint(first, Object.keys(shapes[scope]))}`)
        root = fieldAt(snapshot(scope, target ?? '').fields, path)
      }
      if (mode === 'list' && scope === 'session' && first === 'tools' && !rest.length && Array.isArray(root)) return root.map(({ key, name }, index) => ({ index, id: key, key, name }))
      return mode === 'list' ? listing(root) : root === undefined ? { unset: true } : root
    },
    propose({ scope, target = '', edits, replacementModelId }, imageId) {
      const { fields, label, version } = snapshot(scope, target)
      const changed = new Set(edits.map(e => e.path[0]))
      if (replacementModelId && scope !== 'global') throw new ToolError('只有全局模型变更可以指定替代模型。')
      const libraryImage = edits.find(e => e.op === 'image' && e.path.at(-1) === 'imageLibrary' && (scope === 'entity' || scope === 'scene'))
      const operations = edits.map(e => e === libraryImage ? { op: 'append' as const, path: e.path, value: { id: imageId, name: e.value, uses: ['visual'] } } : e)
      for (const { path, op } of operations) {
        if (scope === 'global' && path[0] === 'randomSources' && path[1] === builtinRandomSource.id) throw new ToolError(`内置随机源「${builtinRandomSource.name}」只读，请用 append 新建自定义源。`)
        if (scope === 'scene' && path[0] === 'options') {
          if (path.length === 1 && op === 'remove') throw new ToolError('请明确指定要移除的场景设置。')
          if (path[1] === 'appearance' && path.length > 2 && op !== 'remove' && record(fields.options)) fields.options.appearance ??= { avatar: null, cover: null }
        }
        if (path[0] === 'appearance' && path.length > 1 && !fields.appearance && op !== 'remove') fields.appearance = scope === 'entity' ? { avatar: null, cover: null } : { background: null }
        if (op === 'remove' && path.length === 1 && (path[0] === 'appearance' || scope === 'entity' && ['imageLibrary','replyDisplayMode','pinned'].includes(path[0]))) throw new ToolError('请设置明确的空素材列表、默认展示、取消置顶，或单独清空外观中的图片字段。')
      }
      const { next, lines, ids } = patchSettings(fields, operations, Object.keys(shapes[scope]), imageId)
      if (scope === 'entity' && libraryImage && (!Array.isArray(next.imageLibrary) || !next.imageLibrary.some(item => record(item) && item.id === imageId))) throw new ToolError('请保留预览中的实体素材。')
      if ((scope === 'global' || scope === 'entity') && changed.has('appearance')) {
        const before = record(fields.appearance) ? fields.appearance : {}, after = record(next.appearance) ? next.appearance : {}
        if (scope === 'entity' && (after.cover ?? null) !== (before.cover ?? null)) throw new ToolError('旧版封面不在外观设置中，请保留原值。')
        for (const key of ['avatar', 'background', 'portrait']) {
          const selected = edits.some(e => e.op === 'image' && e.path[1] === key)
          if (selected ? after[key] !== imageId : after[key] != null && after[key] !== before[key]) throw new ToolError('更换图片请使用 image 操作，并保留本机选择的素材以供预览。')
        }
      }
      let command: ChatCommand
      let visualTrial: VisualTrialData | undefined
      let trialRevision: number | undefined
      if (scope === 'global') {
        const previous = store.configs.global()
        const c = checked({ type: 'global.save', config: { ...next, revision: version, schemaVersion: 1, autoApproveAllTools: previous.autoApproveAllTools } })
        if (changed.has('statusPanels')) validateStatusPanelDesigns(previous.statusPanels ?? [], c.config.statusPanels ?? [])
        const existing = new Set(previous.connections.map(c => c.id))
        const generated = new Set(ids.values())
        if (c.config.connections.some(c => !existing.has(c.id) && !generated.has(c.id))) throw new ToolError('新连接必须用 $new:别名 生成新 ID，不能接管既有凭据。')
        const { remaining, affected } = modelRemovalImpact(c.config.models, store.sessions())
        if (affected.length) {
          replacementModelId = replacementModelId && (ids.get(replacementModelId) ?? replacementModelId)
          if (!replacementModelId || !remaining.has(replacementModelId)) throw new ToolError('有会话正在使用待删除的模型，请指定有效的替代模型配置。')
          c.modelReassignment = { modelProfileId: replacementModelId, sessionIds: affected.map(s => s.id) }
          lines.push(`以下会话将改用模型 ${replacementModelId}：\n${affected.map(s => `${s.title}（${s.id}）`).join('\n')}`)
        } else if (replacementModelId) throw new ToolError('没有需要更换模型的会话。')
        if (['models','connections','defaultModelProfileId','speechService','imagePresets'].some(k => changed.has(k))) lines.push('模型、服务或代理设置会改变后续请求的目的地、发送的数据或费用。请核对连接、模型与地址。')
        if (changed.has('webProxyUrl')) lines.push('此修改影响所有实体后续运行中的网页搜索和读取。请核对代理地址。')
        if (changed.has('randomSources')) lines.push('随机源按名称供所有实体共用。改名或删除后，请检查仍引用原名的模板。')
        if (edits.some(({ path }) => path.length === 5 && path[0] === 'statusPanels' && path[2] === 'styles' && ['html', 'css'].includes(path[4]))) lines.push('外观修改会影响使用这款样式的所有面板。')
        command = c
      } else if (scope === 'entity') {
        const { pinned, sceneId, ...entity } = next
        if (changed.has('sceneId')) {
          if (edits.length !== 1 || edits[0].op !== 'set' || edits[0].path.length !== 1) throw new ToolError('归属请单独用 set 修改 sceneId。指定场景 ID 转为专属，设为 null 转为通用。')
          const previousSceneId = entitySceneId.parse(fields.sceneId)
          const parsed = entitySceneId.safeParse(sceneId)
          if (!parsed.success) throw new ToolError('请填写 catalog / scene 中的场景 ID，或用 null 转为通用实体。')
          if (parsed.data === previousSceneId) throw new ToolError('实体已是指定归属，无需修改。')
          const names = sceneNames()
          const from = previousSceneId ? `「${names.get(previousSceneId)}」专属` : '通用实体'
          if (parsed.data) {
            const { scene, issue } = store.exclusiveTarget([target], parsed.data)
            if (!scene) throw new ToolError(issue)
            command = { type: 'entity.organize', ids: [target], action: { kind: 'makeExclusive', previousSceneId, sceneId: scene.id, revision: scene.revision } }
            lines.push(`${from} → 「${names.get(scene.id)}」专属。${scene.memberIds.includes(target) ? '保留名册位置。' : '加入目标场景的默认名册。'}只能在所属场景新建会话。已有会话、配置和记忆保留。${pinned ? '同时取消置顶。' : ''}`)
          } else {
            command = { type: 'entity.organize', ids: [target], action: { kind: 'makeGeneral', sceneId: previousSceneId! } }
            lines.push(`${from} → 通用实体。可新建单聊或加入其他场景。原场景名册和已有会话不变。`)
          }
          return prepared(command, `${label}\n${lines.join('\n')}`, () => {
            if (store.entity(target).revision !== version || store.pinnedEntityIds().includes(target) !== fields.pinned) throw new ToolError('实体或置顶状态已变化，请重新确认。', { code: 'version_conflict' })
          })
        }
        if (changed.has('pinned')) {
          if (changed.size !== 1) throw new ToolError('置顶请单独提出修改。')
          return prepared(checked({ type: 'entity.pin', id: target, pinned }), `${label}\n${lines.join('\n')}`, () => {
            if (store.entity(target).revision !== version || store.pinnedEntityIds().includes(target) !== fields.pinned) throw new ToolError('实体或置顶状态已变化，请重新确认。', { code: 'version_conflict' })
          })
        }
        const c = checked({ type: 'entity.save', id: target, revision: version, ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
        const old = store.entity(target)
        if (changed.has('instances') || changed.has('imageLibrary')) {
          const global = store.configs.global()
          if (changed.has('instances')) registry.forGlobal(global).validate(c.instances)
          visualTrial = prepareVisualLink(registry, global, old, c, lines)
          if (visualTrial) trialRevision = global.revision
        }
        const { removed, affected } = moduleRemovalImpact(old, c.instances, store.sessions())
        if (removed.length) {
          c.confirmedRemovedIds = removed.map(i => i.instanceId)
          c.confirmedSessionIds = affected.map(s => s.id)
          lines.push(`移除模块「${removed.map(i => i.name).join('、')}」会清理关联覆盖、授权及该实例的动态记忆。受影响会话：${affected.map(s => `${s.title}（${s.id}）`).join('、') || '无'}。`)
        }
        if (changed.has('instances')) lines.push('修改实体的默认装配与配置，不授予任何工具执行权限。')
        command = c
      } else if (scope === 'session') {
        if (changed.has('sceneBackgroundId')) {
          if (!session(target).scene) throw new ToolError('单聊请在「会话设置 → 对话显示」中选择背景。')
          if (next.sceneBackgroundId !== imageId) throw new ToolError('更换会话背景请用 image 操作并保留预览中的图片，恢复跟随场景请用 remove。')
          lines.push(imageId ? '只替换这段对话的背景图，优先于场景联动。' : '这段对话的背景图恢复跟随场景。')
        }
        command = checked({ type: 'session.settings', sessionId: target, version, settings: next })
        if (changed.has('workspaceDirectory')) lines.push('工作目录变更会调整文件访问范围，不代表已授权执行。')
        if (changed.has('speech') || changed.has('modelProfileId')) lines.push('后续对话或自动朗读可能将内容发送给所选服务。')
      } else if (scope === 'scene') {
        const c = checked({ type: 'scene.save', id: target, revision: version, ...next })
        const previous = store.scenes.group(target), global = store.configs.global()
        const options = c.options ?? {}
        checkSceneImages(previous.options ?? {}, options, imageId, edits.find(e => e.op === 'image')?.path)
        validateSceneOptions(registry.forGlobal(global), c, global)
        visualTrial = prepareVisualLink(registry, global, environment(previous), environment(c), lines, options.memberFields ?? [])
        const instances = (o?: SceneOptions) => [...o?.instances ?? [], ...Object.values(o?.members ?? {}).flatMap(m => m.instances ?? [])]
        const retained = new Set(instances(options).map(i => i.instanceId))
        const removed = instances(previous.options).filter(i => !retained.has(i.instanceId))
        if (removed.length) lines.push(`移除「${removed.map(i => i.name).join('、')}」会清除对应的动态记忆、状态和授权。`)
        lines.push('默认阵容和默认模型用于新会话。公共背景、成员覆盖与场景模块影响已有会话。成员独立装配替代原装配，不会改写原实体或授予工具权限。')
        for (const [id, member] of Object.entries(options.members ?? {})) {
          if (!member.modelProfileId || member.modelProfileId === previous.options?.members?.[id]?.modelProfileId) continue
          const model = global.models.find(m => m.id === member.modelProfileId)
          if (!model) throw new ToolError('成员引用的模型不存在。')
          lines.push(`「${member.name ?? store.entity(id).name}」发言时将向「${global.connections.find(c => c.id === model.connectionId)?.name}」的「${model.name}」发送上下文，可能产生费用。`)
        }
        trialRevision = global.revision
        command = c
      } else {
        const source = store.configs.presets().presets.find(p => p.id === target)?.importSource
        command = checked({ type: 'preset.save', id: target, revision: version, content: { ...next, ...(source && { importSource: source }) } })
        if (changed.has('modules')) registry.forGlobal(store.configs.global()).validate(instantiatePreset(command.content))
        lines.push('只修改预设，不回写已创建的实体。')
      }
      const owner = scope === 'session' ? session(target).entityId : undefined
      return { visualTrial, createdIds: ids.size ? Object.fromEntries(ids) : undefined, ...prepared(command, `${label} · 修订 ${version}\n\n${lines.join('\n\n')}`, () => {
        if (trialRevision !== undefined && store.configs.global().revision !== trialRevision) throw new ToolError('全局模型或字段配置可能已变化，请重新预览。', { code: 'version_conflict' })
        if (snapshot(scope, target).version !== version || (owner && session(target).entityId !== owner)) throw new ToolError('目标配置已更新，请按当前设置重新预览。', { code: 'version_conflict' })
      }) }
    },
    sessionAction(id, action, input, memberId) {
      const memberScoped = !action.startsWith('session.')
      const s = actionSession(id, memberScoped, memberId), fields = resolveSettingValue(input)
      if (!sessionSettingActions.includes(action) || !record(fields) || ['type','version','sessionId','memberId'].some(k => Object.hasOwn(fields,k))) throw new ToolError('请选择会话设置操作，只提供该操作的业务字段。')
      const command = checked({ ...fields, type: action, sessionId: id, ...(memberId && { memberId }), ...(action === 'session.rename' ? {} : { version: s.version }) })
      const entity = sceneMember(store.entity(s.entityId), s.scene?.options), globalVersion = store.configs.global().revision
      const entry = typeof fields.entryId === 'string' ? s.context.entries.find(e => e.id === fields.entryId) : undefined
      const previous = action === 'session.members' || action === 'session.speaker' ? `当前成员：${(s.scene?.memberIds ?? [s.entityId]).map(i => s.scene?.names[i] ?? store.configs.readEntity(i).name).join('、')}。`
        : typeof fields.instanceId === 'string' ? `模块：${[...s.scene?.options?.instances ?? [], ...entity.instances].find(i => i.instanceId === fields.instanceId)?.name ?? fields.instanceId}。`
        : entry && 'name' in entry ? `条目：${entry.name}。` : ''
      const impact = action === 'session.members' ? '调整本场成员可能让新成员看到公共对话，离场成员的授权会撤销。' : action === 'tool.group' ? '改变历史工具材料是否参与后续请求，不改原始记录。' : '此操作不授予工具权限。'
      return prepared(command, `会话「${s.title}」${memberScoped ? ` · 成员「${entity.name}」${memberId ? `（${memberId}）` : ''}` : ''}\n${previous}\n${action}\n${JSON.stringify(fields, null, 2)}\n${impact}`, () => {
        const now = actionSession(id, memberScoped, memberId)
        if (now.version !== s.version || now.title !== s.title || (memberScoped && (now.entityId !== s.entityId || store.entity(entity.id).revision !== entity.revision)) || store.configs.global().revision !== globalVersion) throw new ToolError('会话或设置已变化，请重新确认。', { code: 'version_conflict' })
      })
    },
  }
}
