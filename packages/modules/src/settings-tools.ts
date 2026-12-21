import { z } from 'zod'
import { ToolError, type PreparedToolChange, type ToolContribution, type ToolRule } from '@chatsupi/core/modules'
import { initialActionSchema, sessionTitleSchema } from '@chatsupi/core/chat-contracts'
import { output } from './configuration-changes'
import { publicUrl } from './web-tools/http'
import { parseToolArguments } from './tool-arguments'

const scopes = z.enum(['global', 'entity', 'session', 'scene', 'preset'])
export type SettingsScope = z.infer<typeof scopes>
const path = z.array(z.string().min(1).max(256)).max(32).describe('字段路径。数组成员用其 ID 或从 0 开始的下标。')
// 保留原始对象中的所有键，避免在主进程检查保留字段前被 z.record 丢弃。嵌套结构由目标配置校验。
const settingsObject = z.unknown().refine((v): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v),
  '请直接传入对象，不要转成字符串。').meta({ type: 'object', additionalProperties: true })
const settingValue = z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.unknown()), settingsObject])
const edit = z.strictObject({
  path: path.min(1),
  op: z.enum(['set', 'remove', 'append', 'image']).default('set').describe('默认 set 设置值。append 追加一个数组成员。remove 不接受 appearance 顶层，也不接受实体的 imageLibrary、replyDisplayMode 或 pinned 顶层。image 每份提议最多一次，仅支持全局 appearance.background、实体 appearance.avatar/portrait/background 和实体 imageLibrary，场景 options.appearance.cover/background、options.imageLibrary、options.members.成员ID.avatar/portrait，以及场景内单段会话的 session / sceneBackgroundId。'),
  value: settingValue.optional().describe('set 或 append 必填，直接传字段值或单个数组成员，保留原类型。新增全局连接的 id 用 "$new:别名"，同一提议内可复用。remove 不传。image 仅在加入素材库时填素材名称。'),
  resourceId: z.uuid().optional().describe('image 操作使用的图片资源 ID。填写消息附图标注的 resourceId 或本会话工具结果中的图片资源 ID，不填本机素材 ID。指定时省略 url。'),
  url: z.string().min(1).max(8192).optional().describe('image 操作的图片公开地址。没有适用的图片资源或本轮附图时才提供。经确认后由应用下载。'),
}).superRefine(({ op, path, value }, ctx) => {
  const invalid = (message: string) => ctx.addIssue({ code: 'custom', path: ['value'], message: `${JSON.stringify(path)}：${message}` })
  if (op === 'set' || op === 'append') {
    if (value === undefined) invalid(`${op} 需要 value，请直接传入要写入的值。`)
  } else if (op === 'image' && path.at(-1) === 'imageLibrary') {
    if (typeof value !== 'string' || !value.trim()) invalid('加入素材库时，请用 value 填写素材名称。')
  } else if (value !== undefined) invalid(`${op} 操作请省略 value。`)
})
export type SettingsEdit = z.infer<typeof edit>
const address = { target: z.string().trim().min(1).max(120).optional().describe('非全局对象优先用用户引用或本任务工具结果中对应类型的 ID。没有 ID 时用准确名称。') }
const memberId = z.uuid().optional().describe('多人会话中要读取或修改配置的成员 ID，先查 session / roster。单聊和整场操作省略。')
const sessionFilter = z.strictObject({
  entity: address.target.unwrap().optional(), scene: address.target.unwrap().optional(),
  title: z.string().trim().min(1).max(120).optional(),
  recent: z.int().positive().optional(), recentDays: z.int().positive().optional(),
}).refine(filter => Object.keys(filter).length > 0, '至少指定一个筛选条件。')
  .refine(filter => !filter.entity || !filter.scene, 'entity 和 scene 只能选一种归属。')
const readArgs = z.strictObject({
  scope: z.enum([...scopes.options, 'catalog']), target: address.target.describe('global、catalog、固定字段结构和 session / actions 查询省略 target。其他查询优先使用用户引用或工具返回的同类型 ID，没有 ID 时用准确名称。'), memberId, path,
  mode: z.enum(['list', 'value', 'schema']).describe('list 列出内容下的键或成员，value 仅读指定的非空路径，不读取根对象。schema 列可编辑字段或解释一个顶层字段。'),
  sessionFilter: sessionFilter.optional().describe('仅 catalog / session 的 list。entity 查实体的单聊，scene 查场景会话，填 ID 或准确名称。可组合 title 标题关键词、recent 最近打开的条数、recentDays 最近几天。'),
}).refine(a => !a.sessionFilter || (a.scope === 'catalog' && a.mode === 'list' && a.path.length === 1 && a.path[0] === 'session' && !a.target && !a.memberId),
  { path: ['sessionFilter'], message: '筛选会话请用 scope:"catalog"、path:["session"]、mode:"list"，省略 target 和 memberId。' })
const writeArgs = z.strictObject({ scope: scopes, ...address, edits: z.array(edit).min(1).describe('兼容的字段可放在同一提议中一起保存。entity.pinned 和 entity.sceneId 各自单独提议，不能与其他字段合并。'), replacementModelId: z.string().min(1).optional().describe('删除会话正在使用的模型时，指定替代模型配置 ID，或本提议中的 $new:别名。') })
const createSceneArgs = z.strictObject({
  name: z.string().trim().min(1).max(120).describe('要新建的场景名称，不是已有对象的 target。'),
  memberIds: z.array(z.uuid()).min(1).describe('按发言顺序填写已有通用实体 ID。用用户引用、创建实体结果或 catalog / entity 查询结果，不猜 ID。'),
  background: z.string().optional().describe('所有成员可见的公共背景文本。'),
  options: settingsObject.optional().describe('初始场景设置，直接传对象，例如 {"history":"present"}。先查 scene / options 的 schema。新实例 ID 用 $new:别名。图片请在创建后另用 image 操作。'),
})
const createSessionArgs = z.strictObject({
  scope: z.enum(['entity', 'scene']).describe('entity 为已有通用实体新建单聊，scene 在已有场景中另开会话。'),
  target: address.target.unwrap().describe('已有实体或场景的 ID 或准确名称，优先使用引用或工具返回的 ID。不填会话 ID。'),
  title: sessionTitleSchema.optional().describe('用户指定的新会话名称。省略时使用默认命名规则。'),
  asInitial: z.literal(true).optional().describe('仅在明确要求新建初始会话时传 true。创建的起点随实体或场景导出，返回 initialId。'),
  memberIds: z.array(z.uuid()).min(1).optional().describe('仅限 scene。按发言顺序列出场景名册内的成员 ID，省略时使用默认阵容。'),
  situation: z.string().optional().describe('仅限 scene。本场情况，不修改场景公共背景。'),
}).refine(a => a.scope === 'scene' || (a.memberIds === undefined && a.situation === undefined), '单聊不接受 memberIds 或 situation。')
const initialArgs = z.strictObject({
  scope: z.enum(['entity', 'scene', 'session']), target: address.target.unwrap(),
  initialId: z.uuid().optional().describe('初始会话 ID，不是普通会话 ID。仅新建起点时省略。'),
  action: z.union([z.strictObject({ kind: z.literal('save'), title: sessionTitleSchema.optional() }), initialActionSchema]),
}).refine(a => a.action.kind === 'save' ? a.scope === 'session' : a.scope !== 'session' && !!a.initialId,
  'save 指定来源 session，其他操作指定归属 entity 或 scene 并填写 initialId。')
export const sessionSettingActions = ['session.rename', 'session.members', 'session.speaker', 'module.include', 'module.state', 'module.select-resources', 'variable.save', 'custom-macros.save', 'entry.save', 'entry.move', 'entry.state', 'entry.reset', 'custom.create', 'custom.save', 'custom.delete', 'memory.read-only', 'tool.state', 'tool.group'] as const
const localPageArgs = z.strictObject({ page: z.enum(['models', 'search-credentials', 'image-presets', 'speech-service', 'random-sources', 'local-data']).describe('models 模型连接、API Key 或登录。search-credentials 网络工具与 Tavily/Exa 凭据。image-presets 绘图预设与绘图服务凭据。speech-service 语音服务、音色和参考录音。random-sources 随机源库。local-data 数据占用与缓存清理。') })
const actionArgs = z.strictObject({ target: address.target.unwrap(), memberId, action: z.enum(sessionSettingActions), fields: settingsObject.describe('直接传操作参数对象，例如 session.rename 用 {"title":"第三章"}。不含 type、sessionId、version 或 memberId。') })
type Action = typeof sessionSettingActions[number]
export type SettingsRead = z.infer<typeof readArgs>
type Proposal<T = { entryId?: string } | void> = { createdIds?: Record<string, string>; visualTrial?: import('@chatsupi/core/visuals').VisualTrialData; text: string; apply: () => Promise<T> }
export interface SettingsAccess {
  targets: (scope: SettingsScope, query: string) => { id: string; label: string; hint?: string }[]
  read: (args: SettingsRead) => unknown
  propose: (args: z.infer<typeof writeArgs>, imageId?: string) => Proposal
  createScene: (args: z.infer<typeof createSceneArgs>) => Proposal<{ sceneId: string; sessionId: string }>
  createSession: (args: z.infer<typeof createSessionArgs>) => Proposal<{ sessionId: string; initialId?: string }>
  initialSession: (args: z.infer<typeof initialArgs>) => Proposal<{ sessionId?: string; initialId?: string }>
  readMember: (args: SettingsRead) => string | undefined
  sessionAction: (id: string, action: Action, fields: Record<string, unknown>, memberId?: string) => Proposal
}
const scopeNames = { global: '全局', entity: '实体', scene: '场景', session: '会话', preset: '预设', catalog: '配置目录' }
function filterLabel({ title, recent, recentDays }: z.infer<typeof sessionFilter>) {
  return ['筛选会话目录', title && `标题含「${title}」`, recentDays && `近 ${recentDays} 天打开过`, recent && `最近打开的 ${recent} 条`].filter(Boolean).join(' · ')
}
function readsStructure({ scope, path: [first], mode }: SettingsRead) {
  // 目录中的资源名称和普通 list 可能包含用户数据，不按 mode 一概放行。
  if (scope === 'catalog') return !first || first === 'modules'
  return mode === 'schema' || (scope === 'session' && first === 'actions')
}
function selectedImage({ scope, edits }: { scope: SettingsScope; edits: SettingsEdit[] }) {
  const misplacedUrl = edits.findIndex(e => e.op !== 'image' && e.url !== undefined)
  if (misplacedUrl !== -1) throw new ToolError(`edits.${misplacedUrl}.url：图片地址只能用于 image 操作。`)
  const misplacedResource = edits.findIndex(e => e.op !== 'image' && e.resourceId !== undefined)
  if (misplacedResource !== -1) throw new ToolError(`edits.${misplacedResource}.resourceId：图片资源只能用于 image 操作。`)
  const selection = edits.filter(e => e.op === 'image')
  if (!selection.length) return undefined
  if (selection.length > 1) throw new ToolError('一次提议只为一个字段选图。')
  const { path, url, resourceId } = selection[0], [first, field] = path
  if (scope === 'session' && first === 'sceneBackgroundId' && path.length === 1) return { shape: 'background', label: '会话背景', url, resourceId } as const
  if (scope === 'scene' && first === 'options') {
    if (field === 'imageLibrary' && path.length === 2) return { shape: 'portrait', label: '场景素材', url, resourceId } as const
    if (field === 'appearance' && path.length === 3 && ['cover', 'background'].includes(path[2])) {
      return { shape: 'background', label: path[2] === 'cover' ? '场景封面' : '场景背景', url, resourceId } as const
    }
    const shape = path[3]
    if (field === 'members' && path.length === 4 && (shape === 'avatar' || shape === 'portrait')) {
      return { shape, label: shape === 'avatar' ? '成员头像' : '成员立绘', url, resourceId } as const
    }
  }
  if (scope === 'entity' && path.length === 1 && first === 'imageLibrary') return { shape: 'portrait', label: '实体素材', url, resourceId } as const
  if (path.length === 2 && first === 'appearance' && (field === 'background' || field === 'portrait' || field === 'avatar') &&
      (scope === 'entity' || (scope === 'global' && field === 'background'))) {
    return { shape: field, label: { background: '背景', portrait: '立绘', avatar: '头像' }[field], url, resourceId } as const
  }
  throw new ToolError(`edits.${edits.indexOf(selection[0])}.path：此设置路径不接受图片。请使用全局背景、实体或场景图片、场景内的会话背景、成员头像或立绘。`)
}
function creation(title: string, prepared: Proposal<{ sessionId: string }>, success: string): PreparedToolChange {
  return { preview: { kind: 'configuration', title, text: prepared.text, visualTrial: prepared.visualTrial }, apply: async signal => {
    signal?.throwIfAborted()
    const details = await prepared.apply()
    return output(success, details, { createdIds: prepared.createdIds })
  } }
}
export function settingsTools(access: SettingsAccess): ToolContribution[] {
  function targets(scope: SettingsScope | 'catalog', args: { target?: string }) {
    if (scope === 'global' || scope === 'catalog') {
      if (args.target) throw new ToolError('全局设置和目录不接受目标名称。')
      return undefined
    }
    if (!args.target) throw new ToolError('请指定要调整的对象。')
    const matches = access.targets(scope, args.target)
    if (!matches.length && scope === 'scene') throw new ToolError('没有匹配的场景。请核对 catalog / scene 中的 ID。只有用户明确要求新建场景时，才使用 create_scene。', { code: 'target_not_found' })
    return matches.map(t => ({ ...t, args: { ...args, target: t.id } }))
  }
  function proposal(scope: SettingsScope, id: string | undefined, prepared: Proposal, image?: { id: string; shape: 'portrait' | 'avatar' | 'background'; label: string }) {
    return { preview: { kind: 'configuration' as const, title: `${scopeNames[scope]}设置修改`, text: prepared.text, ...(prepared.visualTrial && { visualTrial: prepared.visualTrial }), ...(image && { image }) }, apply: async (signal?: AbortSignal) => {
      signal?.throwIfAborted()
      const result = await prepared.apply()
      const details = scope === 'global' ? { globalSettings: true } : { [`${scope}Id`]: id }
      return output(`已保存${scopeNames[scope]}设置。`, details, { scope, createdIds: prepared.createdIds, entryId: result?.entryId })
    } }
  }
  return [{ toolId: 'read-settings', scope: async raw => {
    const a = parseToolArguments(readArgs, raw)
    if (a.sessionFilter) return filterLabel(a.sessionFilter)
    const member = access.readMember(a)
    return `向当前模型提供${scopeNames[a.scope]}设置${member ? ` · 成员「${member}」（${a.memberId}）` : ''}：${a.mode} ${JSON.stringify(a.path)}`
  }, resolveTargets: raw => {
    const a = parseToolArguments(readArgs, raw)
    const filter = a.sessionFilter
    if (filter && (filter.entity || filter.scene)) {
      const key = filter.entity ? 'entity' : 'scene'
      return access.targets(key, filter[key]!).map(t => ({ ...t, args: { ...a, sessionFilter: { ...filter, [key]: t.id } } }))
    }
    if (a.mode === 'value' && !a.path.length) throw new ToolError(a.scope === 'catalog'
      ? 'path：value 需要非空配置路径。要列出配置目录，请用 mode: "list"、path: []。'
      : 'path：value 需要非空配置路径。请先用 mode: "schema"、path: [] 列出顶层字段，再指定要读取的路径。')
    if (readsStructure(a) && a.scope !== 'global' && a.scope !== 'catalog') return undefined
    return targets(a.scope, a)
  }, tool: {
    name: 'inspect_app_settings', label: '查看指定的配置字段', description: [
      '查目录、结构或指定值，不读消息和凭据。catalog 下有 entity、session（kind: direct/group）、scene、preset、modules（模块定义及默认配置）。字段不明先查 schema；操作示例见 lookup_guide。',
      '多人会话先查 session / roster 的 value。查 context、tools、toolGroups 时指定 memberId。tools 返回 key，toolGroups 的 id 即 groupId。',
      '初始会话查 entity 或 scene 的 initialSessions 列表，只返回标题、条数和引用，不读取正文。',
      '视觉联动查 entity 或 scene 的 visualLink。加权抽取和词库宏查 global / randomSources 的 schema。',
    ].join('\n'), parameters: z.toJSONSchema(readArgs),
    approvalPolicy: (raw, target) => {
      const a = parseToolArguments(readArgs, raw)
      if (readsStructure(a)) return 'automatic'
      if (a.sessionFilter) {
        const filter = a.sessionFilter
        return { rules: [{ range: 'resource', durations: ['run', 'session'], identity: ['session-filter', JSON.stringify(filter)],
          scope: `${target ? `${target.label}（${target.id.slice(-8)}） · ` : ''}${filterLabel(filter)}`, action: '相同筛选' }],
          notice: `向当前模型提供匹配会话的名称、类型、归属和 ID${filter.recent || filter.recentDays ? '及最后打开时间' : ''}。相同筛选的结果可能随使用变化。` }
      }
      const group = target ? `${target.label}（${target.id.slice(-8)}）` : a.scope === 'global' && a.path.length ? `全局设置中的「${a.path[0]}」` : undefined
      const owner = [a.scope, a.memberId ?? null]
      const rules: ToolRule[] = [{ range: 'resource', durations: ['run', 'session'], identity: [...owner, a.mode, ...a.path],
        scope: `查询${group ?? scopeNames[a.scope]} ${a.mode} ${JSON.stringify(a.path)}${a.memberId ? ` · 成员 ${a.memberId}` : ''}`, action: '相同查询' }]
      if (group) rules.push({ range: 'all', durations: ['run', 'session'], identity: [...owner, a.scope === 'global' ? a.path[0] : null],
        scope: a.memberId ? `读取${group}中成员 ${a.memberId} 的配置` : `读取${group}的全部可读配置` })
      return { rules, notice: '读取结果会发送给本会话所选的模型。相同查询按路径匹配，按下标查询时内容可能随排序变化。放行整个范围后，其他可读字段也无需确认。' }
    },
    execute: async (_call, raw) => {
      const value = await access.read(parseToolArguments(readArgs, raw))
      return { content: [{ type: 'text', text: JSON.stringify(value) ?? 'null' }], details: undefined }
    },
  } }, { toolId: 'create-scene', scope: async () => '新建独立场景和首个会话，不修改已有场景或单聊', tool: {
    name: 'create_scene', label: '新建场景与会话', description: '用户明确要求创建新场景时使用，不需要已有场景或 target。至少一位通用实体，顺序决定首个会话的发言顺序。没有实体 ID 时用 inspect_app_settings 查询 catalog / entity，重名时请用户确认。公共背景填 background，模型、成员覆盖与场景模块放入 options 对象。成功返回 sceneId 和 sessionId。继续配置场景用 sceneId，调整首个会话用 sessionId。在已有场景另开会话用 create_session。修改已有场景用 update_app_settings。', parameters: z.toJSONSchema(createSceneArgs),
    prepareChange: async raw => {
      const args = parseToolArguments(createSceneArgs, raw)
      return creation(`新建场景「${args.name}」`, access.createScene(args), `已新建场景「${args.name}」及首个会话。`)
    },
  } }, { toolId: 'create-session', scope: async raw => {
    const args = parseToolArguments(createSessionArgs, raw)
    if (args.asInitial) return '新建初始会话并保存可分享的起点，随实体或场景导出'
    return args.scope === 'entity' ? '为已有实体新建单聊，不修改原会话' : '在已有场景新建会话，不修改默认阵容或原会话'
  },
    resolveTargets: raw => { const args = parseToolArguments(createSessionArgs, raw); return targets(args.scope, args) }, tool: {
    name: 'create_session', label: '新建会话', description: '用户明确要求开聊时，为通用实体新建单聊，或在已有场景另开会话。新实体先完成装配，再用 entityId 新建单聊。不复制历史。指定场景成员前可查 scene / memberIds。返回新会话的 sessionId，后续配置使用该 ID。', parameters: z.toJSONSchema(createSessionArgs),
    prepareChange: async raw => {
      const args = parseToolArguments(createSessionArgs, raw)
      const kind = args.asInitial ? '初始会话' : args.scope === 'entity' ? '单聊' : '场景会话'
      return creation(`新建${kind}`, access.createSession(args), `已新建${kind}。`)
    },
  } }, { toolId: 'initial-session', scope: async raw => `初始会话：${parseToolArguments(initialArgs, raw).action.kind}。保存的起点将随实体或场景导出。`,
    resolveTargets: raw => { const a = parseToolArguments(initialArgs, raw); return targets(a.scope, a) }, tool: {
      name: 'manage_initial_session', label: '管理初始会话', description: [
        '仅按明确要求操作。save 用 scope:session、target 为已有会话，保存当前消息、附图和上下文为可分享起点。指定 initialId 覆盖同一归属下的起点。',
        '其他操作用 scope:entity 或 scene、target 为归属 ID，initialId 从 inspect_app_settings 的 initialSessions 列表取得。start 新开，convert 转回普通会话，append 只给起点追加开场消息，rename 改名，move 排序，copy 复制，delete 移除起点。不会写出文件。',
      ].join('\n'), parameters: z.toJSONSchema(initialArgs),
      prepareChange: async raw => {
        const a = parseToolArguments(initialArgs, raw), plan = access.initialSession(a)
        return { preview: { kind: 'configuration', title: '管理初始会话', text: plan.text }, apply: async signal => {
          signal?.throwIfAborted()
          const { sessionId, initialId } = await plan.apply()
          return output('已完成初始会话操作。', sessionId ? { sessionId } : { [`${a.scope}Id`]: a.target }, { initialId })
        } }
      },
    } }, { toolId: 'edit-settings', scope: async raw => { const a = parseToolArguments(writeArgs, raw), url = a.edits.find(e => e.op === 'image')?.url; return `${scopeNames[a.scope]}设置，仅应用预览中的修改${url ? `；从 ${publicUrl(url).origin} 下载图片到本机` : ''}` },
    resolveTargets: raw => { const a = parseToolArguments(writeArgs, raw); return targets(a.scope, a) }, tool: {
      name: 'update_app_settings', label: '修改应用设置', description: [
        '修改全局设置或已有对象的字段、模块和成员覆盖。只改必要路径。字段不明先查 inspect_app_settings，不传密钥。用法见 lookup_guide 的 settings-tools。',
        '按顺序编辑，如 {"path":["name"],"value":"青林"}。对象和数组直接传值。删除不同于 null 或空串。用 $new:别名 生成新 ID，提交后用 createdIds 中的实际 ID。',
        '场景成员的 instances 替代整套个人装配。添加公共模块先查 scene-settings。只改面板外观时按 inspect_status_panel 返回的共享样式路径修改。',
      ].join('\n'), parameters: z.toJSONSchema(writeArgs, { io: 'input' }),
      imageInput: raw => selectedImage(parseToolArguments(writeArgs, raw)),
      prepareChange: async (raw, _signal, imageId) => { const a = parseToolArguments(writeArgs, raw), image = selectedImage(a); return proposal(a.scope, a.target, access.propose(a, imageId), image && imageId ? { id: imageId, shape: image.shape, label: image.label, ...(image.url && { url: image.url }) } : undefined) },
    } }, { toolId: 'session-option', scope: async raw => `会话设置：${parseToolArguments(actionArgs, raw).action}`,
    resolveTargets: raw => targets('session', parseToolArguments(actionArgs, raw)), tool: {
      name: 'adjust_session_option', label: '调整会话与上下文', description: '调整本场成员、会话名、下一位发言者、上下文条目、模块纳入、工具开关或历史工具组。多人会话除 session.* 操作外必须提供 memberId，先查 session / roster。单聊和 session.* 操作省略 memberId。查 session / actions / 操作名的 schema，按返回的结构填写 fields 对象。启用工具不授予执行权限。', parameters: z.toJSONSchema(actionArgs),
      prepareChange: async raw => { const a = parseToolArguments(actionArgs, raw); return proposal('session', a.target, access.sessionAction(a.target, a.action, a.fields, a.memberId)) },
    } }, { toolId: 'local-settings-page', scope: async raw => `提供本机设置入口：${parseToolArguments(localPageArgs, raw).page}`, tool: {
      name: 'show_local_settings', label: '提供本机设置入口', description: '用户需要填写 API Key、登录账号、导入参考录音、管理随机源库或清理缓存时提供本机设置入口。不要让用户把密钥贴进聊天；此工具不读取或修改设置，不执行清理。', parameters: z.toJSONSchema(localPageArgs),
      approvalPolicy: () => 'automatic',
      execute: async (_call, raw) => ({ content: [{ type: 'text', text: JSON.stringify({ status: 'provided', message: '已提供本机设置入口，尚未执行操作。' }) }], details: { localPage: parseToolArguments(localPageArgs, raw).page } }),
    } }]
}
