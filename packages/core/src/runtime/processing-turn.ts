import type { CompiledContext, Entity, RunIntent, Session } from '../contracts/chat'
import type { GlobalConnection, RunBudget } from '../contracts/configuration'
import type { ModelSettings } from '../contracts/model'
import type { FieldValue, ProcessingDetail, ProcessingSummary } from '../contracts/processing'
import type { ChatStore } from '../storage/chat-store'
import { ProcessingStore } from '../storage/processing-store'
import { requestFields } from '../pi/messages'
import { adoptedSteps, draftText, fieldId, hasDraft, projectFields, runStep, selectMaterial, summarize, usedBudget, type FrozenStep, type ProcessingIO, type StepMaterial, type Work } from './processing'
import type { StatusFrame } from './status-panel'
import type { DeclaredPanelAction } from '../contracts/status-panel'
import type { PrepareModel } from './runs'

export interface ProcessingResume {
  steps: { p: FrozenStep; material: StepMaterial }[]; previous: Record<string, FieldValue>; trigger: RunIntent['type']; version: number;
  panel?: Omit<StatusFrame, 'scope'>; statusUser: string | null; allowTools: boolean; mainModel: ModelSettings; mainConnection: GlobalConnection
  replyActions?: DeclaredPanelAction[]
}
export function previousFields(store: ProcessingStore, plan: FrozenStep[], compiled: CompiledContext, session: Session, entity: Entity) {
  const previous: Record<string, FieldValue> = {}
  const requested = plan.flatMap(p => [...p.step.fields, ...(p.step.condition ? [p.step.condition] : [])]).filter(f => f.previous && entity.instances.some(i => i.instanceId === f.source.$instance))
  if (!requested.length) return previous
  const effective = new Set(compiled.items.flatMap(i => i.source.kind === 'message' && !i.excluded ? [i.source.messageId] : []))
  for (const m of session.messages.toReversed()) {
    if (!m.runId || !effective.has(m.id) || m.author !== 'model' || m.status !== 'complete' || (m.speaker?.id ?? entity.id) !== entity.id) continue
    const result = store.retained(m.runId)
    for (const ref of requested) { const id = fieldId(ref); if (!Object.hasOwn(previous, id) && Object.hasOwn(result, id)) previous[id] = result[id] }
    if (requested.every(ref => Object.hasOwn(previous, fieldId(ref)))) break
  }
  return previous
}
export class ProcessingTurn {
  readonly io: ProcessingIO
  readonly data: ProcessingStore
  constructor(readonly store: ChatStore, readonly runId: string, readonly hold: boolean, readonly work: Work, prepare: PrepareModel, signal: AbortSignal, sessionId: string, budget: RunBudget | undefined, readonly notify: () => void) {
    this.data = new ProcessingStore(store.db)
    this.io = { prepare, signal, sessionId, budget, startedAt: performance.now(), usage: { requests: 0, calls: 0, milliseconds: 0 }, changed: () => this.save(), snapshot: (payload, a) => {
      const n = this.data.nextRequest(runId), body = JSON.parse(requestFields(payload)) as Record<string, unknown>
      store.snapshot(runId, n, JSON.stringify(body, null, 2), [{ id: a.instanceId, kind: 'system', title: a.name, origin: `${a.stage === 'before' ? '发送前处理' : '应答后处理'} · ${a.profile}`, locations: Object.keys(body).filter(k => ['messages','input','system','systemInstruction','contents'].includes(k)).map(k => ({ path: [k] })) }]); return n
    } }
  }
  get detail() { return this.work.detail }
  get usage() { return usedBudget(this.io) }
  save(recovery?: ProcessingSummary['recovery'], issue?: string) {
    const summary = summarize(this.detail, this.hold)
    if (recovery) summary.recovery = recovery
    if (issue) summary.issue = issue
    this.data.save(this.runId, summary, this.detail); this.notify()
  }
  async before(plan: FrozenStep[], compiled: CompiledContext, session: Session, userId: string | null) {
    for (const p of plan.filter(p => p.stage === 'before')) {
      const material = selectMaterial(p.step, compiled, session, userId)
      const a = await runStep(p, this.work, material, '', this.io, (a, fields) => projectFields(compiled, p, material, a, fields))
      if (a.state === 'failed') throw new Error(`输入准备失败，主模型尚未收到请求。「${p.name}」：${a.note}`)
    }
  }
  async after(steps: ProcessingResume['steps']) {
    for (const { p, material } of steps) {
      const old = this.detail.attempts.findLast(a => a.instanceId === p.id)
      if (old?.state === 'done' || old?.state === 'skipped') continue
      const draft = draftText(this.detail, p.id)
      const attempt = await runStep(p, this.work, material, draft, this.io, (a, fields) => {
        const f = p.step.outputs.find(f => f.to === 'draft'); if (f) a.changes.push({ label: '定稿正文', before: draft, after: String(fields[f.key]) })
      })
      // 下游当前稿必须来自成功的定稿步骤。补跑时从失败处继续，而不是采用基于旧稿的结果。
      if (attempt.state === 'failed' && hasDraft(p)) break
    }
    return adoptedSteps(this.detail).filter(a => a.stage === 'after' && a.state === 'failed')
  }
  finalize(raw = false) {
    if (raw) this.detail.adoptedRaw = true
    this.detail.final = draftText(this.detail)
    return this.detail.final
  }
}
export function splitAfter(steps: ProcessingResume['steps'], trigger: RunIntent['type']) {
  const boundary = steps.findLastIndex(({ p }) => hasDraft(p) && p.step.triggers.includes(trigger)) + 1
  return { drafting: steps.slice(0, boundary), extras: steps.slice(boundary) }
}
export const holdsDraft = (plan: FrozenStep[], trigger: RunIntent['type']) => plan.some(p => hasDraft(p) && p.step.triggers.includes(trigger))
export const emptyDetail = (): ProcessingDetail => ({ attempts: [], mainRequests: [] })
