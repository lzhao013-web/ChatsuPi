import { z } from 'zod'
import { ToolError, type ModuleDefinition, type PreparedToolChange, type ToolContribution } from '@chatsupi/core/modules'
import { replyDisplayModeSchema } from '@chatsupi/core/configuration'
import type { Entity } from '@chatsupi/core/chat-contracts'
import { instantiatePreset } from '@chatsupi/core/presets'
import type { ModuleTemplate } from '@chatsupi/core/preset-contracts'
import type { ChatService, SceneMemberActions } from '@chatsupi/core/chat'
import { capabilityModule, change, instructionModule, output, prepareEntityCreation } from './configuration-changes'
import { configurationGuide } from './configuration-guide'
import { configurationDiagnostics } from './configuration-diagnostics'
import { configurationHistory } from './configuration-history'
import { configurationPanelTools } from './configuration-panels'
import { entityInstruction } from './configuration-instructions'
import { sessionMemberTool } from './scene-member-tools'
import { publicUrl } from './web-tools/http'
import { parseToolArguments } from './tool-arguments'
import { settingsTools, type SettingsAccess } from './settings-tools'
import type { StatusAssembly, StatusAssemblyTarget, StatusPreviewFeedback, StatusPreviewRequest } from '@chatsupi/core/status-panel'

const kinds = z.enum(['entity', 'session', 'preset']).describe('对象类型。session 仅指单聊。多人会话请用通用设置工具。')
type Kind = z.infer<typeof kinds>
const labels = { entity: '实体', session: '会话', preset: '预设' }
interface Target { id: string; entityId: string; label: string; version: number; revision: number; modules: { name: string; included: boolean; enabled: boolean }[] }
export interface ConfigurationActions {
  settings: SettingsAccess
  members: Pick<SceneMemberActions, 'list' | 'listSessions' | 'prepare' | 'prepareProfile' | 'prepareSession' | 'prepareDelete' | 'inspectMember' | 'memberCatalog' | 'prepareCopy' | 'prepareDeleteMember'>
  isGuideSession: (id: string) => boolean
  readStatusPanel: (args: StatusAssemblyTarget, moduleId: string) => unknown
  previewStatusPanel: (args: StatusPreviewRequest, moduleId: string, images: boolean, signal: AbortSignal) => Promise<StatusPreviewFeedback>
  proposeStatusPanel: (args: StatusAssembly, module: ModuleTemplate) => PreparedToolChange
  resources: (kind: Kind, query: string) => { id: string; label: string; hint?: string }[]
  preset: (id: string) => { id: string; revision: number; name: string; modules: string[]; moduleIds: string[] }
  validateModuleAssembly: (moduleIds: readonly string[]) => void
  entity: (id: string) => Entity
  saveEntity: (entity: Entity, patch: EntityPatch) => Promise<void>
  savePreset: (entity: Entity, name: string) => string
  scene: (id: string) => { sceneId: string; name: string; revision: number }
  create: ChatService['entities']['createConfiguredEntity']
  diagnose: ChatService['query']['diagnose']
  historyReader: ChatService['query']['historyReader']
  panelDraftOwner: (sessionId: string) => string
  target: (id: string) => Target
  addRule: ChatService['addSessionInstruction']
  attach: ChatService['attachSessionModule']
}
const name = z.string().trim().min(1).max(120)
const target = name.describe('优先用用户引用或本任务工具结果中对应类型的 ID。没有 ID 时用用户指明的准确名称，不猜测。')
const capability = z.enum(['read_files', 'session_memory', 'entity_memory'])
const createArgs = z.strictObject({
  name, preset: target.optional(),
  sceneId: z.uuid().nullable().optional().describe('省略或传 null 创建通用实体。创建场景专属实体时填已有场景 ID，使用场景引用、create_scene 的结果或 catalog / scene 的查询结果，不填会话 ID。'),
  instructions: z.string().describe('新增的回答规则，不展开宏。完全沿用预设时可留空。需要宏时，创建后用 update_app_settings 启用上下文文本的 config.template。'),
  capabilities: z.array(capability).describe('无需工具时传空数组。read_files 只装配只读文件工具。'),
})
const inspectArgs = z.strictObject({ kind: kinds, target })
const ruleArgs = z.strictObject({ target: target.describe('目标单聊 ID，身份明确时也可用准确名称。多人会话改用 adjust_session_option 的 custom.create，并指定 memberId。'), name, text: z.string().min(1) })
const attachArgs = z.strictObject({ kind: z.enum(['entity', 'session']).describe('entity 仅修改实体默认装配。session 还会纳入指定的单聊，不接受多人会话。'), target, capability, name })
const saveArgs = z.strictObject({ target, name })
type EntityPatch = Partial<Pick<Entity, 'name' | 'appearance' | 'instances' | 'replyDisplayMode'>>
const imageLabels = { avatar: '头像', portrait: '立绘', background: '氛围背景' }
const displayLabels = { chronological: '按顺序显示', compact: '集中收起' }
const profileArgs = z.strictObject({ target, resourceId: z.uuid().optional().describe('消息附图标注的 resourceId 或本会话工具结果中的图片资源 ID，不填本机素材 ID。必须同时指定 imageField，且不传 imageUrl。'), imageUrl: z.string().max(8192).optional().describe('图片的公开 HTTP(S) 地址。没有适用的图片资源或本轮附图时才提供。经确认后由应用下载。'), name: name.optional().describe('仅在用户要求改名时提供新名称'), replyDisplayMode: replyDisplayModeSchema.optional().describe('默认回复展示：chronological 按顺序显示生成过程，compact 集中收起生成过程。已有会话覆盖不变。'),
  imageField: z.enum(['avatar', 'portrait', 'background']).optional().describe('要更换的图片位置：avatar 头像，portrait 立绘，background 氛围背景。不换图时省略。') })
function parameters(schema: z.ZodObject) { return z.toJSONSchema(schema, { io: 'input' }) }
export const configurationToolDescriptor = { moduleId: 'configuration-tools', configVersion: 1, name: 'ChatsuPi 配置工具', defaultConfig: {} }
export function configurationTools(actions: ConfigurationActions): ModuleDefinition<Record<string, never>> {
  return { ...configurationToolDescriptor, version: '2.1.0', repeatable: false, configSchema: z.strictObject({}),
    editor: { category: 'tools', description: '查阅内置指南，诊断会话配置，经授权读取和搜索聊天、查看生成记录，创建实体、场景和会话，修改应用设置、模块和上下文。', fields: [], variables: [], hints: ['选择对象或图片不会授予执行权限。'] },
    contributeTools: (_config, { modelProfileId, sessionId }) => {
      if (!modelProfileId) return []
      function matches(kind: Kind, query: string) {
        return actions.resources(kind, query).map(r => ({ id: r.id, label: `${labels[kind]}：${r.label}`, hint: r.hint }))
      }
      function targets(kind: Kind, args: { target: string }) { return matches(kind, args.target).map(r => ({ ...r, args: { ...args, target: r.id } })) }
      const tools: ToolContribution[] = [{ toolId: 'create', scope: async raw => parseToolArguments(createArgs, raw).sceneId
        ? '新建场景专属实体并加入场景默认名册' : '新建通用实体，不创建单聊',
        resolveTargets: raw => { const args = parseToolArguments(createArgs, raw); return args.preset ? matches('preset', args.preset).map(r => ({ ...r, args: { ...args, preset: r.id } })) : undefined }, tool: {
          name: 'create_chat_entity', label: '创建实体', description: '只创建实体，不建会话，不授予工具权限。用返回的 entityId 继续装配，不按名称重新查找。默认创建通用实体，仅当用户明确要求开聊时，在装配完成后再用 create_session 新建单聊。指定 sceneId 则创建专属实体并加入场景默认名册，不加入已有会话，另返回 sceneId。', parameters: parameters(createArgs),
          prepareChange: async raw => {
            const { name, instructions, capabilities, preset, sceneId } = parseToolArguments(createArgs, raw)
            const base = preset ? actions.preset(preset) : undefined
            const scene = sceneId ? actions.scene(sceneId) : undefined
            const modules = capabilities.map(capabilityModule)
            if (instructions) modules.unshift(instructionModule(instructions))
            return prepareEntityCreation(actions, sessionId, name, scene, modules, instructions ? `回答规则：\n${instructions}` : '', base)
          },
        } }, { toolId: 'inspect', scope: async () => '只查看模块名称和状态', resolveTargets: raw => { const a = parseToolArguments(inspectArgs, raw); return targets(a.kind, a) }, tool: {
          name: 'inspect_configuration_target', label: '查看模块状态', description: '用户要看模块清单时，列出实体、单聊或预设的模块名称和启停状态，不读正文。排查生效问题只用 diagnose_configuration。修改规则直接用专用工具。', parameters: parameters(inspectArgs),
          approvalPolicy: (raw, target) => {
            const { kind } = parseToolArguments(inspectArgs, raw)
            const guide = sessionId && kind !== 'preset' && actions.isGuideSession(sessionId)
            const scope = '查看所有单聊和实体的模块状态'
            return { rules: [
              { range: 'resource', durations: ['run', 'session'], identity: [kind], scope: `查看${target!.label}（${target!.id.slice(-8)}）的模块状态` },
              ...(guide ? [{ range: 'all' as const, durations: ['entity' as const], identity: ['direct-and-entity'], scope }] : []),
            ], notice: guide ? '跨会话允许后，向导可在使用此连接的任意向导单聊查看现有和新建对象的模块名称及启停状态，并把结果发给当前模型。' : undefined }
          },
          execute: async (_call, raw) => {
            const { kind, target } = parseToolArguments(inspectArgs, raw)
            if (kind === 'session') { const { label, modules } = actions.target(target); return output(JSON.stringify({ id: target, label, modules })) }
            if (kind === 'preset') {
              const { id, revision, name, modules } = actions.preset(target)
              return output(JSON.stringify({ id, revision, name, modules }))
            }
            const e = actions.entity(target); return output(JSON.stringify({ id: e.id, name: e.name, modules: e.instances.map(({ name, enabled }) => ({ name, enabled })) }))
          },
        } }, { toolId: 'rule', scope: async () => '仅修改目标会话的系统区', resolveTargets: raw => targets('session', parseToolArguments(ruleArgs, raw)),
        repeatForTarget: { label: '本轮允许向此会话添加要求', notice: '只允许在本次运行中向同一会话添加指令。切换会话需要重新批准。' }, tool: {
          name: 'add_session_instruction', label: '添加会话指令', description: '只在指定单聊的系统区添加回答要求，不修改实体默认规则，不展开宏。需要宏时改用 adjust_session_option 的 custom.create，设置 fields.template=true。', parameters: parameters(ruleArgs),
          prepareChange: async raw => { const { target, name, text } = parseToolArguments(ruleArgs, raw), t = actions.target(target)
            if (t.id === sessionId) throw new ToolError('不能在生成中修改当前会话。', { code: 'unavailable' })
            return change(`仅调整「${t.label}」`, `${name}\n${text}`, async () => {
              const entryId = await actions.addRule(t.id, t.version, name, text)
              return output(`已在「${t.label}」添加「${name}」。`, { sessionId: t.id }, { entryId })
            }) },
        } }, entityInstruction(actions), { toolId: 'attach', scope: async raw => parseToolArguments(attachArgs, raw).kind === 'session' ? '修改实体默认装配，并纳入指定会话' : '仅修改实体默认装配',
        resolveTargets: raw => { const a = parseToolArguments(attachArgs, raw); return targets(a.kind, a) }, tool: {
          name: 'attach_entity_capability', label: '装配模块', description: '给实体装配只读文件工具或记忆本。kind=entity 不改已有会话。用户明确要求同时纳入某段单聊时用 kind=session。', parameters: parameters(attachArgs),
          prepareChange: async raw => {
            const a = parseToolArguments(attachArgs, raw), start = capabilityModule(a.capability), module = { ...start, name: a.name }
            const impact = `添加「${a.name}」（${start.name}）。新会话默认纳入，不授予工具执行权限。`
            if (a.kind === 'entity') {
              const e = actions.entity(a.target)
              actions.validateModuleAssembly([...e.instances.map(i => i.moduleId), module.moduleId])
              const [instance] = instantiatePreset({ modules: [module] })
              return change(`给实体「${e.name}」装配模块`, `${impact}已有会话不自动纳入。`, async () => {
                await actions.saveEntity(e, { instances: [...e.instances, instance] })
                return output(`已装配「${a.name}」，已有会话不自动纳入。`, { entityId: e.id }, { instanceId: instance.instanceId })
              })
            }
            const t = actions.target(a.target)
            actions.validateModuleAssembly([...actions.entity(t.entityId).instances.map(i => i.moduleId), module.moduleId])
            if (t.id === sessionId) throw new ToolError('不能在生成中修改当前会话。', { code: 'unavailable' })
            return change(`修改实体并纳入「${t.label}」`, `${impact}其他已有会话保持不变。`, () => {
              const instanceId = actions.attach(t.id, t.version, t.revision, module)
              return output(`已装配「${a.name}」并纳入「${t.label}」。`, { sessionId: t.id }, { entityId: t.entityId, instanceId })
            })
          },
        } }, { toolId: 'profile', scope: async raw => { const { imageUrl } = parseToolArguments(profileArgs, raw); return `仅修改目标实体的基本信息，不改变模块或会话覆盖${imageUrl ? `；从 ${publicUrl(imageUrl).origin} 下载图片到本机` : ''}` }, resolveTargets: raw => targets('entity', parseToolArguments(profileArgs, raw)), tool: {
          name: 'update_entity_profile', label: '修改实体基本信息', description: '只改指定的实体名称、默认回复展示或图片。本会话附图或生成图直接用 resourceId，不让用户重选。否则用公开图片地址或省略来源让用户选图。', parameters: parameters(profileArgs),
          imageInput: raw => { const { imageField, imageUrl, resourceId } = parseToolArguments(profileArgs, raw); return imageField && { label: imageLabels[imageField], shape: imageField, ...(imageUrl && { url: imageUrl }), resourceId } },
          prepareChange: async (raw, _signal, imageId) => {
            const { target, name, replyDisplayMode, imageField, imageUrl, resourceId } = parseToolArguments(profileArgs, raw), entity = actions.entity(target)
            if ((imageUrl || resourceId) && !imageField) throw new ToolError('指定图片来源时，请同时指定要更换的头像、立绘或背景。')
            const patch: EntityPatch = {}, summary: string[] = []
            if (name) { patch.name = name; summary.push(`名称：${entity.name} → ${name}`) }
            if (replyDisplayMode) {
              patch.replyDisplayMode = replyDisplayMode
              summary.push(`默认回复展示：${displayLabels[replyDisplayMode]}。已有会话覆盖保持不变。`)
            }
            if (imageField) {
              if (!imageId) throw new ToolError('请先选择或下载图片。')
              patch.appearance = { avatar: null, cover: null, ...entity.appearance, [imageField]: imageId }
              summary.push(`将下图设为${imageLabels[imageField]}，其他外观不变。`)
            }
            if (!summary.length) throw new ToolError('请指定要修改的基本信息。')
            return change(`修改「${entity.name}」的基本信息`, summary.join('\n'), async () => {
              await actions.saveEntity(entity, patch); return output(`已更新「${name ?? entity.name}」的基本信息。`, { entityId: entity.id })
            }, imageField && imageId ? { id: imageId, label: `新${imageLabels[imageField]}`, shape: imageField } : undefined)
          },
        } }, { toolId: 'save-preset', scope: async () => '从实体复制模块到新的全局预设', resolveTargets: raw => targets('entity', parseToolArguments(saveArgs, raw)), tool: {
          name: 'save_entity_as_preset', label: '另存为预设', description: '把指定实体的模块默认配置复制为新的全局预设，不改实体或已有预设。', parameters: parameters(saveArgs),
          prepareChange: async raw => { const a = parseToolArguments(saveArgs, raw), e = actions.entity(a.target)
            return change(`将「${e.name}」另存为预设「${a.name}」`, `复制模块：${e.instances.map(i => i.name).join('、') || '无'}。不复制会话消息、覆盖或授权。`, () => output(`已另存为预设「${a.name}」。`, { presetId: actions.savePreset(e, a.name) })) },
        } }]
      if (sessionId) tools.push(sessionMemberTool(actions.members, { sessionId, inviteScope: 'all' }, 'invite'), ...configurationHistory(actions, sessionId))
      return [...tools, configurationGuide, configurationDiagnostics(actions), ...settingsTools(actions.settings), ...configurationPanelTools(actions, sessionId)]
        .map(item => ({ ...item, failureFormat: 'json' as const }))
    },
  }
}
