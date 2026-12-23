import { savedModelReply, type CompiledContext, type Entity, type Session } from '../contracts/chat'
import type { RunBudget } from '../contracts/configuration'
import type { FrozenStep, ProcessingResume } from '../contracts/processing-resume'
import { configuredSteps, type FieldValue, type ProcessingDetail, type ProcessingSummary } from '../contracts/processing'
import type { ChatStore } from '../storage/chat-store'
import { ProcessingStore } from '../storage/processing-store'
import { requestFields } from '../pi/messages'
import { adoptedSteps, draftText, fieldId, hasDraft, projectFields, runStep, selectMaterial, summarize, usedBudget, type ProcessingIO, type Work } from './processing'
import type { PrepareModel } from './chat-dependencies'

export function previousFields(store: ProcessingStore, plan: FrozenStep[], compiled: CompiledContext, session: Session, entity: Entity) {
  const previous: Record<string, FieldValue> = {}
  const refs = plan.flatMap(p => [...p.step.fields, ...(p.step.condition ? [p.step.condition] : [])]).filter(f => f.previous)
  if (!refs.length) return previous
  const sources = new Set(entity.instances.flatMap(i => configuredSteps(i.config).map(n => n.id)))
  const requested = refs.filter(f => sources.has(f.source.$instance))
  if (!requested.length) return previous
  const effective = new Set(compiled.items.flatMap(i => i.source.kind === 'message' && !i.excluded ? [i.source.messageId] : []))
  for (const m of session.messages.toReversed()) {
    if (!savedModelReply(m) || !effective.has(m.id) || m.status !== 'complete' || (m.speaker?.id ?? entity.id) !== entity.id) continue
    const result = store.retained(m.runId)
    for (const ref of requested) { const id = fieldId(ref); if (!Object.hasOwn(previous, id) && Object.hasOwn(result, id)) previous[id] = result[id] }
    if (requested.every(ref => Object.hasOwn(previous, fieldId(ref)))) break
  }
  return previous
}
export async function processBefore(plan: FrozenStep[], compiled: CompiledContext, session: Session, userId: string | null, work: Work, io: ProcessingIO) {
  for (const p of plan.filter(p => p.stage === 'before')) {
    const material = selectMaterial(p.step, compiled, session, userId)
    const attempt = await runStep(p, work, material, '', io, (a, fields) => projectFields(compiled, p, material, a, fields))
    if (attempt.state === 'failed') return attempt
  }
}

export async function processAfter(steps: ProcessingResume['steps'], work: Work, io: ProcessingIO) {
  for (const { p, material } of steps) {
    const old = work.detail.attempts.findLast(a => a.instanceId === p.id)
    if (old?.state === 'done' || old?.state === 'skipped') continue
    const draft = draftText(work.detail, p.id)
    const attempt = await runStep(p, work, material, draft, io, (a, fields) => {
      const f = p.step.outputs.find(f => f.to === 'draft')
      if (f) a.changes.push({ label: '定稿正文', before: draft, after: String(fields[f.key]) })
    })
    // 下游当前稿必须来自成功的定稿步骤。补跑时从失败处继续，而不是采用基于旧稿的结果。
    if (attempt.state === 'failed' && hasDraft(p)) break
  }
  return adoptedSteps(work.detail).filter(a => a.stage === 'after' && a.state === 'failed')
}

export class ProcessingTurn {
  readonly io: ProcessingIO
  readonly data: ProcessingStore
  constructor(readonly store: ChatStore, readonly runId: string, readonly hold: boolean, readonly work: Work, prepare: PrepareModel, signal: AbortSignal, sessionId: string, budget: RunBudget | undefined, readonly notify: (detailOnly: boolean) => void) {
    this.data = new ProcessingStore(store.db)
    this.io = { prepare, signal, sessionId, budget, startedAt: performance.now(), usage: { requests: 0, calls: 0, milliseconds: 0 }, changed: () => this.save(), snapshot: (payload, a) => {
      const n = this.data.nextRequest(runId), body = JSON.parse(requestFields(payload)) as Record<string, unknown>
      store.snapshot(runId, n, JSON.stringify(body, null, 2), [{ id: a.instanceId, kind: 'system', title: a.name, origin: `${a.stage === 'before' ? '发送前处理' : '应答后处理'} · ${a.profile}`, locations: Object.keys(body).filter(k => ['messages','input','system','systemInstruction','contents'].includes(k)).map(k => ({ path: [k] })) }]); return n
    } }
  }
  get detail() { return this.work.detail }
  get usage() { return usedBudget(this.io) }
  recordMainRequest(sequence: number) {
    this.detail.mainRequests.push(sequence)
    this.persist()
    // 首次请求前可能还写入了宏变量。工具循环内的后续请求只改变展开后的处理详情。
    this.notify(this.detail.mainRequests.length > 1)
  }
  save(recovery?: ProcessingSummary['recovery'], issue?: string) {
    this.persist(recovery, issue)
    this.notify(false)
  }
  /** 事务内只持久化。由调用方在整次提交成功后通知工作区。 */
  persist(recovery?: ProcessingSummary['recovery'], issue?: string) {
    const summary = summarize(this.detail, this.hold)
    if (recovery) summary.recovery = recovery
    if (issue) summary.issue = issue
    this.data.save(this.runId, summary, this.detail)
  }
  async before(plan: FrozenStep[], compiled: CompiledContext, session: Session, userId: string | null) {
    const failure = await processBefore(plan, compiled, session, userId, this.work, this.io)
    if (failure) throw new Error(`输入准备失败，主模型尚未收到请求。「${failure.name}」：${failure.note}`)
  }
  after(steps: ProcessingResume['steps']) {
    return processAfter(steps, this.work, this.io)
  }
  finalize(raw = false) {
    if (raw) this.detail.adoptedRaw = true
    this.detail.final = draftText(this.detail)
    return this.detail.final
  }
}
export function splitAfter(steps: ProcessingResume['steps'], trigger: Work['trigger']) {
  const boundary = steps.findLastIndex(({ p }) => hasDraft(p) && p.step.triggers.includes(trigger)) + 1
  return { drafting: steps.slice(0, boundary), extras: steps.slice(boundary) }
}
export const holdsDraft = (plan: FrozenStep[], trigger: Work['trigger']) => plan.some(p => hasDraft(p) && p.step.triggers.includes(trigger))
export const emptyDetail = (): ProcessingDetail => ({ attempts: [], mainRequests: [] })
