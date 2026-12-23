import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { destinations, flowNodes, processingFlowSchema, type FieldRef, type Output, type ProcessingFlow, type ProcessingNode, type ProcessingStage, type ProcessingStep } from '@chatsupi/core/processing'

export interface ProcessorPeer { id: string; name: string; enabled: boolean; stage?: ProcessingStage; outputs?: Output[]; material: boolean }
export const triggers = { send: '发送', generate: '直接生成', regenerate: '重新生成', continue: '续写', retry: '重试' }
export type Trigger = keyof typeof triggers
export const refId = (ref: FieldRef) => JSON.stringify([ref.source.$instance, ref.key, ref.previous])
export const refLabel = (ref: FieldRef, peers: ProcessorPeer[]) => `${ref.previous ? '上次 · ' : ''}${peers.find(p => p.id === ref.source.$instance)?.name ?? '来源已移除'} / ${ref.key}`

export function selectedInputs(step: ProcessingStep, peers: ProcessorPeer[]) {
  const selected: { label: string; remove?: () => Partial<ProcessingStep> }[] = []
  if (step.user) selected.push({ label: '用户原话', remove: () => ({ user: false }) })
  if (step.history) selected.push({ label: `最近 ${step.history} 条`, remove: () => ({ history: 0 }) })
  if (step.raw) selected.push({ label: '模型原答', remove: () => ({ raw: false }) })
  if (step.draft) selected.push({ label: '当前稿', remove: () => ({ draft: false }) })
  step.fields.forEach(f => selected.push({ label: refLabel(f, peers), remove: () => ({ fields: step.fields.filter(item => item !== f) }) }))
  step.modules.forEach(m => selected.push({ label: peers.find(p => p.id === m.$instance)?.name ?? '已移除的模块', remove: () => ({ modules: step.modules.filter(item => item !== m) }) }))
  const content = step.contentInputs ?? []
  content.forEach(r => {
    const ref = r.source
    const source = ref === 'entity' ? '实体' : '$instance' in ref ? peers.find(p => p.id === ref.$instance)?.name : undefined
    selected.push({ label: `${source ?? '来源不可用'} / ${r.key}`, remove: () => ({ contentInputs: content.filter(item => item !== r) }) })
  })
  if (step.privateText) selected.push({ label: '专用资料' })
  return selected
}

export function previewFlow(flow: ProcessingFlow, trigger: Trigger, answers: Record<string, boolean>) {
  const skipped = new Map<string, string>()
  const active = flowNodes(flow).filter(({ id, enabled, step }) => {
    const ref = step.condition
    const reason = !enabled ? '已停用' : !step.triggers.includes(trigger) ? `${triggers[trigger]}时跳过`
      : trigger !== 'send' && trigger !== 'retry' && step.outputs.some(o => o.to === 'user') ? '没有可替换的本次输入，模拟跳过'
      : ref && !ref.previous && skipped.has(ref.source.$instance) ? '条件来源未运行，模拟跳过'
      : ref && answers[refId(ref)] === false ? '模拟跳过' : ''
    if (reason) skipped.set(id, reason)
    return !reason
  })
  return { skipped, active }
}

export type FlowIssue = { id?: string; section?: 'name' | 'instruction' | 'inputs' | 'advanced' | 'condition' | 'model' | 'enable'; message: string; blocking: boolean }
export function budgetWarning(active: ReturnType<typeof flowNodes>, limit?: number): FlowIssue | undefined {
  if (limit === undefined || active.length + 1 <= limit) return
  const before = active.filter(n => n.stage === 'before').length
  const target = active[limit < before ? limit : limit - 1]
  const atRisk = before === limit ? '主模型应答' : `「${target.name}」`
  const message = `主模型按 1 次计算，流程最多需要 ${active.length + 1} 次请求，可能超过上限 ${limit} 次，${atRisk}可能无法执行。可停用部分步骤，或在全局设置 → 应用 → 运行预算中调整上限。`
  return { id: target.id, message, section: 'enable', blocking: false }
}

export function inspectFlow(flow: ProcessingFlow, modules: ProcessorPeer[], models: GlobalConfiguration['models']) {
  const nodes = flowNodes(flow)
  const peers = [...modules, ...nodes.map(n => ({ id: n.id, name: n.name, stage: n.stage, enabled: n.enabled, material: false, outputs: n.step.outputs }))]
  const issues: FlowIssue[] = []
  const consumers = new Map<string, { name: string; key: string; condition: boolean }[]>()
  for (const { step, name } of nodes) {
    const register = (id: string, key: string, condition = false) => {
      const links = consumers.get(id) ?? []
      links.push({ name, key, condition })
      consumers.set(id, links)
    }
    if (step.condition) register(step.condition.source.$instance, step.condition.key, true)
    for (const f of step.fields) register(f.source.$instance, f.key)
    for (const { source, key } of step.contentInputs ?? []) {
      if (typeof source === 'object' && '$instance' in source) register(source.$instance, key)
    }
  }
  const uses = (id: string, key?: string) => (consumers.get(id) ?? []).filter(link => key === undefined || key === link.key)
  const linked = (id: string, key?: string) => [...new Set(uses(id, key).map(u => u.condition ? `${u.name}的运行条件` : u.name))]
  for (const issue of processingFlowSchema.safeParse(flow).error?.issues ?? []) {
    const [stage, index, property, field] = issue.path
    const node = (stage === 'before' || stage === 'after') && typeof index === 'number' ? flow[stage][index] : undefined
    const message = field === 'triggers' ? '请至少选择一种适用操作' : field === 'outputs' && issue.path.at(-1) === 'key' ? '请检查输出字段名（1 到 80 个字符）' : issue.message
    const section = property === 'name' ? 'name' : field === 'instruction' ? 'instruction' : field === 'history' ? 'inputs' : 'advanced'
    issues.push({ id: node?.id, message, blocking: true, section })
  }
  for (const [index, node] of nodes.entries()) {
    const { step, id, enabled } = node
    const report = (message: string, section: FlowIssue['section'], blocking = enabled, target = id) => {
      if (!issues.some(i => i.message === message && i.id === target && i.blocking === blocking)) issues.push({ id: target, message, blocking, section })
    }
    for (const ref of [...step.fields, ...(step.condition ? [step.condition] : [])]) {
      const position = nodes.findIndex(n => n.id === ref.source.$instance), source = nodes[position]
      const result = source?.step.outputs.find(o => o.key === ref.key)
      const condition = ref === step.condition, label = refLabel(ref, peers)
      const section = condition ? 'condition' : 'inputs'
      if (!result || ref.previous && !result.retain || condition && result.type !== 'boolean') {
        report(`「${label}」不可用，请重新选择${condition ? '是 / 否条件' : '参考内容'}`, section)
      } else if (!ref.previous && position >= index) {
        report(source.stage === node.stage && position > index ? `请将「${source.name}」移到这一步前面` : `「${label}」在这一步之后才产生，请重新选择`, section)
      } else if (!ref.previous && !source.enabled && enabled) {
        report(`「${node.name}」依赖此步，但来源已停用`, 'enable', true, source.id)
      } else if (enabled && !ref.previous && !step.triggers.some(t => source.step.triggers.includes(t))) {
        report(`与「${source.name}」没有共同的适用操作，${condition ? '此步会跳过' : '无法取得本轮材料'}`, 'advanced', false)
      }
    }
    if (step.model && !models.some(m => m.id === step.model)) report('处理模型已移除，请重新选择', 'model')
    if (step.modules.some(m => !peers.some(p => p.id === m.$instance && p.material))) report('模块资料已移除，请重新选择', 'inputs')
    for (const { source, key } of step.contentInputs ?? []) {
      if (typeof source !== 'object' || !('$instance' in source)) continue
      const provider = peers.find(p => p.id === source.$instance)
      if (!provider || provider.stage && !provider.outputs?.some(o => o.key === key && o.publish)) report(`公开内容「${key}」已移除，请重新选择`, 'inputs')
      else if (!provider.enabled) report(`公开内容「${key}」的来源已停用`, 'inputs', false)
    }
    if (!enabled) continue
    const unused = step.outputs.filter(o => o.to === 'field' && !o.publish && !o.retain && !uses(id, o.key).length)
    if (unused.length) report(`「${unused.map(o => o.key).join('、')}」仅保留在记录中，没有步骤引用`, 'advanced', false)
    if (step.raw && !step.draft && step.outputs.some(o => o.to === 'draft')) {
      const prior = nodes.slice(0, index).findLast(n => n.enabled && n.step.outputs.some(o => o.to === 'draft') && n.step.triggers.some(t => step.triggers.includes(t)))
      if (prior) report(`只读模型原答可能覆盖「${prior.name}」的修订。要接着改，请选择当前稿`, 'inputs', false)
    }
  }
  function outcome(node: ProcessingNode) {
    const targets = new Set<string>(), secondary = new Set<string>()
    for (const o of node.step.outputs) {
      if (o.to !== 'field') targets.add(o.to === 'display' ? `附上${o.key}` : destinations[o.to])
      const links = uses(node.id, o.key)
      for (const link of links) if (link.condition) targets.add(`决定是否执行「${link.name}」`)
      if (o.publish) targets.add('公开给其他模块')
      if (o.to === 'field' && links.some(l => !l.condition)) secondary.add('提供参考材料')
      if (o.retain) secondary.add('留供以后回合引用')
    }
    const results = [...targets, ...secondary]
    return results.slice(0, 2).join('、') + (results.length > 2 ? '等' : '') || '仅本步记录'
  }
  return { issues, linked, outcome, nodes, peers }
}
