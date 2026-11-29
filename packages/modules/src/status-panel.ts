import type { ModuleDefinition } from '@chatsupi/core/modules'
import { statusPanelBindingSchema, statusPanelConfigVersion, statusPanelModuleId } from '@chatsupi/core/status-panel'

export const statusPanel: ModuleDefinition<{ styleId: string | null }> = {
  moduleId: statusPanelModuleId, name: '状态面板', version: '2.0.0', configVersion: statusPanelConfigVersion, repeatable: false,
  configSchema: statusPanelBindingSchema, defaultConfig: { styleId: null }, statusStyleId: ({ styleId }) => styleId,
  editor: {
    category: 'content', description: '引用全局状态栏库中的样式，按会话显示和结算字段。',
    fields: [{ key: 'styleId', label: '使用状态栏', kind: 'status-style' }], hints: [], variables: [],
  },
  globalSettings: { editor: 'status-panels', label: '状态栏库', description: '创建、导入和预览可供实体使用的状态栏。', saveMode: 'global' },
  contributeContext: ({ styleId }, scope, instanceId) => [{
    contributionId: 'current-status', name: '当前状态', mode: { kind: 'system' }, template: false,
    text: scope.statusText?.get(instanceId) ?? '',
    ...(styleId === null ? { sourceDisabled: true as const } : {}),
  }],
}
