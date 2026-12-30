import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'
import { contentRefKey, contentValueSchema } from '@chatsupi/core/entity-content'
import { flowNodes, processingFlowId, processingFlowSchema, type Output, type ProcessingFlow, type ProcessingNode, type ProcessingStep } from '@chatsupi/core/processing'

const output = (key: string, to: Output['to'], type: Output['type'] = 'text'): Output => ({ key, to, type, retain: false })
function template(name: string, instruction: string, result: Output | Output[], options: Partial<ProcessingStep> = {}) {
  const step: ProcessingStep = { instruction, privateText: '', model: null, triggers: ['send', 'generate', 'regenerate', 'continue', 'retry'],
    condition: null, user: true, history: 0, modules: [], raw: false, draft: false, fields: [], outputs: Array.isArray(result) ? result : [result], ...options }
  return { name, step }
}
const brief = template('整理用户需求', '根据输入整理本轮需要遵守的要求，不补写事实。', output('要求', 'system'), { history: 4 })
const polish = template('润色回复', '润色当前稿，保留事实和原意，只交付完整正文。', output('正文', 'draft'), { draft: true })
const translate = template('翻译回复', '将当前稿译为英文，保留格式和专有名词。', output('译文', 'display'), { user: false, draft: true })
const emotion = template('提取表情', '仅根据原答判断表情，输出微笑、平静或惊讶。', { ...output('表情', 'field'), publish: true }, { user: false, raw: true })
const check = template('检查回复', '对照用户要求检查当前稿。存在错误或遗漏时标记需修订并给出修改意见，否则标记否，修改意见留空。',
  [output('需修订', 'field', 'boolean'), output('修改意见', 'field')], { history: 4, draft: true })
const templates = {
  before: [brief,
    template('优化用户输入', '让用户的要求更清晰，不改变事实、意图和限制。', output('优化后的输入', 'user')),
    template('整理历史对话', '概括最近对话，保留约定、事实和待办。', output('摘要', 'history'), { user: false, history: 6 }),
    template('准备参考资料', '从所选材料中摘出可供后续步骤核对的事实。', output('参考资料', 'field'), { history: 4 }),
    template('自定义步骤', '根据输入整理本轮提示。', output('提示', 'tail'))],
  after: [polish, check, translate,
    template('生成附文', '提炼正文的要点，不引入新事实。', output('要点', 'display'), { raw: true }), emotion,
    template('提取信息', '提取回复中提到的关键词。', output('关键词', 'field', 'list'), { raw: true, user: false }),
    template('自定义步骤', '根据当前稿整理附加说明。', output('说明', 'display'), { draft: true })],
}
const node = (item: Pick<ProcessingNode, 'name' | 'step'>): ProcessingNode => ({ ...item, id: crypto.randomUUID(), enabled: true })
function review(detailed: boolean): ProcessingFlow {
  const first = node(brief), review = node(check), source = { $instance: review.id }
  if (detailed) review.step = { ...review.step, fields: [{ source: { $instance: first.id }, previous: false, key: '要求' }] }
  const final = node(template('定稿', '按修改意见修订当前稿，只交付完整正文。', output('定稿', 'draft'), {
    draft: true, condition: { source, key: '需修订', previous: false }, fields: [{ source, key: '修改意见', previous: false }],
  }))
  return { before: detailed ? [first] : [], after: [review, final] }
}
const flows = [
  { name: '回复润色', flow: { before: [], after: [node(polish)] } },
  { name: '双语回复', flow: { before: [], after: [node(translate)] } },
  { name: '审核与定稿', flow: review(false) }, { name: '精细创作', flow: review(true) },
  { name: '表情分析', flow: { before: [], after: [node(emotion)] } },
]

export const processingModule: ModuleDefinition<{ flow: ProcessingFlow }> = {
  moduleId: processingFlowId, name: '处理流程', version: '1.0.0', configVersion: 1, repeatable: false,
  defaultConfig: { flow: { before: [], after: [] } }, configSchema: z.strictObject({ flow: processingFlowSchema }), shareBindings: { flow: 'processor' },
  editor: { description: '在主模型应答前整理输入，应答后审核、润色或提取信息。每个运行的步骤会额外请求一次模型。', category: 'content', variables: [], hints: [],
    fields: [{ key: 'flow', label: '处理流程', kind: 'processor', templates, flows }] },
  publishContent: ({ flow }, scope) => flow.after.flatMap(({ id, enabled, name, step }) => step.outputs.filter(f => f.publish).map(field => {
    const meta = { step: { id, enabled }, key: field.key, label: `${name} · ${field.key}`, kind: field.type }
    const value = scope.publicField?.(id, field.key)
    const parsed = contentValueSchema.safeParse({ kind: field.type, value })
    return parsed.success ? { ...meta, ...parsed.data } : { ...meta, issue: value === undefined ? '当前回复版本尚未公开此字段' : '字段类型已改变' }
  })),
  contributeProcessor: ({ flow }, { content }) => flowNodes(flow).map(n => {
    if (!n.step.contentInputs?.length || !content) return n
    const labels = new Map(content.list().map(item => [contentRefKey(item.ref), item.label]))
    return { ...n, sources: n.step.contentInputs.map(ref => ({ label: labels.get(contentRefKey(ref)) ?? ref.key, result: content.read(ref, 'model') })) }
  }),
}
