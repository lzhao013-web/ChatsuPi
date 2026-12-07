import { z } from 'zod'
import { ToolError, type ModuleDefinition } from '@chatsupi/core/modules'
import { resourceKinds, statusValues, replyActionDeclarationSchema, statusActionEffectIssue, statusFieldAllowsModelAction, statusModelActions, statusStyle, statusValidationMessage,
  statusPanelBindingSchema, statusPanelConfigVersion, statusPanelModuleId, type StatusPanelBinding } from '@chatsupi/core/status-panel'

export const statusPanel: ModuleDefinition<StatusPanelBinding> = {
  moduleId: statusPanelModuleId, name: '状态面板', version: '2.0.0', configVersion: statusPanelConfigVersion, repeatable: false,
  configSchema: statusPanelBindingSchema, defaultConfig: { styleId: null }, statusBinding: (config) => config,
  editor: {
    category: 'content', description: '引用状态面板库中的面板，为实体设置初始值，在会话中操作和结算状态。',
    fields: [{ key: 'styleId', label: '使用状态面板', kind: 'status-style' }], hints: [], variables: [],
  },
  globalSettings: { editor: 'status-panels', label: '状态面板库', description: '创建、导入和预览可供实体使用的状态面板。', saveMode: 'global' },
  presentContent: ({ styleId }, scope) => {
    const panel = styleId && statusStyle(scope.statusPanels ?? [], styleId)
    return panel ? resourceKinds(panel.style.layout) : []
  },
  publishContent: ({ styleId, initialValues }, scope, instanceId) => {
    const group = styleId && statusStyle(scope.statusPanels ?? [], styleId)?.group
    if (!group) return []
    const values = scope.statusCurrent?.get(instanceId) ?? statusValues(group.fields, undefined, initialValues)
    return group.fields.map(field => {
      const id = { key: `${group.id}:${field.id}`, label: field.label }, value = values[field.id]
      return typeof value === 'number' ? { ...id, kind: 'number', value } : typeof value === 'string' ? { ...id, kind: 'text', value } : { ...id, kind: 'list', value }
    })
  },
  contributeTools: ({ styleId }, scope) => {
    const binding = styleId && statusStyle(scope.statusPanels ?? [], styleId)
    if (!binding) return []
    const { group } = binding
    const writable = group.fields.filter(statusFieldAllowsModelAction)
    const allowed = statusModelActions(group).filter(kind => kind !== 'status.change' || writable.length > 0)
    if (!allowed.length) return []
    const schema = replyActionDeclarationSchema(allowed)
    return [{
      toolId: 'reply-actions', scope: async () => '为本轮回复声明按钮，不执行动作',
      tool: {
        name: 'declare_panel_actions', label: '声明状态面板按钮', parameters: z.toJSONSchema(schema, { io: 'input' }),
        description: '可为这条回复声明最多四个状态面板按钮。写完必要的回复正文后调用一次，可设 end_turn:true。参数只供用户点击时使用，调用本工具不会发消息、填草稿或改变状态。chat.send 的 text 是点击后代表用户发送的原文。chat.draft 只预填草稿。chat.generate 直接生成。status.change 提议一个尚未发生、由用户决定是否执行的动作。不要用按钮补记正文中已发生的状态变化，允许自动结算的字段会在回复后另行结算。若同时开放了 chat.generate，可用 generateReply:true 在保存变更后直接生成。' +
          (allowed.includes('status.change') ? `可修改的字段 ID：${writable.map(({ id, label }) => `${id}（${label}）`).join('、')}。` : ''),
        declareReplyActions: (args: unknown) => {
          const parsed = schema.safeParse(args)
          if (!parsed.success) throw new ToolError(statusValidationMessage(parsed.error))
          for (const { effect } of parsed.data.actions) {
            const problem = statusActionEffectIssue(group.fields, effect, true)
            if (problem) throw new ToolError(problem)
          }
          return parsed.data.actions
        },
      },
    }]
  },
  contributeContext: ({ styleId }, scope, instanceId) => [{
    contributionId: 'current-status', name: '当前状态', mode: { kind: 'system' }, template: false,
    text: scope.statusText?.get(instanceId) ?? '',
    ...(styleId === null ? { sourceDisabled: true as const } : {}),
  }],
}
