import { z } from 'zod'
import { ToolError, type ModuleDefinition, type PreparedToolChange, type ToolImageInput, type ToolContribution } from '@chatsupi/core/modules'
import { replyDisplayModeSchema } from '@chatsupi/core/configuration'
import type { Entity } from '@chatsupi/core/chat-contracts'
import { instantiatePreset } from '@chatsupi/core/presets'
import type { ModuleTemplate } from '@chatsupi/core/preset-contracts'
import { contextText, instructionText } from './context-text'
import { fileTools } from './file-tools'
import { memory } from './memory'
import { publicUrl } from './web-tools/http'
import { parseToolArguments } from './tool-arguments'
import { settingsTools, type SettingsAccess } from './settings-tools'
import { statusAssemblySchema, statusAssemblyTargetSchema, statusPreviewSchema, statusValidationMessage,
  type StatusAssembly, type StatusAssemblyTarget, type StatusPreviewFeedback, type StatusPreviewRequest } from '@chatsupi/core/status-panel'
import { statusPanel } from './status-panel'

const kinds = z.enum(['entity', 'session', 'preset']).describe('对象类型。session 仅指单聊。多人会话请用通用设置工具。')
type Kind = z.infer<typeof kinds>
const labels = { entity: '实体', session: '会话', preset: '预设' }
interface Target { id: string; entityId: string; label: string; version: number; revision: number; modules: { name: string; included: boolean; enabled: boolean }[] }
export interface ConfigurationActions {
  settings: SettingsAccess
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
  create: (name: string, modules: ModuleTemplate[], target: { modelProfileId: string } | { sceneId: string; revision: number }, preset?: { id: string; revision: number }) =>
    { entityId: string; sessionId: string } | { entityId: string; sceneId: string }
  target: (id: string) => Target
  addRule: (id: string, version: number, name: string, text: string) => Promise<void>
  attach: (id: string, version: number, revision: number, module: ModuleTemplate) => void
}
const name = z.string().trim().min(1).max(120)
const target = name.describe('优先用用户引用或本任务工具结果中对应类型的 ID。没有 ID 时用用户指明的准确名称，不猜测。')
const capability = z.enum(['read_files', 'session_memory', 'entity_memory'])
const createArgs = z.strictObject({
  name, preset: target.optional(),
  sceneId: z.uuid().nullable().optional().describe('省略或传 null 创建通用实体。创建场景专属实体时填已有场景 ID，使用场景引用、create_scene 的结果或 catalog / scene 的查询结果，不填会话 ID。'),
  instructions: z.string().describe('新增的回答规则。完全沿用预设时可留空。'),
  capabilities: z.array(capability).describe('无需工具时传空数组。read_files 只装配只读文件工具。'),
})
const inspectArgs = z.strictObject({ kind: kinds, target })
const ruleArgs = z.strictObject({ target: target.describe('目标单聊 ID，身份明确时也可用准确名称。多人会话改用 adjust_session_option 的 custom.create，并指定 memberId。'), name, text: z.string().min(1) })
const defaultArgs = z.strictObject({ target, instruction: name.optional().describe('用户指明的系统文本模块名称或实例 ID。不确定时省略。'), text: z.string().min(1) })
const attachArgs = z.strictObject({ kind: z.enum(['entity', 'session']).describe('entity 仅修改实体默认装配。session 还会纳入指定的单聊，不接受多人会话。'), target, capability, name })
const saveArgs = z.strictObject({ target, name })
type EntityPatch = Partial<Pick<Entity, 'name' | 'appearance' | 'instances' | 'replyDisplayMode'>>
const imageLabels = { avatar: '头像', portrait: '立绘', background: '氛围背景' }
const displayLabels = { chronological: '按顺序显示', compact: '集中收起' }
const profileArgs = z.strictObject({ target, resourceId: z.uuid().optional().describe('消息附图标注的 resourceId 或本会话工具结果中的图片资源 ID，不填本机素材 ID。必须同时指定 imageField，且不传 imageUrl。'), imageUrl: z.string().max(8192).optional().describe('图片的公开 HTTP(S) 地址。没有适用的图片资源或本轮附图时才提供。经确认后由应用下载。'), name: name.optional().describe('仅在用户要求改名时提供新名称'), replyDisplayMode: replyDisplayModeSchema.optional().describe('默认回复展示：chronological 按顺序显示生成过程，compact 集中收起生成过程。已有会话覆盖不变。'),
  imageField: z.enum(['avatar', 'portrait', 'background']).optional().describe('要更换的图片位置：avatar 头像，portrait 立绘，background 氛围背景。不换图时省略。') })
export function moduleTemplate(definition: Pick<ModuleTemplate, 'moduleId' | 'configVersion'>, name: string, config: Record<string, unknown>): ModuleTemplate {
  return { templateId: crypto.randomUUID(), moduleId: definition.moduleId, configVersion: definition.configVersion, name, config, enabled: true }
}
function instructionModule(text: string) { return moduleTemplate(contextText, '回答规则', { ...instructionText, template: false, text }) }
function capabilityModule(kind: z.infer<typeof capability>) {
  if (kind === 'read_files') return moduleTemplate(fileTools, '只读文件工具', { ...fileTools.defaultConfig, create: false, edit: false })
  const start = memory.editor.starts!.find(s => s.config.scope === (kind === 'entity_memory' ? 'entity' : 'session'))!
  return moduleTemplate(memory, start.name, start.config)
}
const output = (text: string, details?: { sessionId: string } | { entityId: string } | { presetId: string }) => ({ content: [{ type: 'text' as const, text: details ? `${text}\n${JSON.stringify(details)}` : text }], details })
function change(title: string, text: string, apply: () => ReturnType<typeof output> | Promise<ReturnType<typeof output>>, image?: ToolImageInput & { id: string }): PreparedToolChange {
  return { preview: { kind: 'configuration', title, text, ...(image && { image }) }, apply: async signal => { signal?.throwIfAborted(); return apply() } }
}
function previewArgs(raw: unknown): StatusPreviewRequest {
  const result = statusPreviewSchema.safeParse(raw)
  if (!result.success) throw new ToolError(statusValidationMessage(result.error))
  return result.data
}
function parameters(schema: z.ZodObject) { return z.toJSONSchema(schema, { io: 'input' }) }
export const configurationToolDescriptor = { moduleId: 'configuration-tools', configVersion: 1, name: 'ChatsuPi 配置工具', defaultConfig: {} }
export function configurationTools(actions: ConfigurationActions): ModuleDefinition<Record<string, never>> {
  return { ...configurationToolDescriptor, version: '2.1.0', repeatable: false, configSchema: z.strictObject({}),
    editor: { category: 'tools', description: '创建实体、场景和会话，修改全局设置、实体与预设的模块配置、场景和会话设置。支持在对话里选图、预览并保存。', fields: [], variables: [], hints: ['选择对象或图片不会授予执行权限。'] },
    contributeTools: (_config, { modelProfileId, sessionId }) => {
      if (!modelProfileId) return []
      function matches(kind: Kind, query: string) {
        return actions.resources(kind, query).map(r => ({ id: r.id, label: `${labels[kind]}：${r.label}`, hint: r.hint }))
      }
      function targets(kind: Kind, args: { target: string }) { return matches(kind, args.target).map(r => ({ ...r, args: { ...args, target: r.id } })) }
      const tools: ToolContribution[] = [{ toolId: 'create', scope: async raw => parseToolArguments(createArgs, raw).sceneId
        ? '新建场景专属实体并加入场景默认名册' : '新建通用实体和首个单聊',
        resolveTargets: raw => { const args = parseToolArguments(createArgs, raw); return args.preset ? matches('preset', args.preset).map(r => ({ ...r, args: { ...args, preset: r.id } })) : undefined }, tool: {
          name: 'create_chat_entity', label: '创建实体', description: '默认创建通用实体和首个单聊，返回 entityId 和 sessionId。指定 sceneId 则直接创建该场景的专属实体，加入默认名册，不创建单聊，不加入已有会话，返回 entityId 和 sceneId。继续配置新实体用返回的 entityId，不按名称重新查找。两种归属均可复制预设并补充规则或能力，不授予工具权限。', parameters: parameters(createArgs),
          prepareChange: async raw => {
            const { name, instructions, capabilities, preset, sceneId } = parseToolArguments(createArgs, raw)
            const base = preset ? actions.preset(preset) : undefined
            const scene = sceneId ? actions.scene(sceneId) : undefined
            const modules = capabilities.map(capabilityModule)
            actions.validateModuleAssembly([...(base?.moduleIds ?? []), ...modules.map(m => m.moduleId)])
            if (instructions) modules.unshift(instructionModule(instructions))
            const summary = [
              scene ? `归属：「${scene.name}」专属（场景 ID：${scene.sceneId}）。加入默认名册，不创建单聊，也不加入已有会话。`
                : '归属：通用实体。创建首个单聊，沿用当前会话的模型配置。工作目录为空，不复制人设或授权。',
              ...(base ? [`从预设「${base.name}」复制：${base.modules.join('、') || '无模块'}`] : []),
              `新增模块：${modules.map(m => m.name).join('、') || '无'}`,
              ...(instructions ? [`\n回答规则：\n${instructions}`] : []),
            ].join('\n')
            return change(`新建「${name}」`, summary, () => {
              const result = actions.create(name, modules, scene ?? { modelProfileId }, base)
              return output(scene ? `已创建场景专属实体「${name}」并加入默认名册。未创建单聊。` : `已创建通用实体「${name}」及首个单聊。`, result)
            })
          },
        } }, { toolId: 'inspect', scope: async () => '只查看模块名称和状态', resolveTargets: raw => { const a = parseToolArguments(inspectArgs, raw); return targets(a.kind, a) }, tool: {
          name: 'inspect_configuration_target', label: '查看模块状态', description: '查看指定实体、单聊或预设的模块名称和启停状态。不读取聊天、规则正文、笔记或凭据。', parameters: parameters(inspectArgs),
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
          name: 'add_session_instruction', label: '添加会话指令', description: '只在指定单聊的系统区添加回答要求，不修改实体默认规则。', parameters: parameters(ruleArgs),
          prepareChange: async raw => { const { target, name, text } = parseToolArguments(ruleArgs, raw), t = actions.target(target)
            if (t.id === sessionId) throw new ToolError('不能在生成中修改当前会话。')
            return change(`仅调整「${t.label}」`, `${name}\n${text}`, async () => { await actions.addRule(t.id, t.version, name, text); return output(`已在「${t.label}」添加「${name}」。`, { sessionId: t.id }) }) },
        } }, { toolId: 'default-rule', scope: async () => '修改实体默认回答规则，不覆盖会话的局部编辑',
        resolveTargets: raw => {
          const a = parseToolArguments(defaultArgs, raw)
          return matches('entity', a.target).flatMap(r => {
            const rules = actions.entity(r.id).instances.filter(i => i.moduleId === contextText.moduleId && i.config.role === 'system')
            if (!rules.length && !a.instruction) return [{ ...r, args: { ...a, target: r.id } }]
            return rules.filter(i => !a.instruction || i.name === a.instruction || i.instanceId === a.instruction).map(i => ({ ...r, id: `${r.id}:${i.instanceId}`, label: `${r.label} / ${i.name}`, args: { ...a, target: r.id, instruction: i.instanceId } }))
          })
        }, tool: {
          name: 'set_entity_instruction', label: '修改实体默认回答规则', description: '替换实体的一个系统文本模块的默认正文，保留原模板模式。未指定 instruction 且没有系统文本模块时，提议新增不展开宏的系统文本「回答规则」。历史区文本或角色设定请按用户指定的来源，用通用设置工具修改。不依赖会话。', parameters: parameters(defaultArgs),
          prepareChange: async raw => {
            const a = parseToolArguments(defaultArgs, raw), e = actions.entity(a.target), prior = a.instruction && e.instances.find(i => i.instanceId === a.instruction)
            if (a.instruction && !prior) throw new ToolError('规则已不存在，请重新提出修改。')
            const instances = prior ? e.instances.map(i => i === prior ? { ...i, config: { ...i.config, text: a.text } } : i) : [...e.instances, ...instantiatePreset({ modules: [instructionModule(a.text)] })]
            return change(`修改「${e.name}」的默认回答规则`, prior ? `替换「${prior.name}」的默认正文。已纳入且跟随默认值的会话使用新正文，已有覆盖保留。\n\n原文：\n${prior.config.text}\n\n新正文：\n${a.text}` : `新增系统文本「回答规则」，不展开宏。新会话默认纳入，已有会话不自动纳入。\n\n${a.text}`, async () => { await actions.saveEntity(e, { instances }); return output(`已修改「${e.name}」的默认回答规则。`, { entityId: e.id }) })
          },
        } }, { toolId: 'attach', scope: async raw => parseToolArguments(attachArgs, raw).kind === 'session' ? '修改实体默认装配，并纳入指定会话' : '仅修改实体默认装配',
        resolveTargets: raw => { const a = parseToolArguments(attachArgs, raw); return targets(a.kind, a) }, tool: {
          name: 'attach_entity_capability', label: '装配模块', description: '给实体装配只读文件工具或记忆本。kind=entity 不改已有会话。用户明确要求同时纳入某段单聊时用 kind=session。', parameters: parameters(attachArgs),
          prepareChange: async raw => {
            const a = parseToolArguments(attachArgs, raw), start = capabilityModule(a.capability), module = { ...start, name: a.name }
            const impact = `添加「${a.name}」（${start.name}）。新会话默认纳入，不授予工具执行权限。`
            if (a.kind === 'entity') {
              const e = actions.entity(a.target)
              actions.validateModuleAssembly([...e.instances.map(i => i.moduleId), module.moduleId])
              return change(`给实体「${e.name}」装配模块`, `${impact}已有会话不自动纳入。`, async () => { await actions.saveEntity(e, { instances: [...e.instances, ...instantiatePreset({ modules: [module] })] }); return output(`已给「${e.name}」装配「${a.name}」。`, { entityId: e.id }) })
            }
            const t = actions.target(a.target)
            actions.validateModuleAssembly([...actions.entity(t.entityId).instances.map(i => i.moduleId), module.moduleId])
            if (t.id === sessionId) throw new ToolError('不能在生成中修改当前会话。')
            return change(`修改实体并纳入「${t.label}」`, `${impact}其他已有会话保持不变。`, () => { actions.attach(t.id, t.version, t.revision, module); return output(`已装配「${a.name}」并纳入「${t.label}」。`, { sessionId: t.id }) })
          },
        } }, { toolId: 'profile', scope: async raw => { const { imageUrl } = parseToolArguments(profileArgs, raw); return `仅修改目标实体的基本信息，不改变模块或会话覆盖${imageUrl ? `；从 ${publicUrl(imageUrl).origin} 下载图片到本机` : ''}` }, resolveTargets: raw => targets('entity', parseToolArguments(profileArgs, raw)), tool: {
          name: 'update_entity_profile', label: '修改实体基本信息', description: '修改指定实体的名称、默认回复展示方式、头像、立绘或背景。只传用户要求修改的字段。要使用本会话中生成的图片时，传入工具结果中的 resourceId，直接请求预览，不让用户重新选图。使用对话中的附图时，传入该图标注的 resourceId，不传 imageUrl。没有附图时可用 imageUrl 下载公开图片。没有可明确使用的图片时，省略两者让用户选图。', parameters: parameters(profileArgs),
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
      return [...tools, ...settingsTools(actions.settings), {
        toolId: 'inspect-status-panel', scope: async () => '读取目标的面板定义、实体基准值和修订号，不读聊天或会话当前值',
        resolveTargets: raw => { const args = parseToolArguments(statusAssemblyTargetSchema, raw); return targets(args.kind, args) },
        tool: {
          name: 'inspect_status_panel', label: '读取状态面板配置', description: '读取实体或单聊的面板定义、已公开的可绑定内容目录和 basedOn 修订号。已装配时返回 instanceId。不读取内容值或会话数值。修改现有面板先读取，再沿用返回的 entityId 或 sessionId。只改正常面板外观时，用 update_app_settings 修改返回的 htmlPath 或 cssPath 指向的共享样式。design 为 null 时检查 issue：有 issue 先修复配置，不能当成未绑定面板。',
          parameters: parameters(statusAssemblyTargetSchema),
          approvalPolicy: (raw, target) => ({ rules: [{ range: 'resource', durations: ['run', 'session'], identity: [parseToolArguments(statusAssemblyTargetSchema, raw).kind], scope: `读取${target!.label}（${target!.id.slice(-8)}）的面板配置` }] }),
          execute: async (_call, raw) => output(JSON.stringify(actions.readStatusPanel(parseToolArguments(statusAssemblyTargetSchema, raw), statusPanel.moduleId))),
        },
      }, {
        toolId: 'preview-status-panel',
        scope: async raw => previewArgs(raw).source.kind === 'draft' ? '渲染草稿的宽窄样例，不读取存档或保存配置'
          : '读取已保存的面板并将初始样例用于预览，不读会话状态或绑定资料',
        resolveTargets: raw => {
          const input = previewArgs(raw)
          if (input.source.kind === 'draft') return undefined
          return targets(input.source.kind, input.source).map(match => ({ ...match, args: { ...input, source: match.args } }))
        },
        tool: {
          name: 'preview_status_panel', label: '查看状态面板宽窄预览',
          description: '在当前对话中渲染并检查样例的宽窄排版。预览未保存的设计用 source:{kind:"draft",design}，预览已绑定的面板用 source:{kind:"entity" 或 "session",target:对应实体或单聊 ID}。返回宽、窄尺寸和横向溢出信息，模型支持图片时另附同顺序的两张截图。只用字段初始值和试用按钮，不读会话状态、绑定资料或桌面屏幕，不执行动作，也不保存。改外观后可重新预览，在提交 assemble_status_panel 审批前核对效果。',
          parameters: parameters(statusPreviewSchema),
          approvalPolicy: (raw, target) => previewArgs(raw).source.kind === 'draft' ? 'automatic' : { rules: [{ range: 'resource', durations: ['run', 'session'], identity: [previewArgs(raw).source.kind], scope: `预览${target!.label}（${target!.id.slice(-8)}）的面板` }] },
          execute: async (_call, raw, signal, _update, context) => {
            const { surfaces, images } = await actions.previewStatusPanel(previewArgs(raw), statusPanel.moduleId, context?.modelAcceptsImages === true, signal!)
            const note = images.length ? '已随工具结果附上宽、窄两张截图，顺序与 surfaces 一致。'
              : '当前模型配置未声明支持图片输入，本次只返回布局诊断，没有发送截图。确认接口支持图片后，可在模型能力中开启「图片输入」。'
            const text = JSON.stringify({ sample: '字段初始值和试用按钮', surfaces, imageCount: images.length, note })
            return { content: [...output(text).content, ...images], details: undefined }
          },
        },
      }, {
        toolId: 'assemble-status-panel', scope: async () => '只提议状态面板装配，不操作当前属性。核对实体、已有会话和共享字段组的影响。',
        resolveTargets: raw => {
          const parsed = statusAssemblySchema.safeParse(raw)
          if (!parsed.success) throw new ToolError(statusValidationMessage(parsed.error))
          return targets(parsed.data.kind, parsed.data)
        },
        tool: {
          name: 'assemble_status_panel', label: '试用并装配状态面板',
          description: '用一份可点按的草稿创建或兼容扩展状态面板，批准后保存。涉及外观设计时，先用 preview_status_panel 检查草稿，用户看到的审批卡片不会把截图回传给模型。新建与修改都必须传 design，包含完整 fields 和 HTML 片段 design.html。用 panel-* 标签标记字段、资源与动作的插入位置，用 design.css 设计外观。固定按钮的行为写进 design.actions。修改已有面板前先调用 inspect_status_panel，保留现有字段 ID 和类型，并带回 basedOn。只改外观可用 inspect 返回的 htmlPath 或 cssPath 设置模板或样式表，无需重新装配。kind=entity 只改实体默认，kind=session 还会纳入指定的单聊。可选的 contentBindings 只能按 HTML 中 panel-content 标记的 slot 引用 inspect 返回的 contentSources.ref。校验失败按错误修正参数，重试时保持明确的原目标。',
          parameters: parameters(statusAssemblySchema),
          prepareChange: async raw => {
            const parsed = statusAssemblySchema.safeParse(raw)
            if (!parsed.success) throw new ToolError(statusValidationMessage(parsed.error))
            if (parsed.data.kind === 'session' && parsed.data.target === sessionId) throw new ToolError('不能在生成中修改当前会话。')
            return actions.proposeStatusPanel(parsed.data, moduleTemplate(statusPanel, statusPanel.name, statusPanel.defaultConfig))
          },
        },
      }]
    },
  }
}
