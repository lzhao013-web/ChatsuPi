import { z } from 'zod'
import { type ModuleDefinition } from '@chatsupi/core/modules'
import { resourceKinds, statusValues, replyActionDeclarationSchema, availableReplyActions, statusStyle,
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
    const allowed = availableReplyActions(binding.group)
    if (!allowed.length) return []
    return [{
      toolId: 'reply-actions', scope: async () => '在最终回复保存后拟定选项，不执行动作',
      tool: {
        name: 'propose_panel_options', label: '回复后拟定选项', afterReply: true as const,
        parameters: z.toJSONSchema(replyActionDeclarationSchema(allowed), { io: 'input' }),
        description: '根据已定稿的回复拟定下一步行动或设置开关。正文生成阶段不提供此工具。',
      },
    }]
  },
  contributeContext: ({ styleId }, scope, instanceId) => [{
    contributionId: 'current-status', name: '当前状态', mode: { kind: 'system' }, template: false,
    text: scope.statusText?.get(instanceId) ?? '',
    ...(styleId === null ? { sourceDisabled: true as const } : {}),
  }],
}
