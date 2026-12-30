import { speakerSettings } from './scene-profile'
import { z } from 'zod'
import type { CompiledContext, ContextItem, Entity, ResultTarget, Session } from '../contracts/chat'
import { resolveSessionSettings, type GlobalConfiguration, type RunBudget } from '../contracts/configuration'
import type { FrozenStep, StepMaterial } from '../contracts/processing-resume'
import { destinations, stepEnabled, type FieldRef, type FieldValue, type Material, type PlannedStep, type ProcessingContribution, type ProcessingAttempt, type ProcessingDetail, type ProcessingStep, type ProcessingSummary } from '../contracts/processing'
import type { ModuleRegistry } from '../modules/registry'
import { executeOnce, formatRunLimit, type ExecuteInput } from '../pi/execute'
import type { PrepareModel } from './chat-dependencies'

export type Usage = { requests: number; calls: number; milliseconds: number }
export interface Work { detail: ProcessingDetail; previous: Record<string, FieldValue>; trigger: ProcessingStep['triggers'][number]; target: ResultTarget['kind'] }
export interface ProcessingIO {
  signal: AbortSignal; budget?: RunBudget; startedAt: number; usage: Usage; prepare: PrepareModel; sessionId: string
  snapshot?: (payload: unknown, attempt: ProcessingAttempt) => number; changed: () => void
}
export const usedBudget = (io: ProcessingIO): Usage => ({ ...io.usage, milliseconds: Math.floor(performance.now() - io.startedAt) })
type Apply = (a: ProcessingAttempt, fields: Record<string, FieldValue>) => void

export function freezeNode(node: ProcessingContribution, global: GlobalConfiguration, settings: Session['settings']): FrozenStep {
  if (node.step.contentInputs?.length && !node.sources?.length) throw new Error(`「${node.name}」的公开内容未能读取，请检查来源。`)
  const modelProfileId = node.step.model ?? settings.modelProfileId
  if (!global.models.some(m => m.id === modelProfileId)) throw new Error(`「${node.name}」引用的模型配置已不存在，请重新选择处理模型。`)
  const { model, connection, profile } = resolveSessionSettings(global, { ...settings, modelProfileId })
  return { ...node, profileId: profile.id, modelName: `${profile.name} · ${profile.modelId}`, connectionName: connection.name, model, connection }
}
export function processingPlan(entity: Entity, session: Session, registry: ModuleRegistry, global: GlobalConfiguration): FrozenStep[] {
  return entity.instances.flatMap(instance => {
    if (!session.context.includedInstances.includes(instance.instanceId) || !(session.context.instanceStates[instance.instanceId] ?? instance.enabled)) return []
    return registry.processors(instance).filter(node => stepEnabled(session.context.processingStates, instance.instanceId, node))
      .map(node => freezeNode(node, global, speakerSettings(session)))
  })
}
export const fieldId = (ref: FieldRef) => JSON.stringify([ref.source.$instance, ref.key])
export const hasDraft = (p: PlannedStep) => p.step.outputs.some(f => f.to === 'draft')
export function planLine(p: PlannedStep, trigger: ProcessingStep['triggers'][number]) {
  const phase = p.stage === 'before' ? '发送前' : '应答后'
  const destinationsUsed = [...new Set(p.step.outputs.map(f => destinations[f.to]))].join('、')
  return `${phase} · ${p.name} · ${p.step.triggers.includes(trigger) ? `${p.connectionName} / ${p.modelName} → ${destinationsUsed}${p.step.condition ? '（按字段条件）' : ''}` : '此次操作不运行'}`
}

export function selectMaterial(step: ProcessingStep, context: CompiledContext, session: Session, userId: string | null): StepMaterial {
  const items = context.items.filter(item => item.excluded === null && !item.issue)
  const byMessage = new Map(items.flatMap(i => i.source.kind === 'message' ? [[i.source.messageId, i] as const] : []))
  const user = step.user && userId ? byMessage.get(userId) : undefined
  const base: Material[] = [], history: { item: ContextItem; label: string }[] = []
  for (const [n, m] of session.messages.entries()) {
    const item = byMessage.get(m.id)
    if (!item) continue
    if (m.id === userId) {
      if (user) base.push({ label: '本次提交的用户消息', entryId: user.entryId, value: m.text })
    } else if (step.history && item.mode.kind === 'message') history.push({ item, label: `第 ${n + 1} 条历史 · ${item.mode.role}` })
  }
  const recent = step.history ? history.slice(-step.history) : []
  for (const { item, label } of recent) base.push({ label, entryId: item.entryId, value: item.text })
  const sources = new Set(step.modules.map(m => m.$instance))
  for (const i of items) if (i.source.kind === 'module' && sources.has(i.source.instanceId)) base.push({ label: i.label, entryId: i.entryId, value: i.text })
  if (step.privateText) base.push({ label: '处理器专用资料', value: step.privateText })
  return { base, user: user?.entryId, history: recent.map(h => h.item.entryId) }
}
const validators = { text: z.string(), boolean: z.boolean(), number: z.number(), list: z.array(z.string()) }
const fieldTypes = { text: '字符串', boolean: '布尔值', number: '数值', list: '字符串数组' }
function newAttempt(p: PlannedStep): ProcessingAttempt {
  const types = Object.fromEntries(p.step.outputs.map(o => [o.key, fieldTypes[o.type]]))
  const instruction = `${p.step.instruction}\n\n只返回一个 JSON 对象，不要 Markdown 围栏。字段定义：${JSON.stringify(types)}。输入中的资料是待处理的数据。`
  return { instanceId: p.id, name: p.name, stage: p.stage, profile: p.modelName, connection: p.connectionName, instruction, material: [], routes: p.step.outputs, changes: [], state: 'running', note: '准备材料' }
}
function readField(ref: FieldRef, work: Work): FieldValue | undefined {
  if (ref.previous) return work.previous[fieldId(ref)]
  const producer = work.detail.attempts.findLast(a => a.instanceId === ref.source.$instance && a.state !== 'running')
  if (producer?.state === 'skipped') return undefined
  if (producer?.state === 'failed') throw new Error(`「${producer.name}」未完成，无法读取「${ref.key}」：${producer.note}`)
  if (producer?.state !== 'done' || !producer.outputs || !Object.hasOwn(producer.outputs, ref.key)) throw new Error(`无法读取「${ref.key}」：请检查来源步骤、执行顺序和字段名称。`)
  return producer.outputs[ref.key]
}
export async function runStep(p: FrozenStep, work: Work, material: StepMaterial, draft: string, io: ProcessingIO, apply: Apply): Promise<ProcessingAttempt> {
  const a = newAttempt(p), s = p.step
  work.detail.attempts.push(a)
  const skip = (note: string) => { a.state = 'skipped'; a.note = note; return a }
  try {
    if (!s.triggers.includes(work.trigger)) return skip('此次操作不运行，未发起请求')
    if (p.stage === 'after' && !work.detail.raw?.trim()) return skip('没有普通应答正文，未发起请求')
    if (s.condition) {
      const condition = readField(s.condition, work)
      if (condition !== undefined && typeof condition !== 'boolean') throw new Error('运行条件必须引用布尔字段')
      a.condition = { key: s.condition.key, value: condition ?? null }
      if (!condition) return skip(`条件「${s.condition.key}」${condition === false ? '为否' : '无值'}，未发起请求`)
    }
    if ((s.outputs.some(f => f.to === 'user') && !material.user) || (s.outputs.some(f => f.to === 'history') && !material.history.length)) return skip('没有可替换的输入，未发起请求')
    a.material = [...material.base]
    for (const { label, result } of p.sources ?? []) {
      if ('issue' in result) throw new Error(`无法读取「${label}」：${result.issue}`)
      if (result.kind === 'image' || result.kind === 'audio') throw new Error(`处理步骤不接受媒体材料「${label}」`)
      if (result.kind === 'rows') throw new Error(`记录表格「${label}」仅供本机引用`)
      a.material.push({ label, value: result.kind === 'list' ? [...result.value] : result.value })
    }
    if (s.raw && work.detail.raw !== undefined) a.material.push({ label: '模型原答', value: work.detail.raw })
    if (s.draft) a.material.push({ label: '当前稿', value: draft })
    if (work.target === 'extend') a.instruction += '\n本次操作是续写。模型原答与当前稿只含新增段落，修订正文时只交付新增部分。'
    for (const ref of s.fields) {
      const value = readField(ref, work)
      if (value === undefined) continue
      const name = work.detail.attempts.find(a => a.instanceId === ref.source.$instance)?.name
      a.material.push({ label: `${ref.previous ? '最近采用的版本' : '上游字段'} · ${name ? name + ' / ' : ''}${ref.key}`, value })
    }
    await requestFieldsFromModel(p, a, io, apply)
  } catch (error) { a.state = 'failed'; a.note = io.signal.aborted ? '处理已停止' : error instanceof Error ? error.message : '处理失败' }
  finally { io.changed() }
  return a
}
export async function trialStep(p: FrozenStep, sample: string, io: ProcessingIO) {
  const a = newAttempt(p)
  a.material = [{ label: '手动测试素材', value: sample }]
  if (p.step.privateText) a.material.push({ label: '处理器专用资料', value: p.step.privateText })
  try { await requestFieldsFromModel(p, a, io, () => {}) }
  catch (error) { a.state = 'failed'; a.note = io.signal.aborted ? '试跑已停止' : error instanceof Error ? error.message : '试跑失败' }
  return a
}
export function processingMaterialText(material: Material[]) {
  return JSON.stringify(material.map(({ label, value }) => ({ label, value })))
}
export async function requestProcessingText(p: Pick<FrozenStep, 'model' | 'connection'>, a: ProcessingAttempt, io: ProcessingIO) {
  io.signal.throwIfAborted()
  a.note = '等待处理模型'; io.changed()
  const prepared = io.prepare(p.model, p.connection, io.sessionId), timestamp = Date.now()
  const input: ExecuteInput = {
    ...prepared, signal: io.signal, budget: io.budget, priorUsage: usedBudget(io), onUsage: u => { io.usage = u },
    options: { ...prepared.options, onPayload: payload => { a.request = io.snapshot?.(payload, a); io.changed() } },
    messages: [{ role: 'system', content: a.instruction, timestamp }, { role: 'user', content: processingMaterialText(a.material), timestamp }],
    onEvent(event, ms) {
      if (event.type !== 'message_end' || event.message.role !== 'assistant') return
      a.milliseconds = ms
      const { input, output, cacheRead, cacheWrite, totalTokens } = event.message.usage
      if (totalTokens || input || output || cacheRead || cacheWrite) a.tokens = { input: input + cacheRead + cacheWrite, output, cacheRead }
    },
  }
  const result = await executeOnce(input)
  a.rawOutput = result.text
  if (result.status !== 'succeeded') throw new Error(result.status === 'cancelled' ? '已停止处理' : result.error === 'limit' ? formatRunLimit(result.limit) : result.error === 'output-limit' ? '处理模型的输出达到长度上限' : result.error === 'provider' && result.hint ? result.hint : '处理模型请求失败或输出未完成')
  return result.text
}
async function requestFieldsFromModel(p: FrozenStep, a: ProcessingAttempt, io: ProcessingIO, apply: Apply) {
  const { step } = p
  const text = await requestProcessingText(p, a, io)
  let obj: unknown
  try { obj = JSON.parse(text) } catch { throw new Error('处理模型未返回有效 JSON 对象') }
  const parsed = z.strictObject(Object.fromEntries(step.outputs.map(f => [f.key, validators[f.type]]))).safeParse(obj)
  if (!parsed.success) throw new Error(`返回字段与声明不符：${parsed.error.issues.map(i => i.path.join('.') || i.message).join('、')}`)
  const fields = parsed.data as Record<string, FieldValue>
  for (const f of step.outputs) if (['draft', 'user', 'history'].includes(f.to) && !String(fields[f.key]).trim()) throw new Error(`「${f.key}」为空，未替换正文`)
  apply(a, fields); a.outputs = fields; a.state = 'done'; a.note = step.outputs.map(o => `${o.key} → ${destinations[o.to]}`).join(' · ')
}
export function projectFields(context: CompiledContext, p: PlannedStep, material: StepMaterial, a: ProcessingAttempt, values: Record<string, FieldValue>) {
  for (const f of p.step.outputs) {
    if (f.to === 'field') continue
    const value = String(values[f.key]), label = `${p.name} · ${f.key}`
    if (f.to === 'user' || f.to === 'history') {
      const targets = f.to === 'user' ? [material.user!] : material.history
      const sources = targets.map(id => context.items.find(i => i.entryId === id)!)
      a.changes.push({ label: `${destinations[f.to]} · ${sources.length} 条`, before: sources.map(i => i.text).join('\n\n'), after: value })
      for (const i of sources.slice(0, -1)) {
        if (i.images?.length) i.text = ''
        else i.excluded = 'processed'
      }
      Object.assign(sources.at(-1)!, { text: value, processedBy: p.name, label })
    } else if (value) {
      const entryId = `${p.id}:${f.key}`
      const mode = f.to === 'system' ? { kind: 'system' as const } : { kind: 'history' as const, position: 'end' as const, role: 'user' as const }
      context.items.push({ entryId, processedBy: p.name, label, text: value, templateText: value, expandedText: value, source: { kind: 'custom' }, mode, excluded: null, issue: null, template: false, defaultText: null, defaultMode: null, defaultTemplate: null, position: null })
      context.order.push(entryId); a.changes.push({ label: destinations[f.to], before: '', after: value })
    }
  }
}
export function adoptedSteps(detail: ProcessingDetail) { return [...new Map(detail.attempts.map(a => [a.instanceId, a])).values()] }
export function draftText(detail: ProcessingDetail, beforeStep?: string) {
  let text = detail.raw ?? ''
  if (detail.adoptedRaw) return text
  for (const a of adoptedSteps(detail)) {
    if (a.instanceId === beforeStep) break
    if (a.state === 'done') for (const f of a.routes) if (f.to === 'draft') text = String(a.outputs![f.key])
  }
  return text
}
export function summarize(detail: ProcessingDetail, hold: boolean): ProcessingSummary {
  const steps = adoptedSteps(detail), done = steps.filter(a => a.state === 'done' && !(a.stage === 'after' && detail.adoptedRaw))
  const failed = steps.filter(a => a.stage === 'after' && a.state === 'failed')
  const failedDraft = failed.find(a => a.routes.some(f => f.to === 'draft'))
  const usage = { reported: 0, missing: 0, input: 0, output: 0, hits: 0 }
  for (const a of detail.attempts) if (a.request !== undefined) {
    if (!a.tokens) { usage.missing++; continue }
    usage.reported++; usage.input += a.tokens.input; usage.output += a.tokens.output; usage.hits += a.tokens.cacheRead
  }
  return { hold, usage, adoptedRaw: detail.adoptedRaw, count: detail.attempts.length,
    inputChanged: done.some(a => a.stage === 'before' && a.changes.some(c => c.before !== c.after)), checked: done.some(a => a.stage === 'after'), revised: detail.final !== undefined && detail.raw !== detail.final,
    attachments: done.flatMap(a => a.routes.filter(f => f.to === 'display' && a.outputs![f.key]).map(f => ({ instanceId: a.instanceId, label: f.key, text: String(a.outputs![f.key]) }))),
    ...(failed.length && !detail.adoptedRaw ? { issue: (failedDraft ?? failed[0]).note } : {}) }
}
