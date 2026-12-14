import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'

const position = z.enum(['start', 'end', 'depth'])
const depth = z.number().int().nonnegative()
const historyRole = z.enum(['user', 'assistant'])
const configSchema = z.object({
  text: z.string(), template: z.boolean(), role: z.enum(['system', 'user', 'assistant']), position, depth,
  // 注入标记包含贡献名称。旧实例即使切换模板模式也沿用原标记。
  legacyBodyName: z.enum(['指令正文', '资料正文']).optional(),
}).strict()
type Config = z.infer<typeof configSchema>
export const instructionText: Config = { text: '', template: true, role: 'system', position: 'end', depth: 4 }
export const referenceText: Config = { ...instructionText, template: false, role: 'user', position: 'start' }
const historyText: Config = { ...instructionText, role: 'user' }

export const contextText: ModuleDefinition<Config> = {
  moduleId: 'context-text', name: '上下文文本', version: '1.0.0', configVersion: 1, scenePolicy: 'combine', repeatable: true, configSchema,
  defaultConfig: instructionText,
  globalSettings: { editor: 'random-sources', label: '随机源库', description: '设置选项和权重，只有抽中的内容会通过宏发给模型。', saveMode: 'global' },
  editor: { category: 'content', description: '写回答规则、贴参考资料，或在指定历史位置插入提示。', hints: ['展开模板后，用 {{random.weighted::3::晴::1::雨}} 按 3:1 抽取天气，或用 {{random.from::通用词库::5}} 从随机源库抽 5 个不同的词。'], variables: [],
    starts: [{ name: '通用指令', config: instructionText }, { name: '文本资料', config: referenceText }, { name: '历史内指令', config: historyText }],
    groups: [{ label: '上下文设置', fields: ['role', 'position', 'depth', 'template'], inline: true }],
    fields: [
      { key: 'text', label: '正文', kind: 'textarea', size: 'long', template: { field: 'template' } },
      { key: 'template', label: '展开模板', kind: 'boolean', offLabel: '普通文本' },
      { key: 'role', label: '消息角色', kind: 'select', options: [{ value: 'system', label: '系统指令' }, { value: 'user', label: '用户' }, { value: 'assistant', label: '助手' }] },
      { key: 'position', label: '历史位置', kind: 'select', visibleWhen: [{ field: 'role', values: ['user', 'assistant'] }], options: [{ value: 'start', label: '历史之前' }, { value: 'end', label: '历史之后' }, { value: 'depth', label: '按历史深度' }] },
      { key: 'depth', label: '历史深度', kind: 'number', min: 0, visibleWhen: [{ field: 'role', values: ['user', 'assistant'] }, { field: 'position', values: ['depth'] }] },
    ] },
  publishContent: () => [{ key: 'body', label: '正文', kind: 'text', contribution: 'body' }],
  contributeContext: ({ text, template, role, position, depth, legacyBodyName }) => [{ contributionId: 'body', name: legacyBodyName ?? '正文', text, template,
    mode: role === 'system' ? { kind: 'system' } : { kind: 'history', role, position: position === 'depth' ? { kind: 'depth', depth } : position } }],
}

const oldText = z.object({ text: z.string() }).strict()
const oldHistory = oldText.extend({ role: historyRole, position, depth })
export function migrateContextText<T extends { moduleId: string; configVersion: number; config: Record<string, unknown> }>(item: T): T {
  if (item.configVersion !== 1) return item
  let config: Config
  if (item.moduleId === 'history-instruction') {
    const parsed = oldHistory.safeParse(item.config)
    if (!parsed.success) return item
    config = { ...historyText, ...parsed.data, legacyBodyName: '指令正文' }
  } else if (item.moduleId === 'instructions' || item.moduleId === 'text-reference') {
    const parsed = oldText.safeParse(item.config)
    if (!parsed.success) return item
    const reference = item.moduleId === 'text-reference'
    config = { ...(reference ? referenceText : instructionText), ...parsed.data, legacyBodyName: reference ? '资料正文' : '指令正文' }
  } else return item
  return { ...item, moduleId: contextText.moduleId, config }
}
