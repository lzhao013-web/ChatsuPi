import { z } from 'zod'
import { ToolError, type ModuleDefinition, type ToolContribution } from '@chatsupi/core/modules'
import { statusResourcePresentation, statusValues, availableReplyActions, statusStyle, panelUpdateMode, panelUpdateSchema, panelBatchSchema, panelChangeInputIssue, type PanelTarget, type PanelProposal, type PanelBatch, panelUpdateInstructions, panelToolName, replyActionDeclarationSchema,
  statusPanelBindingSchema, statusPanelConfigVersion, statusPanelModuleId, type StatusPanelBinding } from '@chatsupi/core/status-panel'
import { parseToolArguments } from './tool-arguments'

export const statusPanel: ModuleDefinition<StatusPanelBinding> = {
  moduleId: statusPanelModuleId, name: '状态面板', version: '2.1.0', configVersion: statusPanelConfigVersion, scenePolicy: 'combine', repeatable: true,
  shareBindings: { styleId: 'panel' },
  configSchema: statusPanelBindingSchema, defaultConfig: { styleId: null, update: { mode: 'tool' } }, statusBinding: (config) => config,
  editor: {
    category: 'content', description: '引用状态面板库中的面板，为实体设置初始值，在会话中操作和结算状态。',
    fields: [
      { key: 'styleId', label: '使用状态面板', kind: 'status-style' },
      { key: 'update', label: '面板更新方式', kind: 'status-update' },
    ], hints: [], variables: [],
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
  contributeTools: (config, scope, instanceId = '') => {
    const binding = config.styleId && statusStyle(scope.statusPanels ?? [], config.styleId)
    if (!binding) return []
    const { group, style } = binding
    const tools: ToolContribution[] = []
    const allowed = availableReplyActions(group)
    // 沿用原会话的选项开关。这里只声明界面偏好，不向任一模型多发一个工具。
    if (allowed.length) tools.push({
      toolId: 'reply-actions', scope: async () => '允许拟定本轮选项，不执行动作',
      tool: { name: 'panel_reply_options', label: '允许拟定本轮选项', afterReply: true,
        description: '仅控制面板更新中的选项，不影响状态结算和资源投递。',
        parameters: z.toJSONSchema(replyActionDeclarationSchema(allowed), { io: 'input' }) },
    })
    if (panelUpdateMode(config, group).mode !== 'tool') return tools
    const targets = scope.statusUpdate ?? [{ instanceId, name: style.name, fields: group.fields, protectedFields: [], evidenceRequired: [],
      optionKinds: allowed, slots: statusResourcePresentation(style.html).slots, fixedActions: group.actions?.map(a => a.label) }]
    const first = targets[0]
    if (!first || first.instanceId !== instanceId || !panelUpdateInstructions(first)) return tools
    const multiple = targets.length > 1
    const instructions = (target: PanelTarget) => [
      multiple && `面板「${target.name}」的 panelId 为 ${target.instanceId}：`,
      panelUpdateInstructions(target),
      target.evidenceRequired.length && `这些字段已由动作修改，再次修改须用 evidence 逐字引用本轮原文中的新依据：${JSON.stringify(target.evidenceRequired)}`,
      target.optionKinds?.length && target.fixedActions?.length && `已有固定按钮：${JSON.stringify(target.fixedActions)}`,
    ].filter(Boolean).join('\n')
    const args: z.ZodType<PanelBatch | PanelProposal> = multiple ? panelBatchSchema(targets) : panelUpdateSchema(first)
    tools.push({
      toolId: 'update-panel', resourceSlots: targets.flatMap(t => t.slots ?? []), moduleManaged: true, scope: async () => '只更新本成员的状态面板，不执行按钮',
      validateArguments: raw => {
        const updates = multiple && raw && typeof raw === 'object' && 'updates' in raw && Array.isArray(raw.updates) ? raw.updates : [raw]
        for (const update of updates) {
          const panel = multiple ? targets.find(t => t.instanceId === update?.panelId) : first
          if (!panel) continue
          const issue = panelChangeInputIssue(panel, update)
          if (issue) throw new ToolError(multiple ? `面板「${panel.name}」：${issue}` : issue, { code: 'invalid_arguments' })
        }
      },
      systemInstruction: [
        `${panelToolName} 只提交本轮新变化。先获取所需工具结果，再随正文一次提交，已交付完整正文时用 end_turn: true 结束。没有更新时不调用。不要重复结算面板动作。`,
        multiple ? '用 updates 数组一次提交，每块有更新的面板一项，带上对应的 panelId。不要跨面板重复投递同一资源。' : scope.statusCurrent && scope.statusCurrent.size > 1 && `只能更新面板「${first.name}」（${first.instanceId}）。`,
        ...targets.map(instructions),
      ].filter(Boolean).join('\n'),
      tool: {
        name: panelToolName, label: '更新状态面板', approvalPolicy: () => 'automatic',
        description: '按需提交面板允许的状态变化、下一步选项和资源投递。正文保存后生效，不直接执行按钮。',
        parameters: z.toJSONSchema(args, { io: 'input' }),
        execute: async (_id, raw, _signal, _update, context) => {
          if (!context?.proposePanelUpdate) throw new ToolError('当前运行不支持面板更新。')
          context.proposePanelUpdate(parseToolArguments(args, raw))
          return { content: [{ type: 'text', text: '面板更新已暂存，正文保存后生效。不要重复提交。' }], details: undefined }
        },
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
