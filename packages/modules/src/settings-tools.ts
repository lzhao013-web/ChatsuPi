import { z } from 'zod'
import { ToolError, type ToolContribution } from '@chatsupi/core/modules'
import { publicUrl } from './web-tools/http'

const scopes = z.enum(['global', 'entity', 'session', 'scene', 'preset'])
export type SettingsScope = z.infer<typeof scopes>
const path = z.array(z.string().min(1).max(256)).max(32).describe('字段路径。数组成员用其 ID 或从 0 开始的下标。')
const edit = z.strictObject({ path: path.min(1), op: z.enum(['set', 'remove', 'append', 'image']), valueJson: z.string().optional().describe('set 或 append 的 JSON 值。字符串需含 JSON 引号。新 ID 用 "$new:别名"，同一提议内复用。'),
  url: z.string().max(8192).optional().describe('image 操作的图片公开地址。只在没有本轮附图时提供。给出时由应用下载并导入本机。省略时使用本轮附图或请用户选图。') })
export type SettingsEdit = z.infer<typeof edit>
const address = { target: z.string().trim().min(1).max(120).optional().describe('非全局对象优先用用户引用或本任务工具结果中对应类型的 ID。没有 ID 时用准确名称。') }
const memberId = z.uuid().optional().describe('多人会话中要读取或修改配置的成员 ID，先查 session / roster。单聊和整场操作省略。')
const readArgs = z.strictObject({ scope: z.enum([...scopes.options, 'catalog']), ...address, memberId, path, mode: z.enum(['list', 'value', 'schema']) })
const writeArgs = z.strictObject({ scope: scopes, ...address, edits: z.array(edit).min(1), replacementModelId: z.string().min(1).optional().describe('删除会话正在使用的模型时，指定替代模型配置 ID，或本提议中的 $new:别名。') })
export const sessionSettingActions = ['session.rename', 'session.members', 'session.speaker', 'module.include', 'module.state', 'module.select-resources', 'variable.save', 'custom-macros.save', 'entry.save', 'entry.move', 'entry.state', 'entry.reset', 'custom.create', 'custom.save', 'custom.delete', 'memory.read-only', 'tool.state', 'tool.group'] as const
const localPageArgs = z.strictObject({ page: z.enum(['models', 'search-credentials', 'image-presets', 'speech-service', 'local-data']) })
const actionArgs = z.strictObject({ target: address.target.unwrap(), memberId, action: z.enum(sessionSettingActions), fieldsJson: z.string().describe('此设置操作的参数对象，不含 type、sessionId、version 或 memberId。') })
type Action = typeof sessionSettingActions[number]
export type SettingsRead = z.infer<typeof readArgs>
type Proposal = { text: string; apply: () => Promise<void> }
export interface SettingsAccess {
  targets: (scope: SettingsScope, query: string) => { id: string; label: string; hint?: string }[]
  read: (args: SettingsRead) => unknown
  propose: (args: z.infer<typeof writeArgs>, imageId?: string) => Proposal
  readMember: (args: SettingsRead) => string | undefined
  sessionAction: (id: string, action: Action, fields: string, memberId?: string) => Proposal
}
const scopeNames = { global: '全局', entity: '实体', scene: '场景', session: '会话', preset: '预设', catalog: '配置目录' }
function readsStructure({ scope, path: [first], mode }: SettingsRead) {
  // 目录中的资源名称和普通 list 可能包含用户数据，不按 mode 一概放行。
  if (scope === 'catalog') return !first || first === 'modules'
  return mode === 'schema' || (scope === 'session' && first === 'actions')
}
function selectedImage(edits: SettingsEdit[]) {
  const misplacedUrl = edits.findIndex(e => e.op !== 'image' && e.url !== undefined)
  if (misplacedUrl !== -1) throw new ToolError(`edits.${misplacedUrl}.url：图片地址只能用于 image 操作。`)
  const selection = edits.filter(e => e.op === 'image')
  if (!selection.length) return undefined
  if (selection.length > 1) throw new ToolError('一次提议只为一个字段选图。')
  const key = selection[0].path.at(-1), url = selection[0].url
  if (key === 'imageLibrary') return { shape: 'portrait', label: '实体素材', ...(url && { url }) } as const
  if (key !== 'background' && key !== 'portrait' && key !== 'avatar') throw new ToolError('请指定头像、立绘或背景字段。')
  return { shape: key, label: { background: '背景', portrait: '立绘', avatar: '头像' }[key], ...(url && { url }) } as const
}
export function settingsTools(access: SettingsAccess): ToolContribution[] {
  function targets(scope: SettingsScope | 'catalog', args: { target?: string }) {
    if (scope === 'global' || scope === 'catalog') {
      if (args.target) throw new ToolError('全局设置和目录不接受目标名称。')
      return undefined
    }
    if (!args.target) throw new ToolError('请指定要调整的对象。')
    return access.targets(scope, args.target).map(t => ({ ...t, args: { ...args, target: t.id } }))
  }
  function proposal(scope: SettingsScope, id: string | undefined, prepared: Proposal, image?: { id: string; shape: 'portrait' | 'avatar' | 'background'; label: string }) {
    return { preview: { kind: 'configuration' as const, title: `${scopeNames[scope]}设置修改`, text: prepared.text, ...(image && { image }) }, apply: async (signal?: AbortSignal) => {
      signal?.throwIfAborted(); await prepared.apply()
      const details = scope === 'global' ? { globalSettings: true } : { [`${scope}Id`]: id }
      return { content: [{ type: 'text' as const, text: `已保存${scopeNames[scope]}设置。` }], details }
    } }
  }
  return [{ toolId: 'read-settings', scope: async raw => {
    const a = readArgs.parse(raw), member = access.readMember(a)
    return `向当前模型提供${scopeNames[a.scope]}设置${member ? ` · 成员「${member}」（${a.memberId}）` : ''}：${a.mode} ${JSON.stringify(a.path)}`
  }, resolveTargets: raw => {
    const a = readArgs.parse(raw)
    if (readsStructure(a) && a.scope !== 'global' && a.scope !== 'catalog') return undefined
    return targets(a.scope, a)
  }, tool: {
    name: 'inspect_app_settings', label: '查看指定的配置字段', description: '按需查询配置。list 列字段或数组成员 ID，value 仅读取指定路径，schema 列可编辑字段或解释一个顶层字段。固定字段结构和 session / actions 不需要指定具体对象。catalog 下有 entity、session、scene、preset 和 modules（模块定义、默认配置及表单）。session 可查 context、tools、toolGroups、roster 和 actions。以 value 模式查 roster 获取成员名称和 ID。多人会话查询 context、tools 或 toolGroups 必须提供 memberId。tools 返回 tool.state 所需的 key，toolGroups 返回 tool.group 所需的 groupId（结果中的 id）。交互面板的可写结构查 global / statusPanels 的 schema，现有实体的面板和共享样式路径用 inspect_status_panel 读取。catalog / modules 可查 status-panel 的默认配置。先查目录与结构，不猜字段或 ID，不读取消息和凭据。', parameters: z.toJSONSchema(readArgs),
    approvalPolicy: (raw, target) => {
      const a = readArgs.parse(raw)
      if (readsStructure(a)) return 'automatic'
      const group = target ? `${target.label}（${target.id.slice(-8)}）` : a.scope === 'global' && a.path.length ? `全局设置中的「${a.path[0]}」` : undefined
      if (group) return { sessionGrant: {
        scope: a.memberId ? `读取${group}中成员 ${a.memberId} 的配置` : `读取${group}的全部可读配置`, exactLabel: '记住相同查询',
        notice: '读取结果会发送给本会话所选的模型。放行整个范围后，后续查询该范围内的其他字段也无需确认，换模型后仍有效。',
      } }
    },
    execute: async (_call, raw) => {
      const value = await access.read(readArgs.parse(raw))
      return { content: [{ type: 'text', text: JSON.stringify(value) ?? 'null' }], details: undefined }
    },
  } }, { toolId: 'edit-settings', scope: async raw => { const a = writeArgs.parse(raw), url = a.edits.find(e => e.op === 'image')?.url; return `${scopeNames[a.scope]}设置，仅应用预览中的修改${url ? `；从 ${publicUrl(url).origin} 下载图片到本机` : ''}` },
    resolveTargets: raw => { const a = writeArgs.parse(raw); return targets(a.scope, a) }, tool: {
      name: 'update_app_settings', label: '修改应用设置', description: '修改指定对象的配置字段：全局应用及模块设置、实体和预设的模块装配与配置、会话设置、场景成员与背景。先用 inspect_app_settings 查 schema 和相关字段。要创建或调整实体的面板装配，用 assemble_status_panel。仅改现有面板外观时，用 inspect_status_panel 返回的 htmlPath 或 cssPath，只 set 这款样式的 html 或 css。一次提议可原子修改多个字段，append 添加成员，remove 删除或恢复缺省，image 可使用本轮附图、本机选图，或通过该编辑项的 url 下载公开图片。有附图时不要传 url。加入实体 imageLibrary 时 valueJson 填素材名称。不要提供密钥或执行命令。', parameters: z.toJSONSchema(writeArgs),
      imageInput: raw => selectedImage(writeArgs.parse(raw).edits),
      prepareChange: async (raw, _signal, imageId) => { const a = writeArgs.parse(raw), image = selectedImage(a.edits); return proposal(a.scope, a.target, access.propose(a, imageId), image && imageId ? { ...image, id: imageId } : undefined) },
    } }, { toolId: 'session-option', scope: async raw => `会话设置：${actionArgs.parse(raw).action}`,
    resolveTargets: raw => targets('session', actionArgs.parse(raw)), tool: {
      name: 'adjust_session_option', label: '调整会话与上下文', description: '调整本场成员、会话名、下一位发言者、上下文条目、模块纳入、工具开关或历史工具组。多人会话除 session.* 操作外必须提供 memberId，先查 session / roster。单聊和 session.* 操作省略 memberId。查 session / actions / 操作名获取 fieldsJson 格式。启用工具不授予执行权限。', parameters: z.toJSONSchema(actionArgs),
      prepareChange: async raw => { const a = actionArgs.parse(raw); return proposal('session', a.target, access.sessionAction(a.target, a.action, a.fieldsJson, a.memberId)) },
    } }, { toolId: 'local-settings-page', scope: async raw => `提供本机设置入口：${localPageArgs.parse(raw).page}`, tool: {
      name: 'show_local_settings', label: '提供本机设置入口', description: '用户需要填写 API Key、登录账号、导入参考录音或清理缓存时提供本机设置入口。不要让用户把密钥贴进聊天；此工具不读取或修改凭据，不执行清理。', parameters: z.toJSONSchema(localPageArgs),
      approvalPolicy: () => 'automatic',
      execute: async (_call, raw) => ({ content: [{ type: 'text', text: '已提供本机设置入口。尚未填写凭据、登录或执行操作。' }], details: { localPage: localPageArgs.parse(raw).page } }),
    } }]
}
