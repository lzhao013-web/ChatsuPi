import { randomUUID } from 'node:crypto'
import type { AgentEvent, AgentLoopConfig, AgentTool } from '@earendil-works/pi-agent-core'
import { withCauseDetail } from '@earendil-works/pi-ai/utils/error-body'
import type { Entity, MessageImage, Session } from '../contracts/chat'
import type { ReplyResource } from '../contracts/entity-content'
import { toolPreferenceKey, type ToolCallRecord, type ToolGroup, type ToolInfo, type RunStep, type OutputCarrierResponse } from '../contracts/tools'
import { ToolPermissions, type PermissionContext } from './tool-permissions'
import { LocalPreviewError, ToolError, type ToolPolicy, type ModuleToolResult, type ModuleRegistry, type PreparedToolChange, type ReplyActionsTool, type ResolvedTool, type ToolExecutionContext } from '../modules/registry'
import { ToolStore } from '../storage/tool-store'
import { sanitizeFailureDetail } from '../pi/failure-diagnostic'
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

function toolFailureMessage(error: unknown, preview: ToolCallRecord['changePreview']): string {
  if (error instanceof ToolError) return error.message
  if (preview?.kind === 'configuration') return '配置操作失败，请核对目标、预设和模块是否可用或重复装配。'
  const message = '工具执行失败，请检查文件、网络、API Key 或服务额度'
  let reason: string | undefined
  if (error instanceof Error) {
    reason = 'path' in error && 'code' in error && typeof error.code === 'string' ? error.code : withCauseDetail(error)
  } else if (typeof error === 'string') reason = error
  const detail = sanitizeFailureDetail(reason, undefined)
  return detail ? `${message}。\n具体原因：${detail}` : message
}

export class RunTools {
  readonly groups: ToolGroup[] = []
  private sequence = 0
  private pendingStep?: RunStep
  private readonly calls = new Map<string, ToolCallRecord>()
  readonly permissions: ToolPermissions
  private readonly approved = new Map<string, { name: string; args: unknown; apply?: PreparedToolChange['apply'] }>()
  private readonly produced = new Map<string, ReplyResource>()
  private readonly imageResources = new Map<string, string>()
  constructor(private readonly store: ToolStore, private readonly sessionId: string, private readonly runId: string,
    private readonly resolved: MainTool[], private readonly notify: () => void,
    notifyApproval: (callId: string, pending: boolean, approvalId: string) => void, context: PermissionContext, private readonly timeoutMilliseconds?: number,
    private readonly attachments: readonly MessageImage[] = [],
    private readonly fetchImage?: (url: string, signal?: AbortSignal, onProgress?: (loaded: number, total: number | null) => void) => Promise<string>, private readonly submittedImages: readonly MessageImage[] = []) {
    this.permissions = new ToolPermissions(store, sessionId, context, call => this.save(call), notifyApproval)
    for (const { assetId, resourceId } of attachments) this.imageResources.set(resourceId, assetId)
  }
  private save(call: ToolCallRecord): void { this.store.saveCall(call); this.notify() }
  private blockApproval(call: ToolCallRecord, message: string, reason?: string, signal?: AbortSignal) {
    call.status = signal?.aborted ? 'cancelled' : 'denied'
    call.result = reason && call.status === 'denied' ? `${message}\n用户拒绝理由：${reason}` : message
    this.save(call)
    return { block: true, reason: call.result }
  }
  beforeToolCall: NonNullable<AgentLoopConfig['beforeToolCall']> = async ({ toolCall, args }, signal) => {
    const item = this.resolved.find((item) => item.tool.name === toolCall.name)!
    const call = this.calls.get(toolCall.id)!
    if (call.name !== toolCall.name || call.status !== 'preparing' || call.authorization) throw new Error('工具调用与待审批请求不符')
    const raw = structuredClone(args)
    args = businessArguments(raw)
    let info: ToolInfo
    let targetId: string | undefined
    let policy: ToolPolicy | 'automatic' = { rules: [] }
    let change: PreparedToolChange | undefined
    try {
      info = item.targetInfo?.(args) ?? item.info
      call.tool = info
      if (this.permissions.blocked(call, info)) return this.blockApproval(call, '用户已拒绝本轮此工具的后续调用', undefined, signal)
      const targets = item.resolveTargets?.(args)
      let target = targets?.[0]
      if (targets && !target) throw new ToolError('没有匹配的对象，请核对对象类型和名称。')
      if (targets && targets.length > 1) {
        call.scope = '选择本次操作的对象'
        call.targetChoices = targets.map(({ id, label, hint }) => ({ id, label, hint }))
        const decision = await this.permissions.wait(call, signal)
        delete call.targetChoices
        if (!decision.allow) return this.blockApproval(call, '未选择对象，本次调用未执行', decision.reason, signal)
        target = targets.find(t => t.id === decision.choice)!
      }
      if (target) {
        args = target.args
        targetId = target.id
      }
      const imageInput = 'prepareChange' in item.tool ? item.tool.imageInput?.(args) : undefined
      if (imageInput?.resourceId && imageInput.url) throw new ToolError('配置图片不能同时指定资源 ID 和远程地址。')
      if (imageInput?.url && this.submittedImages.length) throw new ToolError('本轮已有附图，不能同时指定远程图片地址。要使用附图，请省略图片地址后重新提议。')
      const description = await item.scope(args)
      const scope = target ? `${target.label} · ${target.id.slice(-8)} — ${description}` : description
      if ('execute' in item.tool) policy = await item.tool.approvalPolicy?.(args, target) ?? policy
      else if (item.repeatForTarget && target) policy = { notice: item.repeatForTarget.notice, rules: [
        { range: 'resource', durations: ['run'], identity: [], label: item.repeatForTarget.label, scope },
      ] }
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
          const decision = await this.permissions.wait(call, signal)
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
      if (error instanceof LocalPreviewError) call.localError = error.message
      call.result = signal?.aborted ? '调用已取消' : error instanceof LocalPreviewError ? '无法准备文件预览，请用户在本机核对。' : error instanceof ToolError ? error.message : '参数或资源范围不合法，请检查工具配置与路径'
      this.save(call); return { block: true, reason: call.result }
    }
    signal?.throwIfAborted()
    call.args = raw
    if (item.approvalText) call.proposedText = item.approvalText.fields(args)
    const decision = await this.permissions.authorize(call, info, policy, targetId, signal)
    if (!decision.allow) return this.blockApproval(call, '用户未批准执行', decision.reason, signal)
    signal?.throwIfAborted()
    // 只放行审批时解析的工具和参数，不能从执行入口换参或重放。
    this.approved.set(toolCall.id, { name: item.tool.name, args, apply: change?.apply })
    return undefined
  }
  tools(context: Pick<ToolExecutionContext, 'modelAcceptsImages'> = { modelAcceptsImages: false }): AgentTool[] {
    const placeable = new Set(this.resolved.flatMap(({ resourceSlots }) => resourceSlots?.map(({ type }) => type) ?? []))
    const acceptsImageResource = this.resolved.some(({ tool }) => 'imageInput' in tool && tool.imageInput)
    return this.resolved.map(({ tool, approvalText, info, resourceSlots, onResourcesPublished }) => ({ ...tool, execute: async (id, args, signal, update) => {
      signal?.throwIfAborted()
      const approved = this.approved.get(id)
      if (!approved || approved.name !== tool.name) throw new ToolError('本次工具调用未获准或已执行')
      this.approved.delete(id)
      const call = this.calls.get(id)!
      call.status = 'executing'; this.save(call)
      const timeoutController = this.timeoutMilliseconds === undefined ? undefined : new AbortController()
      const timer = timeoutController ? setTimeout(() => timeoutController.abort(), this.timeoutMilliseconds) : undefined
      const combined = timeoutController ? signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal : signal
      try {
        args = approved.args
        let result: ModuleToolResult
        if ('prepareChange' in tool) {
          if (!approved.apply) throw new ToolError('没有已批准的修改，请重新提交')
          result = await approved.apply(combined)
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
        const text = combined?.aborted ? interrupted : toolFailureMessage(error, call.changePreview)
        return { content: [{ type: 'text', text }], details: undefined, isError: true }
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
        args: event.args, scope: '', status: 'preparing', result: '', createdAt: new Date().toISOString() }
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
    this.permissions.settle()
    this.approved.clear()
    for (const call of this.calls.values()) if (call.status === 'executing' || call.status === 'preparing') {
      call.status = call.status === 'executing' ? 'unknown' : 'cancelled'; this.save(call)
    }
  }
}
