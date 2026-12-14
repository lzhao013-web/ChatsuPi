import { z } from 'zod'
import { ToolError, type PreparedToolChange, type ToolContribution, type ToolRule } from '@chatsupi/core/modules'
import { sessionTitleSchema } from '@chatsupi/core/chat-contracts'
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
  op: z.enum(['set', 'remove', 'append', 'image']).default('set').describe('默认 set 设置值。append 追加一个数组成员。remove 不接受 appearance 顶层，也不接受实体的 imageLibrary、replyDisplayMode 或 pinned 顶层。image 每份提议最多一次，仅支持全局 appearance.background、实体 appearance.avatar/portrait/background 和实体 imageLibrary，以及场景 options.appearance.cover/background、options.imageLibrary、options.members.成员ID.avatar/portrait。'),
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
const readArgs = z.strictObject({ scope: z.enum([...scopes.options, 'catalog']), target: address.target.describe('global、catalog、固定字段结构和 session / actions 查询省略 target。其他查询优先使用用户引用或工具返回的同类型 ID，没有 ID 时用准确名称。'), memberId, path, mode: z.enum(['list', 'value', 'schema']).describe('list 列出内容下的键或成员，value 仅读指定的非空路径，不读取根对象。schema 列可编辑字段或解释一个顶层字段。') })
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
  memberIds: z.array(z.uuid()).min(1).optional().describe('仅限 scene。按发言顺序列出场景名册内的成员 ID，省略时使用默认阵容。'),
  situation: z.string().optional().describe('仅限 scene。本场情况，不修改场景公共背景。'),
}).refine(a => a.scope === 'scene' || (a.memberIds === undefined && a.situation === undefined), '单聊不接受 memberIds 或 situation。')
export const sessionSettingActions = ['session.rename', 'session.members', 'session.speaker', 'module.include', 'module.state', 'module.select-resources', 'variable.save', 'custom-macros.save', 'entry.save', 'entry.move', 'entry.state', 'entry.reset', 'custom.create', 'custom.save', 'custom.delete', 'memory.read-only', 'tool.state', 'tool.group'] as const
const localPageArgs = z.strictObject({ page: z.enum(['models', 'search-credentials', 'image-presets', 'speech-service', 'random-sources', 'local-data']).describe('models 模型连接、API Key 或登录。search-credentials 网络工具与 Tavily/Exa 凭据。image-presets 绘图预设与绘图服务凭据。speech-service 语音服务、音色和参考录音。random-sources 随机源库。local-data 数据占用与缓存清理。') })
const actionArgs = z.strictObject({ target: address.target.unwrap(), memberId, action: z.enum(sessionSettingActions), fields: settingsObject.describe('直接传操作参数对象，例如 session.rename 用 {"title":"第三章"}。不含 type、sessionId、version 或 memberId。') })
type Action = typeof sessionSettingActions[number]
export type SettingsRead = z.infer<typeof readArgs>
type Proposal<T = void> = { visualTrial?: import('@chatsupi/core/visuals').VisualTrialData; text: string; apply: () => Promise<T> }
export interface SettingsAccess {
  targets: (scope: SettingsScope, query: string) => { id: string; label: string; hint?: string }[]
  read: (args: SettingsRead) => unknown
  propose: (args: z.infer<typeof writeArgs>, imageId?: string) => Proposal
  createScene: (args: z.infer<typeof createSceneArgs>) => Proposal<{ sceneId: string; sessionId: string }>
  createSession: (args: z.infer<typeof createSessionArgs>) => Proposal<{ sessionId: string }>
  readMember: (args: SettingsRead) => string | undefined
  sessionAction: (id: string, action: Action, fields: Record<string, unknown>, memberId?: string) => Proposal
}
const scopeNames = { global: '全局', entity: '实体', scene: '场景', session: '会话', preset: '预设', catalog: '配置目录' }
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
  throw new ToolError(`edits.${edits.indexOf(selection[0])}.path：此设置路径不接受图片。请使用全局背景、实体或场景图片、成员头像或立绘。`)
}
function creation(title: string, prepared: Proposal<{ sessionId: string }>, success: string): PreparedToolChange {
  return { preview: { kind: 'configuration', title, text: prepared.text, visualTrial: prepared.visualTrial }, apply: async signal => {
    signal?.throwIfAborted()
    const details = await prepared.apply()
    return { content: [{ type: 'text', text: `${success}\n${JSON.stringify(details)}` }], details }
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
    if (!matches.length && scope === 'scene') throw new ToolError('没有匹配的场景。请核对 catalog / scene 中的 ID。只有用户明确要求新建场景时，才使用 create_scene。')
    return matches.map(t => ({ ...t, args: { ...args, target: t.id } }))
  }
  function proposal(scope: SettingsScope, id: string | undefined, prepared: Proposal, image?: { id: string; shape: 'portrait' | 'avatar' | 'background'; label: string }) {
    return { preview: { kind: 'configuration' as const, title: `${scopeNames[scope]}设置修改`, text: prepared.text, ...(prepared.visualTrial && { visualTrial: prepared.visualTrial }), ...(image && { image }) }, apply: async (signal?: AbortSignal) => {
      signal?.throwIfAborted(); await prepared.apply()
      const details = scope === 'global' ? { globalSettings: true } : { [`${scope}Id`]: id }
      return { content: [{ type: 'text' as const, text: `已保存${scopeNames[scope]}设置。` }], details }
    } }
  }
  return [{ toolId: 'read-settings', scope: async raw => {
    const a = parseToolArguments(readArgs, raw), member = access.readMember(a)
    return `向当前模型提供${scopeNames[a.scope]}设置${member ? ` · 成员「${member}」（${a.memberId}）` : ''}：${a.mode} ${JSON.stringify(a.path)}`
  }, resolveTargets: raw => {
    const a = parseToolArguments(readArgs, raw)
    if (a.mode === 'value' && !a.path.length) throw new ToolError(a.scope === 'catalog'
      ? 'path：value 需要非空配置路径。要列出配置目录，请用 mode: "list"、path: []。'
      : 'path：value 需要非空配置路径。请先用 mode: "schema"、path: [] 列出顶层字段，再指定要读取的路径。')
    if (readsStructure(a) && a.scope !== 'global' && a.scope !== 'catalog') return undefined
    return targets(a.scope, a)
  }, tool: {
    name: 'inspect_app_settings', label: '查看指定的配置字段', description: [
      '按需查询配置，不读取消息和凭据。先查目录与结构，不猜字段或 ID。list 列字段或数组成员 ID，value 仅读指定路径，schema 列可编辑字段或解释一个顶层字段。固定字段结构和 session / actions 不需要指定具体对象。',
      '目录：catalog 下有 entity、session、scene、preset 和 modules（模块定义、默认配置及表单）。catalog / session 的 kind 区分 direct（单聊）和 group（多人会话）。',
      '实体归属：查 entity / sceneId，null 为通用。catalog / entity 列出 sceneId 的是场景专属实体，不能用于新建场景。',
      '记忆本：config.scope 的 session 和 entity 只决定实体装配或成员独立装配时的记忆归属。装在 scene / options / instances 的公共记忆本实际作用域自动为 scene，同一场景的所有成员和会话共享同一本，模型读写仍需授权。',
      '会话：session 可查 context、tools、toolGroups、roster 和 actions。以 value 模式查 roster 获取成员名称和 ID。多人会话查询 context、tools 或 toolGroups 必须提供 memberId。tools 返回 tool.state 所需的 key，toolGroups 返回 tool.group 所需的 groupId（结果中的 id）。',
      '视觉联动：先查 entity / visualLink 或 scene / visualLink。value 返回可用字段、图片目录、现有设计和可复制的新实例示例，schema 返回设计结构。',
      '状态面板：可写结构查 global / statusPanels 的 schema，默认配置查 catalog / modules 中的 status-panel。现有实体的面板和共享样式路径用 inspect_status_panel 读取。',
      '加权随机：少量选项用 random.weighted，无需建库。查 global / randomSources 的 schema 获取 random.weighted 和 random.from 的语法、权重规则和建库示例。list 只看内置与自定义源目录，需要条目时再按 ID 查 value。',
    ].join('\n'), parameters: z.toJSONSchema(readArgs),
    approvalPolicy: (raw, target) => {
      const a = parseToolArguments(readArgs, raw)
      if (readsStructure(a)) return 'automatic'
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
  } }, { toolId: 'create-session', scope: async raw => parseToolArguments(createSessionArgs, raw).scope === 'entity'
    ? '为已有实体新建单聊，不修改原会话' : '在已有场景新建会话，不修改默认阵容或原会话',
    resolveTargets: raw => { const args = parseToolArguments(createSessionArgs, raw); return targets(args.scope, args) }, tool: {
    name: 'create_session', label: '新建会话', description: '为已有通用实体新建单聊，或在已有场景另开会话。不创建实体或场景，不复制历史。指定场景成员前可查 scene / memberIds。返回新会话的 sessionId，后续配置使用该 ID。', parameters: z.toJSONSchema(createSessionArgs),
    prepareChange: async raw => {
      const args = parseToolArguments(createSessionArgs, raw)
      const kind = args.scope === 'entity' ? '单聊' : '场景会话'
      return creation(`新建${kind}`, access.createSession(args), `已新建${kind}。`)
    },
  } }, { toolId: 'edit-settings', scope: async raw => { const a = parseToolArguments(writeArgs, raw), url = a.edits.find(e => e.op === 'image')?.url; return `${scopeNames[a.scope]}设置，仅应用预览中的修改${url ? `；从 ${publicUrl(url).origin} 下载图片到本机` : ''}` },
    resolveTargets: raw => { const a = parseToolArguments(writeArgs, raw); return targets(a.scope, a) }, tool: {
      name: 'update_app_settings', label: '修改应用设置', description: [
        '只修改已有对象：全局应用及模块设置、实体和预设的模块装配与配置、会话设置、场景设置与成员覆盖。先用 inspect_app_settings 查 schema 和相关字段。不要提供密钥或执行命令。',
        'edits 按顺序修改字段。省略 op 表示 set，例如 {"path":["name"],"value":"青林"}。value 按字段类型直接传入，布尔值 true 与文本 "true" 不同。对象和数组不转成字符串，文本不额外加引号。',
        '兼容字段可一起保存，置顶单独提议。append 添加一个成员。remove 省略 value，删除与设为 null 或空字符串不同。',
        '实体归属：scope=entity，单独 set 路径 ["sceneId"]。填 catalog / scene 中的场景 ID 转为专属并加入默认名册，填 null 转为通用。其他场景的名册有冲突时先询问用户，不擅自移除。',
        '场景：新建用 create_scene。公共模块追加到 scene / options / instances，仅用 catalog / modules 中声明 scenePolicy 的模块。成员覆盖用 options / members / 实体ID，instances 替代整套实体装配，不要直接复用实例编号。',
        '添加场景公共记忆本时，用 catalog / modules / memory 的 sceneDefaultConfig 作为实例的 config。保留 config.scope 原值，不要填 scene。共享范围由装配位置决定。',
        '视觉联动：按 entity / visualLink 返回的 path 修改 instances，可在同一提议用 $new:别名 引用新处理器。预览可试演。',
        '随机源库：global / randomSources 只改自定义源，按 ID 编辑，选项包含 text 和 weight，宏按名称引用。实体的上下文文本（context-text）在同一提议中设置 config.text 和 config.template=true。',
        '状态面板：创建或调整装配用 assemble_status_panel。仅改现有面板外观时，用 inspect_status_panel 返回的 htmlPath 或 cssPath，只 set 这款样式的 html 或 css。',
        '图片：将本会话工具结果的图片资源 ID 或消息附图标注的 resourceId 填入编辑项的 resourceId，直接请求预览，不让用户重新选图。也可用 url 请求下载公开图片。没有明确来源时省略两者让用户选图。加入素材库时 value 填素材名称，其他选图操作省略 value。',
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
      execute: async (_call, raw) => ({ content: [{ type: 'text', text: '已提供本机设置入口，尚未执行操作。' }], details: { localPage: parseToolArguments(localPageArgs, raw).page } }),
    } }]
}
