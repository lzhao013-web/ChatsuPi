import { createHash, randomUUID } from 'node:crypto'
import type { AgentEvent, AgentLoopConfig, AgentTool } from '@earendil-works/pi-agent-core'
import type { Entity, MessageImage, Session, ToolApprovalCommand } from '../contracts/chat'
import type { ReplyResource } from '../contracts/entity-content'
import { toolPreferenceKey, type ToolCallRecord, type ToolGroup, type ToolInfo, type RunStep, type OutputCarrierResponse } from '../contracts/tools'
import { ToolError, type ModuleToolResult, type ModuleRegistry, type PreparedToolChange, type ReplyActionsTool, type ResolvedTool, type ToolExecutionContext } from '../modules/registry'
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
    const parameters = 'afterReply' in item.tool ? item.tool.parameters : turnParameters(item.tool.parameters)
    const enabled = item.info.moduleManaged || !session.context.disabledTools.includes(toolPreferenceKey(item.info))
    return { ...item, tool: { ...item.tool, parameters }, info: { ...item.info, parameters, enabled } }
  })
}
export type MainTool = ResolvedTool & { tool: Exclude<ResolvedTool['tool'], ReplyActionsTool> }
export const isMainTool = (item: ResolvedTool): item is MainTool => !('afterReply' in item.tool)

type ApprovalDecision = { allow: true; choice?: string } | { allow: false; reason?: string }
interface Approval { tool: ToolInfo; scope: string; resolve: (decision: ApprovalDecision) => void }
export class RunTools {
  readonly groups: ToolGroup[] = []
  private sequence = 0
  private pendingStep?: RunStep
  private readonly calls = new Map<string, ToolCallRecord>()
  private readonly approvals = new Map<string, Approval>()
  private readonly runGrants = new Set<string>()
  private readonly resolvedArgs = new Map<string, unknown>()
  private readonly approvedChanges = new Map<string, PreparedToolChange['apply']>()
  private readonly produced = new Map<string, ReplyResource>()
  private readonly imageResources = new Map<string, string>()
  constructor(private readonly store: ToolStore, private readonly sessionId: string, private readonly runId: string,
    private readonly resolved: MainTool[], private readonly notify: () => void,
    private readonly notifyApproval: (callId: string, pending: boolean) => void, private readonly timeoutMilliseconds?: number,
    private readonly attachments: readonly MessageImage[] = [],
    private readonly fetchImage?: (url: string, signal?: AbortSignal, onProgress?: (loaded: number, total: number | null) => void) => Promise<string>, private readonly submittedImages: readonly MessageImage[] = []) {
    for (const { assetId, resourceId } of attachments) this.imageResources.set(resourceId, assetId)
  }
  get awaitingApproval(): boolean { return this.approvals.size > 0 }
  get hasRunGrant(): boolean { return this.runGrants.size > 0 }
  private save(call: ToolCallRecord): void { this.store.saveCall(call); this.notify() }
  approve({ callId, allow, remember, rememberResource, textEdits: edits, targetChoice, imageChoice, denialReason }: Omit<ToolApprovalCommand, 'type' | 'sessionId' | 'runId'>): void {
    const pending = this.approvals.get(callId)
    if (!pending) throw new Error('此调用已经结束或未在等待授权')
    const call = this.calls.get(callId)!
    const decision: ApprovalDecision = allow ? { allow, choice: imageChoice ?? targetChoice } : { allow, reason: denialReason }
    const resourceGrant = pending.tool.resourceGrant
    if (rememberResource && (!allow || !resourceGrant || call.imageRequest || call.targetChoices)) throw new Error('当前决定不能保存素材授权')
    if (call.imageRequest) {
      if (remember || edits || targetChoice) throw new Error('请先处理图片请求，或拒绝调用')
      if (call.imageRequest.url) {
        if (imageChoice !== undefined) throw new Error('本次调用等待下载图片，不接受本机图片')
        this.resolveApproval(callId, decision)
        return
      }
      if (allow ? !imageChoice : imageChoice !== undefined) throw new Error('请选择本机图片以预览，或拒绝调用')
      this.resolveApproval(callId, decision)
      return
    }
    if (imageChoice !== undefined) throw new Error('本次调用不在等待选择图片')
    if (call.targetChoices) {
      if (remember || edits || (allow ? !call.targetChoices.some(c => c.id === targetChoice) : targetChoice !== undefined)) throw new Error('请选择本次操作中的一个对象，或拒绝调用')
      this.resolveApproval(callId, decision)
      return
    }
    if (targetChoice !== undefined) throw new Error('本次调用不在等待选择对象')
    if (call.changePreview && remember && !(pending.tool.runGrant && remember === 'run')) throw new Error('这项修改只能逐次批准，不能记住授权')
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
    else if (remember === 'entity') {
      const { entityGrant, instanceId } = pending.tool
      if (!allow || !entityGrant) throw new Error('此工具请求不支持跨会话授权')
      this.store.saveEntityGrant(this.runId, { key: entityGrant.key, scope: entityGrant.scope, instanceId })
    } else if (allow && (remember || rememberResource)) {
      const { key, instanceId, sessionGrant, autoGrant } = pending.tool
      const scopes: string[] = []
      if (remember) {
        const scope = remember === 'auto' ? autoGrant?.scope : remember === 'session' ? sessionGrant?.scope : pending.scope
        if (scope === undefined) throw new Error('此工具不支持这项会话授权')
        scopes.push(scope)
      }
      if (rememberResource && resourceGrant) scopes.push(resourceGrant.scope)
      this.store.grant(this.sessionId, ...scopes.map(scope => ({ key, scope, instanceId })))
    }
    this.resolveApproval(callId, decision)
  }
  private sessionAllows(tool: ToolInfo, scope: string, exactScope?: string): boolean {
    const scopes = new Set(this.store.grants(this.sessionId).filter(grant => grant.key === tool.key).map(grant => grant.scope))
    if (scopes.has(scope) || (exactScope !== undefined && scopes.has(exactScope)) || (tool.sessionGrant && scopes.has(tool.sessionGrant.scope))) return true
    return !!tool.autoGrant && scopes.has(tool.autoGrant.scope) && (!tool.resourceGrant?.required || scopes.has(tool.resourceGrant.scope))
  }
  private resolveApproval(callId: string, decision: ApprovalDecision): void {
    const approval = this.approvals.get(callId)
    if (!approval) return
    this.approvals.delete(callId)
    approval.resolve(decision)
    this.notifyApproval(callId, false)
  }
  private wait(call: ToolCallRecord, tool: ToolInfo, signal?: AbortSignal, exactScope = call.scope): Promise<ApprovalDecision> {
    return new Promise(resolve => {
      const abort = () => this.resolveApproval(call.callId, { allow: false })
      const pending: Approval = { tool, scope: exactScope, resolve: decision => { signal?.removeEventListener('abort', abort); resolve(decision) } }
      this.approvals.set(call.callId, pending)
      signal?.addEventListener('abort', abort, { once: true })
      this.save(call)
      if (signal?.aborted) abort()
      else this.notifyApproval(call.callId, true)
    })
  }
  private blockApproval(call: ToolCallRecord, message: string, reason?: string, signal?: AbortSignal) {
    call.status = signal?.aborted ? 'cancelled' : 'denied'
    call.result = reason && call.status === 'denied' ? `${message}\n用户拒绝理由：${reason}` : message
    this.save(call)
    return { block: true, reason: call.result }
  }
  beforeToolCall: NonNullable<AgentLoopConfig['beforeToolCall']> = async ({ toolCall, args }, signal) => {
    const item = this.resolved.find((item) => item.tool.name === toolCall.name)!
    const call = this.calls.get(toolCall.id)!
    const raw = args
    args = businessArguments(args)
    let info: ToolInfo
    let exactScope: string | undefined
    let selectedHere = false
    let automatic = false
    let change: PreparedToolChange | undefined
    try {
      const targets = item.resolveTargets?.(args)
      let target = targets?.[0]
      if (targets && !target) throw new ToolError('没有匹配的对象，请核对对象类型和名称。')
      if (targets && targets.length > 1) {
        call.scope = '选择本次操作的对象'
        call.targetChoices = targets.map(({ id, label, hint }) => ({ id, label, hint }))
        const decision = await this.wait(call, item.info, signal)
        delete call.targetChoices
        if (!decision.allow) return this.blockApproval(call, '未选择对象，本次调用未执行', decision.reason, signal)
        target = targets.find(t => t.id === decision.choice)!
        selectedHere = true
      }
      if (target) args = target.args
      info = item.targetInfo?.(args) ?? item.info
      if (target) {
        info = { ...info, key: createHash('sha256').update(JSON.stringify([info.key, target.id])).digest('hex') }
        if (!('prepareChange' in item.tool)) this.resolvedArgs.set(call.callId, args)
      }
      if ('execute' in item.tool) {
        const policy = item.tool.approvalPolicy?.(args, target)
        if (policy === 'automatic') automatic = true
        else if (policy && 'entityGrant' in policy) info = { ...info, entityGrant: { ...policy.entityGrant, key: item.info.key } }
        else if (policy && 'autoGrant' in policy) info = { ...info, ...policy, sessionGrant: policy.resourceGrant?.required ? undefined : info.sessionGrant }
        else if (policy) info = { ...info, sessionGrant: policy.sessionGrant }
      }
      call.tool = info
      const imageInput = 'prepareChange' in item.tool ? item.tool.imageInput?.(args) : undefined
      if (imageInput?.resourceId && imageInput.url) throw new ToolError('配置图片不能同时指定资源 ID 和远程地址。')
      if (imageInput?.url && this.submittedImages.length) throw new ToolError('本轮已有附图，不能同时指定远程图片地址。要使用附图，请省略图片地址后重新提议。')
      const impact = await item.scope(args)
      const description = typeof impact === 'string' ? impact : impact.description
      if (typeof impact !== 'string') exactScope = impact.exactScope
      const scope = target ? `${target.label}${selectedHere ? ` · ${target.id.slice(-8)}` : ''} — ${description}` : description
      if ('prepareChange' in item.tool) {
        let imageId: string | undefined
        if (imageInput?.resourceId) {
          imageId = this.imageResources.get(imageInput.resourceId)
          if (!imageId) throw new ToolError('只能引用当前上下文附图或本轮工具结果提供的图片资源 ID。请核对 resourceId。')
        } else if (imageInput && !imageInput.url) {
          const candidates = this.submittedImages.length ? this.submittedImages : this.attachments
          if (candidates.length > 1) throw new ToolError('有多张可用的消息附图，请按用户要求填写对应图片的 resourceId。')
          imageId = candidates[0]?.assetId
        }
        if (imageInput && !imageId) {
          call.scope = scope
          call.imageRequest = imageInput
          const decision = await this.wait(call, info, signal)
          if (!decision.allow) {
            delete call.imageRequest
            return this.blockApproval(call, imageInput.url ? '未允许下载图片，本次调用未执行' : '未选择图片，本次调用未执行', decision.reason, signal)
          }
          if (imageInput.url) {
            if (!this.fetchImage) throw new ToolError('当前环境不能从地址导入图片，请从本机选择。')
            let reported = 0
            call.imageDownload = { loaded: 0, total: null }
            this.save(call)
            try {
              imageId = await this.fetchImage(imageInput.url, signal, (loaded, total) => {
                const now = Date.now()
                if (now - reported < 200) return
                reported = now
                call.imageDownload = { loaded, total }
                this.save(call)
              })
            } finally {
              delete call.imageDownload
              this.save(call)
            }
          } else imageId = decision.choice
          delete call.imageRequest
          this.save(call)
        }
        change = await item.tool.prepareChange(args, signal, imageId)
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
    if (automatic) return undefined
    if (item.approvalText) call.proposedText = item.approvalText.fields(args)
    const entityGrant = info.entityGrant
    const grantedAcrossSessions = entityGrant && this.store.hasEntityGrant(this.runId, entityGrant.key, entityGrant.scope)
    const granted = grantedAcrossSessions || (!selectedHere && (info.runGrant ? this.runGrants.has(info.key)
      : !change && this.sessionAllows(info, call.scope, exactScope)))
    if (granted && info.runGrant) call.approvedBy = 'existing-run'
    if (!granted) {
      const decision = await this.wait(call, info, signal, exactScope)
      if (!decision.allow) return this.blockApproval(call, '用户未批准执行', decision.reason, signal)
    }
    signal?.throwIfAborted()
    if (change) this.approvedChanges.set(toolCall.id, change.apply)
    return undefined
  }
  tools(context: Pick<ToolExecutionContext, 'modelAcceptsImages'> = { modelAcceptsImages: false }): AgentTool[] {
    const placeable = new Set(this.resolved.flatMap(({ resourceSlots }) => resourceSlots?.map(({ type }) => type) ?? []))
    const acceptsImageResource = this.resolved.some(({ tool }) => 'imageInput' in tool && tool.imageInput)
    return this.resolved.map(({ tool, approvalText, info, resourceSlots, onResourcesPublished }) => ({ ...tool, execute: async (id, args, signal, update) => {
      signal?.throwIfAborted()
      const call = this.calls.get(id)!
      call.status = 'executing'; this.save(call)
      const timeoutController = this.timeoutMilliseconds === undefined ? undefined : new AbortController()
      const timer = timeoutController ? setTimeout(() => timeoutController.abort(), this.timeoutMilliseconds) : undefined
      const combined = timeoutController ? signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal : signal
      try {
        args = this.resolvedArgs.get(id) ?? businessArguments(args)
        let result: ModuleToolResult
        if ('prepareChange' in tool) {
          const apply = this.approvedChanges.get(id)
          if (!apply) throw new ToolError('没有已批准的修改，请重新提交')
          this.approvedChanges.delete(id)
          result = await apply(combined)
        } else {
          const toolContext = resourceSlots ? { ...context, placeResource: (resourceId: string, slot: string) => {
            const resource = this.produced.get(resourceId)
            if (!resource) {
              const image = this.attachments.find(i => i.resourceId === resourceId)
              if (!image) throw new ToolError('只能投递消息附图或本轮工具结果提供的资源 ID。')
              const target = resourceSlots.find(s => s.slot === slot && s.type === 'image')
              if (!target) throw new ToolError('投递位置不存在，或不接收图片。')
              combined?.throwIfAborted()
              this.store.publish(this.runId, info.instanceId, [{ label: target.label, slot, content: { kind: 'image', value: image.assetId } }])
              return
            }
            if (!resourceSlots.some(target => target.slot === slot && target.type === resource.content.kind)) {
              throw new ToolError('投递位置不存在，或不接收这种资源。资源仍按默认方式展示。')
            }
            combined?.throwIfAborted()
            this.store.placeResource(this.sessionId, resourceId, { instanceId: info.instanceId, slot })
          } } : context
          result = call.approvedText && approvalText ? await approvalText.execute(id, args, call.approvedText, combined!) : await tool.execute(id, args, combined, update, toolContext)
        }
        combined?.throwIfAborted()
        const { resources, ...modelResult } = result
        if (resources?.length && !result.isError) {
          for (const resource of resources) if (resource.slot !== undefined &&
            !resourceSlots?.some(target => target.slot === resource.slot && target.type === resource.content.kind)) {
            throw new ToolError('投递位置不存在，或不接收这种资源。')
          }
          const published = this.store.publish(this.runId, info.instanceId, resources)
          const notes: string[] = []
          const ownResourceNote = onResourcesPublished?.(published)
          if (ownResourceNote) notes.push(ownResourceNote)
          if (acceptsImageResource) {
            const images: { id: string; label: string }[] = []
            for (const { id, label, content } of published) if (content.kind === 'image') {
              this.imageResources.set(id, content.value)
              images.push({ id, label })
            }
            if (images.length) notes.push(`本轮可用于配置图片预览的资源：${JSON.stringify(images)}`)
          }
          if (placeable.size) {
            const references = published.filter(resource => placeable.has(resource.content.kind) && !resource.placement)
            for (const resource of references) this.produced.set(resource.id, resource)
            if (references.length) notes.push(`本轮可投递的资源（仅用于展示）：${JSON.stringify(references.map(({ id, label, content }) => ({ id, label, type: content.kind })))}`)
          }
          if (notes.length) return { ...modelResult, content: [...modelResult.content, ...notes.map(text => ({ type: 'text' as const, text }))] }
        }
        return modelResult
      } catch (error) {
        if (combined?.aborted) call.status = 'unknown'
        const interrupted = timeoutController?.signal.aborted && !signal?.aborted
          ? `工具执行达到 ${this.timeoutMilliseconds! / 1000} 秒超时上限，结果未知，不能据此认定外部操作未发生`
          : '工具已取消，结果未知，不能据此认定外部操作未发生'
        return { content: [{ type: 'text', text: combined?.aborted ? interrupted : error instanceof ToolError ? error.message : call.changePreview?.kind === 'configuration' ? '配置操作失败，请核对目标、预设和模块是否可用或重复装配。' : '工具执行失败，请检查文件、网络、API Key 或服务额度' }], details: undefined, isError: true }
      } finally { clearTimeout(timer) }
    } }))
  }
  async event(event: AgentEvent, requestDurationMs?: number, cacheReadReported = false, outputCarrier?: OutputCarrierResponse): Promise<void> {
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      const { input, output, cacheRead, cacheWrite, totalTokens, reasoning } = event.message.usage
      const step: RunStep = { runId: this.runId, sequence: ++this.sequence,
        ...assistantDisplay(event.message), ...(event.message.content.some((block) => block.type === 'toolCall') ? { textInReply: true as const } : {}), ...(outputCarrier ? { outputCarrier } : {}),
        ...(requestDurationMs === undefined ? {} : { requestDurationMs }),
        ...(input + output + cacheRead + cacheWrite > 0 ? { usage: { input, output, cacheRead, cacheWrite, totalTokens, ...(cacheReadReported ? { cacheReadReported: true as const } : {}), ...(reasoning === undefined ? {} : { reasoning }) } } : {}),
        toolCallIds: event.message.content.filter((block) => block.type === 'toolCall').map((block) => block.id) }
      this.pendingStep = step.toolCallIds.length && event.message.stopReason !== 'length' ? step : undefined
      this.store.saveStep(step)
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
    } else if (event.type === 'turn_end' && event.message.role === 'assistant') {
      if (!event.toolResults.length || event.toolResults.some(result => result.isError)) this.omitPendingText()
      else this.pendingStep = undefined
      if (!event.toolResults.length) return
      const calls = event.message.content.filter((block) => block.type === 'toolCall')
      if (calls.length !== event.toolResults.length || calls.some((call) => !event.toolResults.some((result) => result.toolCallId === call.id))) return
      const group: ToolGroup = { id: randomUUID(), runId: this.runId, beforeMessageId: null,
        messages: structuredClone([event.message, ...event.toolResults]), enabled: false }
      this.groups.push(group); this.store.saveGroup(this.sessionId, group)
    }
  }
  private omitPendingText(): void {
    const step = this.pendingStep
    this.pendingStep = undefined
    if (!step?.text) return
    delete step.textInReply
    this.store.saveStep({ ...step, toolTextOmitted: true })
    this.notify()
  }
  settle(): void {
    this.omitPendingText()
    this.runGrants.clear()
    this.approvedChanges.clear()
    this.resolvedArgs.clear()
    for (const callId of this.approvals.keys()) this.resolveApproval(callId, { allow: false })
    for (const call of this.calls.values()) if (call.status === 'executing' || call.status === 'awaiting') {
      call.status = call.status === 'executing' ? 'unknown' : 'cancelled'; this.save(call)
    }
  }
}
