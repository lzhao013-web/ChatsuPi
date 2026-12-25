import { characterConfigSchema, type CharacterConfig } from '@chatsupi/core/character'
import type { ModuleDefinition } from '@chatsupi/core/modules'

export const character: ModuleDefinition<CharacterConfig> = {
  moduleId: 'character', name: '角色设定', version: '1.1.0', configVersion: 1, repeatable: false, configSchema: characterConfigSchema,
  globalSettings: { editor: 'character-profiles', label: '角色设定库', description: '维护可供实体和预设选用的角色设定。修改后，引用它的实体将在后续请求中使用新内容。', saveMode: 'global' },
  defaultConfig: { name: '', description: '', personality: '', background: '', opening: '', alternateOpenings: [] },
  editor: { configLibrary: 'characterProfiles', description: '提供角色指令、角色名称和可选开场白。', category: 'content',
    hints: [], groups: [
      { label: '角色背景', fields: ['background'] },
      { label: '开场白', fields: ['opening', 'alternateOpenings'], hint: '开场白仅在新建会话时写入，不请求模型。留空则不插入，修改模板不会改写已有消息。配置多个开场白时，可在新会话发送前切换。' },
    ],
    variables: [{ name: 'char', source: { kind: 'config', field: 'name' } }], fields: [
      { key: 'name', label: '角色名称', kind: 'text', maxLength: 120, template: false },
      { key: 'description', label: '身份与人设', kind: 'textarea', template: true },
      { key: 'personality', label: '性格', kind: 'textarea', size: 'short', template: true },
      { key: 'background', label: '角色背景', kind: 'textarea', template: true },
      { key: 'opening', label: '开场白（可留空）', kind: 'textarea', template: 'initial-message' },
      { key: 'alternateOpenings', label: '备选开场白（可选）', kind: 'textarea-list', itemLabel: '备选开场白', addLabel: '添加备选开场白', maxItems: 20, template: 'initial-message' },
    ] },
  publishContent: config => [
    { key: 'name', label: '角色称呼', kind: 'text', variable: 'char' },
    { key: 'body', label: '角色设定正文', kind: 'text', contribution: 'body' },
    { key: 'opening', label: '开场白模板', kind: 'text', value: config.opening },
    { key: 'alternate_openings', label: '备选开场白模板', kind: 'list', value: config.alternateOpenings ?? [] },
  ],
  contributeContext: (config) => [{ contributionId: 'body', name: '角色指令', characterDefinition: true, template: true, mode: { kind: 'system' },
    text: [config.name.trim() && '角色名称：{{char}}', config.description && `身份与人设：${config.description}`, config.personality && `性格：${config.personality}`, config.background && `角色背景：${config.background}`].filter(Boolean).join('\n') }],
  contributeVariables: (config) => [{ name: 'char', value: config.name }],
  contributeInitialMessages: (config) => {
    const alternatives = [config.opening, ...(config.alternateOpenings ?? [])]
      .map((text, index) => ({ id: index === 0 ? 'opening' : `alt-${index}`, text, template: true }))
      .filter((item) => item.text.trim().length > 0)
    if (alternatives.length <= 1) {
      return [{ initialMessageId: 'opening', role: 'assistant', text: alternatives[0]?.text ?? config.opening, template: true }]
    }
    return [{ initialMessageId: 'opening', role: 'assistant', text: alternatives[0].text, template: true, alternatives }]
  },
}
