import { createHash, randomUUID } from 'node:crypto'
import type { ToolApprovalCommand } from '../contracts/chat'
import type { GlobalConnection } from '../contracts/configuration'
import type { ToolApprovalOption, ToolCallRecord, ToolGrant, ToolInfo } from '../contracts/tools'
import type { ToolPolicy } from '../modules/registry'
import type { ToolStore } from '../storage/tool-store'

const digest = (fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
export function toolConnectionKey(connection: GlobalConnection): string {
  return digest([connection.id, connection.kind, connection.baseUrl, connection.vertex, connection.proxyUrl, connection.authMode])
}
export interface PermissionContext {
  actorId: string
  actor: string
  direct: boolean
  autoApproveAllTools: boolean
  modelAcceptsImages?: boolean
  connection: string
  connectionKey: string
}
export type ApprovalDecision = { allow: true; choice?: string } | { allow: false; reason?: string }
type Candidate = { key: string; scope: string; option: ToolApprovalOption }
interface Pending { call: ToolCallRecord; candidates: Candidate[]; resolve: (decision: ApprovalDecision) => void }
const prefixes = { run: '本轮允许', session: '本会话允许', entity: '跨会话允许' }

/** 每次运行独占临时规则和待审批请求。持久授权每次调用都重新查询，撤销后不再复用。 */
export class ToolPermissions {
  private readonly temporary = new Map<string, ToolGrant>()
  private readonly pending = new Map<string, Pending>()
  constructor(private readonly store: ToolStore, private readonly sessionId: string, private readonly context: PermissionContext,
    private readonly save: (call: ToolCallRecord, grant?: ToolGrant) => void, private readonly notify: (callId: string, pending: boolean, approvalId: string) => void) {}

  activity(signal: AbortSignal) {
    return { awaitingApproval: this.pending.size > 0, hasRunGrant: !signal.aborted && this.rules.some(rule => rule.effect === 'allow') }
  }
  get rules() { return [...this.temporary.values()] }
  revoke(id: string) { return this.temporary.delete(id) }
  blocked(call: ToolCallRecord, info: ToolInfo): boolean {
    const grant = this.rules.find(g => g.effect === 'deny' && g.toolKey === info.key)
    if (!grant) return false
    call.authorization = { source: 'blocked', grant }
    return true
  }
  private candidates(info: ToolInfo, policy: ToolPolicy, targetId?: string): Candidate[] {
    const { actorId, connectionKey, direct } = this.context
    const choices = new Set<string>()
    return policy.rules.flatMap(rule => rule.durations.flatMap(duration => {
      if (duration === 'entity' && !direct) return []
      const choice = `${duration}:${rule.range}`
      if (choices.has(choice)) throw new Error('工具声明的授权选项重复')
      choices.add(choice)
      // 只有模块显式声明的跨会话全范围授权可跨目标复用。
      const target = duration === 'entity' && rule.range === 'all' ? null : targetId
      const key = digest([actorId, connectionKey, info.key, target, duration, rule.range, rule.identity])
      return [{ key, scope: rule.scope, option: { range: rule.range, duration, label: rule.label ?? `${prefixes[duration]}${rule.action ?? rule.scope}`,
        notice: rule.notice, confirmLabel: rule.confirmLabel } }]
    }))
  }
  async authorize(call: ToolCallRecord, info: ToolInfo, policy: ToolPolicy | 'automatic', targetId?: string, signal?: AbortSignal): Promise<ApprovalDecision> {
    // 需要本人逐次确认的修改不复用授权，也不交给实验性自动批准。
    if (call.changePreview?.kind === 'configuration' && call.changePreview.confirmOnce !== undefined) {
      return this.waitForDecision(call, signal, [], call.changePreview.confirmOnce)
    }
    if (policy === 'automatic') {
      call.authorization = { source: 'automatic' }
      return { allow: true }
    }
    if (policy.confirmOnce) return this.waitForDecision(call, signal, [], policy.onceLabel, policy.notice, policy.preview)
    const candidates = this.candidates(info, policy, targetId)
    for (const { key, option } of candidates) {
      const grant = option.duration === 'run' ? this.rules.find(g => g.key === key)
        : this.store.findGrant(this.sessionId, key, option.duration === 'entity' ? this.context.actorId : undefined)
      if (grant?.effect === 'allow') {
        call.authorization = { source: 'reused', grant }
        return { allow: true }
      }
    }
    return this.requestApproval(call, signal, candidates, policy)
  }
  requestApproval(call: ToolCallRecord, signal?: AbortSignal, candidates: Candidate[] = [], policy?: ToolPolicy): Promise<ApprovalDecision> {
    const { autoApproveAllTools } = this.context
    // 只自动批准执行和下载，不替用户选择同名对象或本机图片。
    if (autoApproveAllTools && (policy !== undefined || call.imageRequest?.url)) {
      signal?.throwIfAborted()
      call.authorization = { source: 'experimental-auto' }
      return Promise.resolve({ allow: true })
    }
    const notice = autoApproveAllTools ? '本轮已开启实验性自动批准。选择后会继续执行，不再询问是否允许。' : policy?.notice
    return this.waitForDecision(call, signal, candidates, policy?.onceLabel, notice, policy?.preview)
  }
  private waitForDecision(call: ToolCallRecord, signal: AbortSignal | undefined, candidates: Candidate[], onceLabel?: string, notice?: string, preview?: ToolPolicy['preview']) {
    const { actor, connection } = this.context
    const id = randomUUID()
    call.approval = { id, actor, connection, options: candidates.map(c => c.option), notice, onceLabel,
      ...(preview && { preview: { ...preview, modelAcceptsImages: !!this.context.modelAcceptsImages } }) }
    call.status = 'awaiting'
    return new Promise<ApprovalDecision>(resolve => {
      const abort = () => this.finish(call.callId, { allow: false })
      this.pending.set(call.callId, { call, candidates, resolve: decision => {
        signal?.removeEventListener('abort', abort)
        resolve(decision)
      } })
      signal?.addEventListener('abort', abort, { once: true })
      this.save(call)
      if (signal?.aborted) abort()
      else this.notify(call.callId, true, id)
    })
  }
  private finish(callId: string, decision: ApprovalDecision) {
    const pending = this.pending.get(callId)
    if (!pending) return
    this.pending.delete(callId)
    const { call } = pending
    const id = call.approval!.id
    delete call.approval
    call.status = 'preparing'
    pending.resolve(decision)
    this.notify(callId, false, id)
    // 选择对象后可能还要异步准备预览，不能让已结束的审批留在界面上。
    this.save(call, call.authorization?.source === 'granted' ? call.authorization.grant : undefined)
  }
  private issue(info: ToolInfo, candidate?: Candidate): ToolGrant {
    const { actorId, connectionKey, connection } = this.context
    const grant: ToolGrant = {
      id: randomUUID(), actorId, connectionKey, connection, createdAt: new Date().toISOString(),
      instanceId: info.instanceId, toolId: info.toolId, toolLabel: info.label, toolKey: info.key,
      effect: candidate ? 'allow' : 'deny', key: candidate?.key ?? info.key, scope: candidate?.scope ?? `本轮拒绝「${info.label}」的后续调用`,
      duration: candidate?.option.duration ?? 'run', range: candidate?.option.range ?? 'all',
    }
    if (grant.duration === 'run') this.temporary.set(grant.id, grant)
    else this.store.grant(this.sessionId, grant)
    return grant
  }
  approve({ callId, approvalId, decision, textEdits, targetChoice, imageChoice, denialReason }: Omit<ToolApprovalCommand, 'type' | 'sessionId' | 'runId'>) {
    const pending = this.pending.get(callId)
    if (!pending || pending.call.approval?.id !== approvalId) throw new Error('此审批已结束或请求已变化，请查看当前请求')
    const { call, candidates } = pending
    if (decision === 'deny' || decision === 'deny-run') {
      if (textEdits || targetChoice !== undefined || imageChoice !== undefined) throw new Error('拒绝时不能提交选择或修改')
      if (decision === 'deny-run' && (call.targetChoices || call.imageRequest)) throw new Error('选择阶段只能拒绝本次调用')
      call.authorization = decision === 'deny-run' ? { source: 'granted', grant: this.issue(call.tool!) } : { source: 'denied' }
      this.finish(callId, { allow: false, reason: denialReason })
      return
    }
    if (denialReason !== undefined) throw new Error('只有拒绝调用时才能附上理由')
    if (call.targetChoices) {
      if (decision !== 'once' || imageChoice || textEdits || !call.targetChoices.some(c => c.id === targetChoice)) throw new Error('请选择本次操作中的一个对象，或拒绝调用')
      this.finish(callId, { allow: true, choice: targetChoice })
      return
    }
    if (targetChoice !== undefined) throw new Error('本次调用不在等待选择对象')
    if (call.imageRequest) {
      if (decision !== 'once' || textEdits) throw new Error('请先处理图片请求，或拒绝调用')
      if (call.imageRequest.url ? imageChoice !== undefined : !imageChoice) throw new Error(call.imageRequest.url ? '本次调用等待下载图片，不接受本机图片' : '请选择本机图片以预览，或拒绝调用')
      this.finish(callId, { allow: true, choice: imageChoice })
      return
    }
    if (imageChoice !== undefined) throw new Error('本次调用不在等待选择图片')
    if (textEdits) {
      const fields = call.proposedText
      if (decision !== 'once' || !fields || Object.keys(textEdits).length !== Object.keys(fields).length || Object.keys(textEdits).some(k => !Object.hasOwn(fields, k))) throw new Error('只允许单次修改工具声明的文本字段')
      call.approvedText = textEdits
    }
    if (decision === 'once') call.authorization = { source: 'once' }
    else {
      const candidate = candidates.find(({ option }) => option.duration === decision.duration && option.range === decision.range)
      if (!candidate) throw new Error(call.changePreview ? '这项修改只能逐次批准或使用明确提供的本轮授权' : '此工具不支持所选授权范围或期限')
      // 两个单聊可同时等待同一项跨会话授权。后批准者沿用已有记录，撤销时只需处理一条。
      const existing = candidate.option.duration === 'entity'
        ? this.store.findGrant(this.sessionId, candidate.key, this.context.actorId) : undefined
      call.authorization = existing ? { source: 'reused', grant: existing } : { source: 'granted', grant: this.issue(call.tool!, candidate) }
    }
    this.finish(callId, { allow: true })
  }
  settle() {
    for (const id of this.pending.keys()) this.finish(id, { allow: false })
    this.temporary.clear()
  }
}
