import { randomUUID } from 'node:crypto'
import type { AgentEvent, AgentLoopConfig, AgentTool } from '@earendil-works/pi-agent-core'
import type { Entity, Session } from '../contracts/chat'
import { toolPreferenceKey, type ToolApprovalMemory, type ToolCallRecord, type ToolGroup, type ToolInfo, type OutputCarrierResponse } from '../contracts/tools'
import { ToolError, type ModuleRegistry, type PreparedToolChange, type ResolvedTool } from '../modules/registry'
import { ToolStore } from '../storage/tool-store'
import { assistantDisplay } from '../pi/messages'

import { businessArguments, turnParameters } from '../pi/tool-turn'

export function resolveTools(entity: Entity, session: Session, registry: ModuleRegistry, shared: ResolvedTool[] = []): ResolvedTool[] {
  const tools = entity.instances.filter((instance) => session.context.includedInstances.includes(instance.instanceId) &&
    (session.context.instanceStates[instance.instanceId] ?? instance.enabled)).flatMap((instance) => registry.tools(instance))
  tools.push(...shared)
  const names = tools.map((item) => item.tool.name)
  if (new Set(names).size !== names.length || names.some((name) => !/^[a-zA-Z0-9_-]{1,64}$/.test(name))) throw new Error('工具名称冲突或不符合接口约束')
  return tools.map((item) => {
    const parameters = turnParameters(item.tool.parameters)
    return { ...item, tool: { ...item.tool, parameters }, info: { ...item.info, parameters, enabled: !session.context.disabledTools.includes(toolPreferenceKey(item.info)) } }
  })
}
interface Approval { tool: ToolInfo; scope: string; resolve: (allow: boolean) => void }
export class RunTools {
  readonly groups: ToolGroup[] = []
  private sequence = 0
  private readonly calls = new Map<string, ToolCallRecord>()
  private readonly approvals = new Map<string, Approval>()
  private readonly runGrants = new Set<string>()
  private readonly approvedChanges = new Map<string, PreparedToolChange['apply']>()
  constructor(private readonly store: ToolStore, private readonly sessionId: string, private readonly runId: string,
    private readonly resolved: ResolvedTool[], private readonly notify: () => void,
    private readonly notifyApproval: (callId: string, pending: boolean) => void, private readonly timeoutMilliseconds?: number) {}
  get awaitingApproval(): boolean { return this.approvals.size > 0 }
  get hasRunGrant(): boolean { return this.runGrants.size > 0 }
  private save(call: ToolCallRecord): void { this.store.saveCall(call); this.notify() }
  approve(callId: string, allow: boolean, remember: ToolApprovalMemory, edits?: Record<string,string>): void {
    const pending = this.approvals.get(callId)
    if (!pending) throw new Error('此调用已经结束或未在等待授权')
    const call = this.calls.get(callId)!
    if (call.changePreview && remember) throw new Error('这项修改只能逐次批准，不能记住授权')
    if (edits) {
      const fields = call.proposedText
      if (!allow || remember || !fields || Object.keys(edits).length !== Object.keys(fields).length || Object.keys(edits).some(k => !Object.hasOwn(fields,k))) throw new Error('只允许单次修改工具声明的文本字段')
      call.approvedText = edits
      this.save(call)
    }
    if (pending.tool.runGrant) {
      if (remember !== false && !(allow && remember === 'run')) throw new Error('此工具只允许单次或本轮授权，不能保存会话授权')
      if (allow) {
        if (remember === 'run') this.runGrants.add(pending.tool.key)
        call.approvedBy = remember === 'run' ? 'run' : 'once'
      }
    } else if (remember === 'run') throw new Error('此工具不支持本轮授权')
    else if (allow && remember) {
      const { key, instanceId, sessionGrant } = pending.tool
      const scope = remember === 'session' ? sessionGrant?.scope : pending.scope
      if (scope === undefined) throw new Error('此工具不支持在本会话内放行所有资源')
      this.store.grant(this.sessionId, { key, scope, instanceId })
    }
    this.resolveApproval(callId, allow)
  }
  private resolveApproval(callId: string, allow: boolean): void {
    const approval = this.approvals.get(callId)
    if (!approval) return
    this.approvals.delete(callId)
    approval.resolve(allow)
    this.notifyApproval(callId, false)
  }
  beforeToolCall: NonNullable<AgentLoopConfig['beforeToolCall']> = async ({ toolCall, args }, signal) => {
    const item = this.resolved.find((item) => item.tool.name === toolCall.name)!
    const call = this.calls.get(toolCall.id)!
    const raw = args
    args = businessArguments(args)
    let info: ToolInfo
    let change: PreparedToolChange | undefined
    try {
      info = item.targetInfo?.(args) ?? item.info; call.tool = info
      const scope = await item.scope(args)
      if ('prepareChange' in item.tool) {
        change = await item.tool.prepareChange(args, signal)
        call.changePreview = change.preview
      }
      call.scope = scope
    } catch (error) {
      call.status = signal?.aborted ? 'cancelled' : 'prepareChange' in item.tool ? 'failed' : 'denied'
      call.result = signal?.aborted ? '调用已取消' : error instanceof ToolError ? error.message : '参数或资源范围不合法，请检查工具配置与路径'
      this.save(call); return { block: true, reason: call.result }
    }
    signal?.throwIfAborted()
    call.args = raw
    if (item.approvalText) call.proposedText = item.approvalText.fields(args)
    const granted = !change && (info.runGrant ? this.runGrants.has(info.key) : this.store.grants(this.sessionId).some((grant) => grant.key === info.key &&
      (grant.scope === call.scope || grant.scope === info.sessionGrant?.scope)))
    if (granted && info.runGrant) call.approvedBy = 'existing-run'
    if (!granted) {
      const allowed = await new Promise<boolean>((resolve) => {
        const abort = () => this.resolveApproval(toolCall.id, false)
        this.approvals.set(toolCall.id, { tool: info, scope: call.scope, resolve: (value) => { signal?.removeEventListener('abort', abort); resolve(value) } })
        signal?.addEventListener('abort', abort, { once: true })
        this.save(call)
        if (signal?.aborted) abort()
        else this.notifyApproval(toolCall.id, true)
      })
      if (!allowed) {
        call.status = signal?.aborted ? 'cancelled' : 'denied'; call.result = '用户未批准执行'; this.save(call)
        return { block: true, reason: call.result }
      }
    }
    signal?.throwIfAborted()
    if (change) this.approvedChanges.set(toolCall.id, change.apply)
    return undefined
  }
  tools(): AgentTool[] {
    return this.resolved.map(({ tool, approvalText }) => ({ ...tool, execute: async (id, args, signal, update) => {
      signal?.throwIfAborted()
      const call = this.calls.get(id)!
      call.status = 'executing'; this.save(call)
      const timeoutController = this.timeoutMilliseconds === undefined ? undefined : new AbortController()
      const timer = timeoutController ? setTimeout(() => timeoutController.abort(), this.timeoutMilliseconds) : undefined
      const combined = timeoutController ? signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal : signal
      try {
        args = businessArguments(args)
        let result: Awaited<ReturnType<AgentTool['execute']>>
        if ('prepareChange' in tool) {
          const apply = this.approvedChanges.get(id)
          if (!apply) throw new ToolError('没有已批准的修改，请重新提交')
          this.approvedChanges.delete(id)
          result = await apply(combined)
        } else {
          result = call.approvedText && approvalText ? await approvalText.execute(id, args, call.approvedText, combined!) : await tool.execute(id, args, combined, update)
        }
        combined?.throwIfAborted()
        return result
      } catch (error) {
        if (combined?.aborted) call.status = 'unknown'
        const interrupted = timeoutController?.signal.aborted && !signal?.aborted
          ? `工具执行达到 ${this.timeoutMilliseconds! / 1000} 秒超时上限，结果未知，不能据此认定外部操作未发生`
          : '工具已取消，结果未知，不能据此认定外部操作未发生'
        return { content: [{ type: 'text', text: combined?.aborted ? interrupted : error instanceof ToolError ? error.message : '工具执行失败，请检查文件、网络、API Key 或服务额度' }], details: undefined, isError: true }
      } finally { clearTimeout(timer) }
    } }))
  }
  async event(event: AgentEvent, requestDurationMs?: number, cacheReadReported = false, outputCarrier?: OutputCarrierResponse): Promise<void> {
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      const { input, output, cacheRead, cacheWrite, totalTokens, reasoning } = event.message.usage
      this.store.saveStep({ runId: this.runId, sequence: ++this.sequence,
        ...assistantDisplay(event.message), ...(event.message.content.some((block) => block.type === 'toolCall') ? { textInReply: true as const } : {}), ...(outputCarrier ? { outputCarrier } : {}),
        ...(requestDurationMs === undefined ? {} : { requestDurationMs }),
        ...(input + output + cacheRead + cacheWrite > 0 ? { usage: { input, output, cacheRead, cacheWrite, totalTokens, ...(cacheReadReported ? { cacheReadReported: true as const } : {}), ...(reasoning === undefined ? {} : { reasoning }) } } : {}),
        toolCallIds: event.message.content.filter((block) => block.type === 'toolCall').map((block) => block.id) })
      this.notify()
    } else if (event.type === 'tool_execution_start') {
      if (this.calls.has(event.toolCallId)) throw new Error('同一次运行重复使用工具调用 ID')
      const call: ToolCallRecord = { runId: this.runId, step: this.sequence, callId: event.toolCallId, name: event.toolName,
        tool: this.resolved.find((item) => item.tool.name === event.toolName)?.info ?? null,
        args: event.args, scope: '', status: 'awaiting', result: '', createdAt: new Date().toISOString() }
      this.calls.set(call.callId, call); this.save(call)
    } else if (event.type === 'tool_execution_end') {
      const call = this.calls.get(event.toolCallId)!
      if (!['denied', 'cancelled', 'unknown'].includes(call.status)) call.status = event.isError ? 'failed' : 'succeeded'
      call.result = JSON.stringify(event.result); this.save(call)
    } else if (event.type === 'turn_end' && event.message.role === 'assistant' && event.toolResults.length) {
      const calls = event.message.content.filter((block) => block.type === 'toolCall')
      if (calls.length !== event.toolResults.length || calls.some((call) => !event.toolResults.some((result) => result.toolCallId === call.id))) return
      const group: ToolGroup = { id: randomUUID(), runId: this.runId, beforeMessageId: null,
        messages: structuredClone([event.message, ...event.toolResults]), enabled: false }
      this.groups.push(group); this.store.saveGroup(this.sessionId, group)
    }
  }
  settle(): void {
    this.runGrants.clear()
    this.approvedChanges.clear()
    for (const callId of this.approvals.keys()) this.resolveApproval(callId, false)
    for (const call of this.calls.values()) if (call.status === 'executing' || call.status === 'awaiting') {
      call.status = call.status === 'executing' ? 'unknown' : 'cancelled'; this.save(call)
    }
  }
}
