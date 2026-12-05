import type { ModuleDefinition } from '@chatsupi/core/modules'
import { statusPanelBindingSchema, statusPanelConfigVersion, statusPanelModuleId, type StatusPanelBinding } from '@chatsupi/core/status-panel'

export const statusPanel: ModuleDefinition<StatusPanelBinding> = {
  moduleId: statusPanelModuleId, name: '状态面板', version: '2.0.0', configVersion: statusPanelConfigVersion, repeatable: false,
  configSchema: statusPanelBindingSchema, defaultConfig: { styleId: null }, statusBinding: (config) => config,
  editor: {
    category: 'content', description: '引用状态面板库中的面板，为实体设置初始值，在会话中操作和结算状态。',
    fields: [{ key: 'styleId', label: '使用状态面板', kind: 'status-style' }], hints: [], variables: [],
  },
  globalSettings: { editor: 'status-panels', label: '状态面板库', description: '创建、导入和预览可供实体使用的状态面板。', saveMode: 'global' },
  contributeContext: ({ styleId }, scope, instanceId) => [{
    contributionId: 'current-status', name: '当前状态', mode: { kind: 'system' }, template: false,
    text: scope.statusText?.get(instanceId) ?? '',
    ...(styleId === null ? { sourceDisabled: true as const } : {}),
  }],
}
