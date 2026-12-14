import { z } from 'zod'
import { ToolError, type ModuleDefinition, type ToolContribution } from '@chatsupi/core/modules'
import { contentKindLabels, type ResourceSlot } from '@chatsupi/core/entity-content'
import { statusResourcePresentation, statusValues, replyActionDeclarationSchema, availableReplyActions, statusStyle,
  statusPanelBindingSchema, statusPanelConfigVersion, statusPanelModuleId, type StatusPanelBinding } from '@chatsupi/core/status-panel'
import { parseToolArguments } from './tool-arguments'

const inlineContent = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), value: z.string().trim().min(1).max(4000) }),
  z.strictObject({ kind: z.literal('number'), value: z.number() }),
  z.strictObject({ kind: z.literal('boolean'), value: z.boolean() }),
  z.strictObject({ kind: z.literal('list'), value: z.array(z.string().trim().min(1).max(400)).min(1).max(32) }),
])

function placementTool(slots: readonly ResourceSlot[]): ToolContribution {
  const acceptsInline = slots.some(({ type }) => type !== 'image' && type !== 'audio')
  const args = z.strictObject({
    slot: z.enum(slots.map(({ slot }) => slot)).describe('面板投递位置 ID，资源类型必须与位置匹配。'),
    resourceId: z.uuid().optional().describe('消息附图标注的 resourceId，或本会话工具结果返回的资源 ID。'),
    content: inlineContent.optional().describe('仅用于短文、数值、是/否和列表位置。与 resourceId 二选一，不改变状态字段。'),
  })
  return {
    toolId: 'place-resource', resourceSlots: slots, moduleManaged: true, scope: async () => '只向本成员的状态面板投递资源',
    tool: {
      name: 'place_resource', label: '投递面板资源', approvalPolicy: () => 'automatic',
      description: `把本会话资源放到本成员状态面板指定位置。本轮资源不在消息下方重复展示，历史资源保留原展示。只投递确实适合该位置的资源。可用位置：${slots.map(({ slot, type, label }) => `${slot}（${label}，${contentKindLabels[type]}）`).join('、')}。${acceptsInline ? '短文、数值、是/否和列表也可用 content 直接交给匹配的位置。' : '使用消息附图或本会话工具结果中的 resourceId。'}`,
      parameters: z.toJSONSchema(args, { io: 'input' }),
      execute: async (_id, raw, _signal, _update, context) => {
        const { slot, resourceId, content } = parseToolArguments(args, raw)
        const target = slots.find(item => item.slot === slot)!
        if (resourceId === undefined && content === undefined || resourceId !== undefined && content !== undefined) {
          throw new ToolError('请在 resourceId 和 content 中只填一项。')
        }
        const done = { content: [{ type: 'text' as const, text: `已投递到「${target.label}」。不要在正文重复嵌入。` }], details: undefined }
        if (content !== undefined) {
          if (target.type !== content.kind) throw new ToolError('投递位置不接收这种资源。')
          return { ...done, resources: [{ label: target.label, content, slot }] }
        }
        if (!context?.placeResource) throw new ToolError('当前运行不支持投递资源。')
        context.placeResource(resourceId!, slot)
        return done
      },
    },
  }
}

export const statusPanel: ModuleDefinition<StatusPanelBinding> = {
  moduleId: statusPanelModuleId, name: '状态面板', version: '2.0.0', configVersion: statusPanelConfigVersion, scenePolicy: 'replace', repeatable: false,
  shareBindings: { styleId: 'panel' },
  configSchema: statusPanelBindingSchema, defaultConfig: { styleId: null }, statusBinding: (config) => config,
  editor: {
    category: 'content', description: '引用状态面板库中的面板，为实体设置初始值，在会话中操作和结算状态。',
    fields: [{ key: 'styleId', label: '使用状态面板', kind: 'status-style' }], hints: [], variables: [],
  },
  globalSettings: { editor: 'status-panels', label: '状态面板库', description: '创建、导入和预览可供实体使用的状态面板。', saveMode: 'global' },
  presentContent: ({ styleId }, scope) => {
    const panel = styleId && statusStyle(scope.statusPanels ?? [], styleId)
    return panel ? statusResourcePresentation(panel.style.html) : undefined
  },
  publishContent: ({ styleId, initialValues }, scope, instanceId) => {
    const group = styleId && statusStyle(scope.statusPanels ?? [], styleId)?.group
    if (!group) return []
    const values = scope.statusCurrent?.get(instanceId) ?? statusValues(group.fields, undefined, initialValues)
    return group.fields.filter(field => Object.hasOwn(values, field.id)).map(field => {
      const id = { key: `${group.id}:${field.id}`, label: field.label }, value = values[field.id]
      return typeof value === 'number' ? { ...id, kind: 'number', value } : typeof value === 'string' ? { ...id, kind: 'text', value } : { ...id, kind: 'list', value }
    })
  },
  contributeTools: ({ styleId }, scope) => {
    const binding = styleId && statusStyle(scope.statusPanels ?? [], styleId)
    if (!binding) return []
    const tools: ToolContribution[] = []
    const { slots } = statusResourcePresentation(binding.style.html)
    if (slots.length) tools.push(placementTool(slots))
    const allowed = availableReplyActions(binding.group)
    if (allowed.length) tools.push({
      toolId: 'reply-actions', scope: async () => '在最终回复保存后拟定选项，不执行动作',
      tool: {
        name: 'propose_panel_options', label: '回复后拟定选项', afterReply: true as const,
        parameters: z.toJSONSchema(replyActionDeclarationSchema(allowed), { io: 'input' }),
        description: '根据已定稿的回复拟定下一步行动或设置开关。正文生成阶段不提供此工具。',
      },
    })
    return tools
  },
  contributeContext: ({ styleId }, scope, instanceId) => [{
    contributionId: 'current-status', name: '当前状态', mode: { kind: 'system' }, template: false,
    text: scope.statusText?.get(instanceId) ?? '',
    ...(styleId === null ? { sourceDisabled: true as const } : {}),
  }],
}
