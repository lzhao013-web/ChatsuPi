import { z } from 'zod'
import { ToolError, type ToolContribution } from '@chatsupi/core/modules'
import { panelActionEffectSchema, statusActionIdSchema, statusAssemblySchema, statusAssemblyTargetSchema, statusPanelSchema, statusPreviewSchema, statusValueSchema,
  type StatusAssemblyTarget, type StatusPanel, type StatusPreviewRequest } from '@chatsupi/core/status-panel'
import { moduleTemplate } from './configuration-changes'
import type { ConfigurationActions } from './configuration-tools'
import { statusPanel } from './status-panel'
import { parseToolArguments } from './tool-arguments'

// 请求只携带简表。实际入参（包括局部更新后的整份草稿）均按完整契约校验。
const object = z.unknown().meta({ type: 'object', additionalProperties: true }).optional()
const draftId = z.string().optional().describe('本会话本成员预览返回的草稿 ID，与 design 二选一。')
// 直接声明各字段类型，模型接口无需解析嵌套的 oneOf 和 anyOf 才能识别动作参数。
const effect = z.looseObject({
  kind: z.enum(panelActionEffectSchema.options.map(option => option.shape.kind.value)),
  text: z.string().optional().describe('chat.send 和 chat.draft 必填。'),
  event: z.string().optional(), generateReply: z.boolean().optional(),
  changes: z.array(z.looseObject({
    field: z.string(), value: statusValueSchema.optional(), delta: z.number().optional(),
    clamp: z.boolean().optional(), append: z.string().optional(), remove: z.string().optional(),
  })).optional().describe('status.change 必填。每项指定 field 和 value、delta、append、remove 之一。只有 delta 可带 clamp。'),
})
const designShape = z.looseObject({
  fields: z.array(z.looseObject({
    id: z.string(), label: z.string(), kind: z.enum(['number', 'text', 'choice', 'list']), model: z.boolean(),
    min: z.number().optional(), max: z.number().optional(),
    initial: statusValueSchema.describe('number 的 min、max、initial 都填数字，不加引号。'),
  })),
  html: z.string().describe('用 <span panel-text="field.字段ID"></span> 显示动态值。自行写 HTML 和 CSS，不自动加标题或布局。'),
  css: statusPanelSchema.shape.css,
  actions: z.array(z.looseObject({
    id: statusActionIdSchema, label: z.string(), effect: effect.optional(),
  })).optional().describe('固定动作。新动作用 effect 声明行为。'),
  modelActions: statusPanelSchema.shape.modelActions,
})
const design = designShape.optional().describe('完整设计，含 fields 和 html。model 控制自动结算。完整格式与示例查 lookup_guide({topic:"panel-schema"})。')
const previewParameters = z.toJSONSchema(z.strictObject({
  source: z.strictObject({
    kind: z.enum(['draft', 'entity', 'session']), target: z.string().optional().describe('entity 或 session 的目标 ID。'),
    instanceId: statusAssemblyTargetSchema.shape.instanceId, design, draftId,
    patch: designShape.partial().optional().describe('仅与 draftId 同用，替换 design 中指定的顶层字段，数组整体替换。'),
  }),
  theme: statusPreviewSchema.shape.theme,
}), { io: 'input' })
const assemblyParameters = z.toJSONSchema(z.strictObject({
  ...statusAssemblySchema.shape, design, draftId,
  contentBindings: object.describe('按 slot 绑定 inspect 返回的 contentSources.ref。'),
  initialValues: object.describe('按字段 ID 设置实体基准值。'),
}), { io: 'input' })

interface PanelDraft { sessionId?: string; memberId?: string; design: StatusPanel; origin?: StatusAssemblyTarget }
// 工具每轮重新装配。草稿随应用服务保留，不写配置，也不复用模型提供的调用 ID。
const caches = new WeakMap<ConfigurationActions, Map<string, PanelDraft>>()
const draftLimit = 64

export function configurationPanelTools(actions: ConfigurationActions, sessionId?: string): ToolContribution[] {
  const drafts = (sessionId && caches.get(actions)) || new Map<string, PanelDraft>()
  if (sessionId) caches.set(actions, drafts)
  const memberId = () => sessionId && actions.panelDraftOwner(sessionId)
  function readDraft(id: string) {
    const draft = drafts.get(id)
    if (!draft || draft.sessionId !== sessionId || draft.memberId !== memberId()) {
      throw new ToolError('此会话或成员没有可用的 draftId，草稿可能已过期。请重新预览完整设计。', { code: 'unavailable' })
    }
    return draft
  }
  function targets<T extends StatusAssemblyTarget>(args: T) {
    return actions.resources(args.kind, args.target).map(({ id, label, hint }) => ({
      id, label: `${args.kind === 'entity' ? '实体' : '会话'}：${label}`, hint, args: { ...args, target: id },
    }))
  }
  function preview(raw: unknown) {
    const input = parseToolArguments(statusPreviewSchema, raw), { source } = input
    const base = source.kind === 'draft' && source.draftId ? readDraft(source.draftId) : undefined
    // 已绑定面板衍生的草稿仍沿用原目标的预览授权，授权后才合并并返回校验信息。
    return { input, base, origin: source.kind === 'draft' ? base?.origin : source }
  }
  return [{
    toolId: 'inspect-status-panel', scope: async () => '读取目标的面板定义、实体基准值和修订号，不读聊天或会话当前值',
    resolveTargets: raw => targets(parseToolArguments(statusAssemblyTargetSchema, raw)),
    tool: {
      name: 'inspect_status_panel', label: '读取状态面板配置',
      description: '修改前读取面板设计、实例 ID、可绑定目录和 basedOn，不读会话当前值。若有 issue 先修复。仅改外观用 update_app_settings 设置 htmlPath 或 cssPath。',
      parameters: z.toJSONSchema(statusAssemblyTargetSchema, { io: 'input' }),
      approvalPolicy: (raw, target) => ({ rules: [{ range: 'resource', durations: ['run', 'session'], identity: [parseToolArguments(statusAssemblyTargetSchema, raw).kind], scope: `读取${target!.label}（${target!.id.slice(-8)}）的面板配置` }] }),
      execute: async (_call, raw) => {
        const result = actions.readStatusPanel(parseToolArguments(statusAssemblyTargetSchema, raw), statusPanel.moduleId)
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: undefined }
      },
    },
  }, {
    toolId: 'preview-status-panel',
    validateArguments: raw => parseToolArguments(statusPreviewSchema, raw),
    scope: async raw => preview(raw).origin ? '预览目标面板的初始样例，不读会话状态或绑定资料'
      : '渲染草稿的宽窄样例，不读取存档或保存配置',
    resolveTargets: raw => {
      const { input, origin } = preview(raw)
      if (!origin) return undefined
      const matches = targets(origin)
      if (input.source.kind === 'draft') return matches.filter(m => m.id === origin.target).map(m => ({ ...m, args: input }))
      return matches.map(m => ({ ...m, args: { ...input, source: m.args } }))
    },
    tool: {
      name: 'preview_status_panel', label: '查看状态面板宽窄预览',
      description: '检查宽窄布局，返回诊断、可用时的截图和新 draftId。source 用 {kind:"draft",design}、{kind:"draft",draftId,patch} 或 {kind:"entity"/"session",target}。仅渲染初始样例，不执行动作或保存配置。',
      parameters: previewParameters,
      approvalPolicy: (raw, target) => {
        const { origin } = preview(raw)
        return !origin ? 'automatic' : { rules: [{ range: 'resource', durations: ['run', 'session'], identity: [origin.kind], scope: `预览${target!.label}（${target!.id.slice(-8)}）的面板` }] }
      },
      execute: async (_call, raw, signal, _update, context) => {
        const { input: { source, theme }, base, origin } = preview(raw)
        const request: StatusPreviewRequest = { theme, source: source.kind !== 'draft' ? source : {
          kind: 'draft', design: source.design ?? parseToolArguments(statusPanelSchema, { ...base!.design, ...source.patch }),
        } }
        const owner = memberId()
        const { surfaces, images, design } = await actions.previewStatusPanel(request, statusPanel.moduleId, context?.modelAcceptsImages === true, signal!)
        signal?.throwIfAborted()
        const rendered = request.source.kind === 'draft' ? request.source.design : design
        const draftId = rendered && crypto.randomUUID()
        if (rendered && draftId) {
          drafts.set(draftId, { sessionId, memberId: owner, design: structuredClone(rendered), origin })
          if (drafts.size > draftLimit) drafts.delete(drafts.keys().next().value!)
        }
        const note = images.length ? '已随工具结果附上宽、窄两张截图，顺序与 surfaces 一致。'
          : '当前模型配置未声明支持图片输入，本次只返回布局诊断，没有发送截图。确认接口支持图片后，可在模型能力中开启「图片输入」。'
        const text = JSON.stringify({ draftId, sample: '字段初始值和试用按钮', surfaces, imageCount: images.length, note })
        return { content: [{ type: 'text', text }, ...images], details: undefined }
      },
    },
  }, {
    toolId: 'assemble-status-panel', scope: async () => '只提议状态面板装配，不操作当前属性。核对实体、已有会话和共享字段组的影响。',
    validateArguments: raw => parseToolArguments(statusAssemblySchema, raw),
    resolveTargets: raw => targets(parseToolArguments(statusAssemblySchema, raw)),
    tool: {
      name: 'assemble_status_panel', label: '试用并装配状态面板',
      description: '批准后创建或兼容扩展面板。优先用 preview_status_panel 的 draftId 原样提交，也可直接传 design。修改前用 inspect_status_panel 读取，带回 basedOn。',
      parameters: assemblyParameters,
      prepareChange: async raw => {
        const args = parseToolArguments(statusAssemblySchema, raw)
        if (args.kind === 'session' && args.target === sessionId) throw new ToolError('不能在生成中修改当前会话。', { code: 'unavailable' })
        const draft = args.draftId ? readDraft(args.draftId) : undefined
        if (draft?.origin && (draft.origin.kind !== args.kind || draft.origin.target !== args.target || draft.origin.instanceId !== args.instanceId || args.create)) {
          throw new ToolError('此草稿来自其他目标，请先预览目标面板。')
        }
        return actions.proposeStatusPanel({ ...args, design: args.design ?? structuredClone(draft!.design) },
          moduleTemplate(statusPanel, statusPanel.name, statusPanel.defaultConfig))
      },
    },
  }]
}
