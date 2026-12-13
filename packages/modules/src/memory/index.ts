import { memoryIdentity, memoryConfigSchema, type MemoryConfig } from '@chatsupi/core/memory'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const session: MemoryConfig = { scope: 'session', role: 'user', position: 'end', depth: 0, read: true, write: true, guidance: '记录当前对话推进中的阶段进展、关键状态或待办事项，随变化及时刷新。', initial: [] }
const entity: MemoryConfig = { ...session, scope: 'entity', role: 'system', guidance: '沉淀值得跨会话长期保留的用户偏好、背景事实与重要约定。' }
export const memory: ModuleDefinition<MemoryConfig> = {
  ...memoryIdentity, name: '记忆本', scenePolicy: 'combine', repeatable: true,
  defaultConfig: session, configSchema: memoryConfigSchema, memoryBook: (config) => config,
  sceneDefaultConfig: {
    ...session,
    guidance: '记录本场景中值得跨会话保留的公共事实、重要事件、共同约定及持续性变化。所有场景成员均可访问这些记忆。不要记录成员的私人想法、秘密或尚未公开的信息。',
  },
  editor: { category: 'content', description: '人和模型共写的明文笔记。常驻条目直接注入，按需条目只注入目录。装配为场景公共模块时，同一场景的所有成员和会话共享同一本记忆，模型读写仍需授权。', variables: [],
    starts: [{ name: '会话状态本', config: session }, { name: '实体记忆本', config: entity }],
    hints: ['仅在实体装配或成员独立装配时选择会话或实体作用域。场景公共记忆本自动使用场景作用域。', '作用域在装配后固定。初始条目只用于新建的记忆本。'], fields: [
      { key: 'scope', kind: 'select', fixedAfterInstall: true, label: '记忆作用域', options: [{ value: 'session', label: '仅当前会话' }, { value: 'entity', label: '当前实体跨会话共享' }] },
      { key: 'role', kind: 'select', label: '注入角色', options: [{ value: 'system', label: '系统区' }, { value: 'user', label: '历史内 · 用户' }, { value: 'assistant', label: '历史内 · 助手' }] },
      { key: 'position', kind: 'select', label: '历史位置', visibleWhen: [{ field: 'role', values: ['user', 'assistant'] }], options: [{ value: 'end', label: '历史之后' }, { value: 'start', label: '历史之前' }, { value: 'depth', label: '按深度' }] },
      { key: 'depth', kind: 'number', label: '历史深度', min: 0, visibleWhen: [{ field: 'role', values: ['user', 'assistant'] }, { field: 'position', values: ['depth'] }] },
      { key: 'read', kind: 'boolean', label: '允许模型按需读取正文' }, { key: 'write', kind: 'boolean', label: '允许模型写入和删除条目' },
      { key: 'guidance', kind: 'textarea', template: false, label: '给模型的记录约定', maxLength: 2000 }, { key: 'initial', kind: 'memory-entries', label: '初始条目' },
    ] },
  publishContent: (_config, scope, id) => [{ key: 'notes', label: '常驻笔记与按需目录', kind: 'text',
    ...(scope.memoryText?.has(id) ? { contribution: 'notes' } : { issue: '打开会话后读取记忆本' }) }],
  contributeContext: (config, scope, instanceId) => [{ contributionId: 'notes', name: '记忆与目录', template: false, text: scope.memoryText?.get(instanceId) ?? '', memoryScope: config.scope,
    mode: config.role === 'system' ? { kind: 'system' } : { kind: 'history', role: config.role, position: config.position === 'depth' ? { kind: 'depth', depth: config.depth } : config.position } }],
}
