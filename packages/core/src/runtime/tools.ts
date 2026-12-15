import { randomUUID } from 'node:crypto'
import type { AgentEvent, AgentLoopConfig, AgentTool } from '@earendil-works/pi-agent-core'
import { withCauseDetail } from '@earendil-works/pi-ai/utils/error-body'
import type { MessageImage, ToolGrant, ToolUpdate } from '../contracts/chat'
import { isMemoryWrite } from './memory'
import type { MainTool } from '../context/tools'
import type { ToolCallRecord, ToolGroup, ToolInfo, RunStep, OutputCarrierResponse } from '../contracts/tools'
import { ToolPermissions, type PermissionContext } from './tool-permissions'
import { LocalPreviewError, ToolError, type ToolPolicy, type ToolFailureCode, type ModuleToolResult, type PreparedToolChange, type ToolExecutionContext } from '../modules/registry'
import { ToolStore } from '../storage/tool-store'
import { sanitizeFailureDetail } from '../pi/failure-diagnostic'
import { assistantDisplay } from '../pi/messages'
import { businessArguments } from '../pi/tool-turn'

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
  private readonly callsNeedingRefresh = new Set<string>()
  readonly permissions: ToolPermissions
  private readonly approved = new Map<string, { name: string; args: unknown; apply?: PreparedToolChange['apply'] }>()
  constructor(private readonly store: ToolStore, private readonly sessionId: string, private readonly runId: string,
    private readonly resolved: MainTool[], private readonly notify: (update: ToolUpdate) => void,
    notifyApproval: (callId: string, pending: boolean, approvalId: string) => void, context: PermissionContext, private readonly timeoutMilliseconds?: number,
    private readonly attachments: readonly MessageImage[] = [],
    private readonly fetchImage?: (url: string, signal?: AbortSignal, onProgress?: (loaded: number, total: number | null) => void) => Promise<string>, private readonly submittedImages: readonly MessageImage[] = [],
    private readonly hiddenMessages: readonly string[] = []) {
    this.permissions = new ToolPermissions(store, sessionId, context, (call, grant) => this.save(call, grant), notifyApproval)
  }
  private resource(id: string) {
    const resource = this.store.resource(this.sessionId, id)
    return resource && !this.hiddenMessages.includes(resource.messageId) ? resource : undefined
  }
  private save(call: ToolCallRecord, grant?: ToolGrant): void {
    this.store.saveCall(call)
    const refresh = this.callsNeedingRefresh.delete(call.callId) || isMemoryWrite(call)
    this.notify({ kind: 'call', call: { ...call }, grant, ...(refresh && { refresh: true as const }) })
  }
  private saveStep(step: RunStep): void {
    this.store.saveStep(step)
    this.notify({ kind: 'step', step })
  }
  private failure(call: Pick<ToolCallRecord, 'name'>, code: ToolFailureCode, message: string) {
    const item = this.resolved.find(t => t.tool.name === call.name)
    return item?.failureFormat === 'json' ? JSON.stringify({ status: code, message }) : message
  }
  private blockApproval(call: ToolCallRecord, message: string, reason?: string, signal?: AbortSignal) {
    call.status = signal?.aborted ? 'cancelled' : 'denied'
    call.result = this.failure(call, call.status, reason && call.status === 'denied' ? `${message}\n用户拒绝理由：${reason}` : message)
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
      if (targets && !target) throw new ToolError('没有匹配的对象，请核对对象类型和名称。', { code: 'target_not_found' })
      if (targets && targets.length > 1) {
        call.scope = '选择本次操作的对象'
        call.targetChoices = targets.map(({ id, label, hint }) => ({ id, label, hint }))
        const decision = await this.permissions.requestApproval(call, signal)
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
        const check = item.tool.preparationCheck?.(args)
        if (check) {
          call.scope = target ? `${target.label} · ${target.id.slice(-8)} — ${check.scope}` : check.scope
          const permission = await this.permissions.requestApproval(call, signal, [], { rules: [], notice: check.notice, onceLabel: check.onceLabel })
          if (!permission.allow) return this.blockApproval(call, '未允许检查，本次调用未执行', permission.reason, signal)
          delete call.authorization
          signal?.throwIfAborted()
        }
        let imageId: string | undefined
        if (imageInput?.resourceId) {
          const content = this.resource(imageInput.resourceId)?.content
          imageId = content?.kind === 'image' ? content.value : this.attachments.find(i => i.resourceId === imageInput.resourceId)?.assetId
          if (!imageId) throw new ToolError('请使用当前上下文附图或本会话工具结果中的图片资源 ID。请核对 resourceId。')
        } else if (imageInput && !imageInput.url) {
          const candidates = this.submittedImages.length ? this.submittedImages : this.attachments
          if (candidates.length > 1) throw new ToolError('有多张可用的消息附图，请按用户要求填写对应图片的 resourceId。')
          imageId = candidates[0]?.assetId
        }
        if (imageInput && !imageId) {
          call.scope = scope
          call.imageRequest = imageInput
          const decision = await this.permissions.requestApproval(call, signal)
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
      call.status = signal?.aborted ? 'cancelled' : 'prepareChange' in item.tool || item.failureFormat === 'json' ? 'failed' : 'denied'
      if (error instanceof LocalPreviewError) call.localError = error.message
      const message = signal?.aborted ? '调用已取消' : error instanceof LocalPreviewError ? '无法准备文件预览，请用户在本机核对。' : error instanceof ToolError ? error.message : '参数或资源范围不合法，请检查工具配置与路径'
      const code = error instanceof ToolError ? error.code ?? 'invalid_arguments' : 'failed'
      call.result = this.failure(call, signal?.aborted ? 'cancelled' : code, message)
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
  private withArgumentCheck({ tool, validateArguments }: MainTool) {
    if (!validateArguments) return tool
    return { ...tool, prepareArguments: (raw: unknown) => {
      try { validateArguments(businessArguments(raw)) }
      catch (error) {
        if (error instanceof ToolError) throw new Error(this.failure(tool, 'invalid_arguments', error.message))
        throw new Error(this.failure(tool, 'failed', '工具参数校验失败'))
      }
      return tool.prepareArguments ? tool.prepareArguments(raw) : raw
    } }
  }
  tools(context: Pick<ToolExecutionContext, 'modelAcceptsImages'> = { modelAcceptsImages: false }): AgentTool[] {
    const placeable = new Set(this.resolved.flatMap(({ resourceSlots }) => resourceSlots?.map(({ type }) => type) ?? []))
    const acceptsImageResource = this.resolved.some(({ tool }) => 'imageInput' in tool && tool.imageInput)
    return this.resolved.map(item => ({ ...this.withArgumentCheck(item), execute: async (id, args, signal, update) => {
      const { tool, approvalText, info, resourceSlots, onResourcesPublished } = item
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
          if (call.changePreview?.kind === 'configuration') this.callsNeedingRefresh.add(id)
          result = await approved.apply(combined)
        } else {
          const toolContext = resourceSlots ? { ...context, placeResource: (resourceId: string, slot: string) => {
            const resource = this.resource(resourceId)
            if (!resource) {
              const image = this.attachments.find(i => i.resourceId === resourceId)
              if (!image) throw new ToolError('请使用当前上下文附图或本会话工具结果中的资源 ID。')
              const target = resourceSlots.find(s => s.slot === slot && s.type === 'image')
              if (!target) throw new ToolError('投递位置不存在，或不接收图片。')
              combined?.throwIfAborted()
              this.store.publish(this.runId, info.instanceId, [{ label: target.label, slot, content: { kind: 'image', value: image.assetId } }])
              this.callsNeedingRefresh.add(id)
              return
            }
            if (!resourceSlots.some(target => target.slot === slot && target.type === resource.content.kind)) {
              throw new ToolError('投递位置不存在，或不接收这种资源。资源仍按默认方式展示。')
            }
            combined?.throwIfAborted()
            if (resource.versionKey === this.runId) this.store.placeResource(this.sessionId, resourceId, { instanceId: info.instanceId, slot })
            else this.store.publish(this.runId, info.instanceId, [{ label: resource.label, slot, content: resource.content }])
            this.callsNeedingRefresh.add(id)
          } } : context
          result = call.approvedText && approvalText ? await approvalText.execute(id, args, call.approvedText, combined!, toolContext) : await tool.execute(id, args, combined, update, toolContext)
        }
        combined?.throwIfAborted()
        const { resources, ...modelResult } = result
        if (resources?.length && !result.isError) {
          for (const resource of resources) if (resource.slot !== undefined &&
            !resourceSlots?.some(target => target.slot === resource.slot && target.type === resource.content.kind)) {
            throw new ToolError('投递位置不存在，或不接收这种资源。')
          }
          const published = this.store.publish(this.runId, info.instanceId, resources)
          this.callsNeedingRefresh.add(id)
          const notes: string[] = []
          const ownResourceNote = onResourcesPublished?.(published)
          if (ownResourceNote) notes.push(ownResourceNote)
          if (acceptsImageResource) {
            const images: { id: string; label: string }[] = []
            for (const { id, label, content } of published) if (content.kind === 'image') {
              images.push({ id, label })
            }
            if (images.length) notes.push(`本会话可用于配置图片预览的资源：${JSON.stringify(images)}`)
          }
          if (placeable.size) {
            const references = published.filter(resource => placeable.has(resource.content.kind) && !resource.placement)
            if (references.length) notes.push(`本会话可投递的资源（仅用于展示）：${JSON.stringify(references.map(({ id, label, content }) => ({ id, label, type: content.kind })))}`)
          }
          if (notes.length) return { ...modelResult, content: [...modelResult.content, ...notes.map(text => ({ type: 'text' as const, text }))] }
        }
        return modelResult
      } catch (error) {
        if (combined?.aborted) call.status = 'unknown'
        const interrupted = timeoutController?.signal.aborted && !signal?.aborted
          ? `工具执行达到 ${this.timeoutMilliseconds! / 1000} 秒超时上限，结果未知，不能据此认定外部操作未发生`
          : '工具已取消，结果未知，不能据此认定外部操作未发生'
        const code = error instanceof ToolError ? error.code ?? 'failed' : 'failed'
        const text = this.failure(call, combined?.aborted ? 'unknown' : code, combined?.aborted ? interrupted : toolFailureMessage(error, call.changePreview))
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
      this.saveStep(step)
    } else if (event.type === 'tool_execution_start') {
      if (this.calls.has(event.toolCallId)) throw new Error('同一次运行重复使用工具调用 ID')
      const call: ToolCallRecord = { runId: this.runId, step: this.sequence, callId: event.toolCallId, name: event.toolName,
        tool: this.resolved.find((item) => item.tool.name === event.toolName)?.info ?? null,
        args: event.args, scope: '', status: 'preparing', result: '', createdAt: new Date().toISOString() }
      this.calls.set(call.callId, call); this.save(call)
    } else if (event.type === 'tool_execution_end') {
      const call = this.calls.get(event.toolCallId)!
      // Pi 的参数校验先于 beforeToolCall，失败时会直接用这里的结果构造下一次模型输入。
      if (event.isError && call.status === 'preparing' && this.resolved.some(t => t.tool.name === call.name && t.failureFormat === 'json')) {
        const part = event.result.content[0]
        if (part?.type === 'text' && part.text.startsWith('Validation failed for tool ')) {
          part.text = this.failure(call, 'invalid_arguments', part.text.split('\n\nReceived arguments:')[0])
        }
      }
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
      this.notify({ kind: 'group', group: { ...group } })
    }
  }
  private omitPendingText(): void {
    const step = this.pendingStep
    this.pendingStep = undefined
    if (!step?.text) return
    const omitted = { ...step, toolTextOmitted: true as const }
    delete omitted.textInReply
    this.saveStep(omitted)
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
