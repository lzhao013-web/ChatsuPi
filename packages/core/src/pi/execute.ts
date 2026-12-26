import { runAgentLoop, type AgentTool, type AgentEvent, type AgentEventSink, type AgentLoopConfig } from '@earendil-works/pi-agent-core'
import { isContextOverflow, type Api, type Message, type Model, type SimpleStreamOptions } from '@earendil-works/pi-ai'
import type { RunBudget } from '../contracts/configuration'
import { withCauseDetail } from '@earendil-works/pi-ai/utils/error-body'
import { modelHttpError, modelNetworkError } from './request-error'
import { sanitizeFailureDetail } from './failure-diagnostic'
import { requestsTurnEnd } from './tool-turn'
import { assistantDisplay } from './messages'
import { withOutputCarrier } from './output-carrier'
import { nonStreamingHint, type ModelStreamFn, type NonStreamingMismatch } from './non-streaming'
import type { OutputCarrierResponse, ToolInfo } from '../contracts/tools'

export interface RunLimit { kind: 'requests' | 'calls' | 'milliseconds' | 'requestMilliseconds'; used: number; maximum: number }
export type ExecutionResult =
  | { status: 'succeeded'; text: string; stopReason: 'stop' | 'toolUse' }
  | { status: 'failed'; text: string; error: 'provider'; hint?: string }
  | { status: 'failed'; text: string; error: 'unsupported-response' | 'execution' | 'output-limit' | 'missing-reply' }
  | { status: 'failed'; text: string; error: 'limit'; limit: RunLimit }
  | { status: 'cancelled'; text: string }
export interface ModelFailureDiagnostic {
  kind: 'provider' | 'execution'
  requests: number
  detail?: string
  stopReason?: string
}
export interface ExecuteInput {
  messages: readonly Message[]; model: Model<Api>; signal: AbortSignal
  options: Pick<SimpleStreamOptions, 'sessionId' | 'apiKey' | 'temperature' | 'maxTokens' | 'reasoning' | 'onPayload' | 'onProviderStreamEvent' | 'headers' | 'fetch'>
  streamFn: ModelStreamFn
  onRequestStart?: () => void
  outputCarrier?: { tool: ToolInfo; onResponse: (response: OutputCarrierResponse) => void }
  budget?: RunBudget
  promptCacheSessionId?: string
  tools?: AgentTool[]; beforeToolCall?: AgentLoopConfig['beforeToolCall']
  terminalTool?: string
  requireReplyText?: boolean
  completedText?: string
  priorUsage?: { requests: number; calls: number; milliseconds: number }
  onUsage?: (usage: { requests: number; calls: number; milliseconds: number }) => void
  onEvent?: (event: AgentEvent, requestDurationMs?: number) => ReturnType<AgentEventSink>
  onFailure?: (diagnostic: ModelFailureDiagnostic) => void
  diagnosticKey?: () => string | undefined
}

export function formatRunLimit(limit: RunLimit): string {
  const detail = limit.kind === 'milliseconds' || limit.kind === 'requestMilliseconds' ? `${limit.kind === 'milliseconds' ? '运行时间' : '单次模型请求时间'}已达 ${limit.used / 1000}/${limit.maximum / 1000} 秒`
    : `${limit.kind === 'requests' ? '模型请求' : '工具调用'}已达 ${limit.used}/${limit.maximum} 次`
  return `${detail}，已停止。已发生的工具操作不会回滚。`
}

function budgetNotice(budget: RunBudget, requests: number, calls: number, milliseconds: number, terminalTool?: string): string {
  const count = (used: number, maximum: number | undefined) => maximum === undefined ? `${used} 次，上限未设置` : `${used}/${maximum} 次`
  return [
    '[本次运行预算]',
    `模型请求已用 ${count(requests, budget.requests)}（含本次请求）。`,
    `工具调用已用 ${count(calls, budget.calls)}。按进入处理计数，包含拒绝、失败或取消的调用，批量调用逐个计数。`,
    `已运行 ${milliseconds / 1000}${budget.milliseconds === undefined ? ' 秒，上限未设置' : `/${budget.milliseconds / 1000} 秒`}。时间包含等待授权，仅为本次请求发出时的快照，不会实时更新。`,
    `单次模型请求超时：${budget.requestMilliseconds === undefined ? '未设置' : `${budget.requestMilliseconds / 1000} 秒`}。本次请求刚开始计时，包含等待响应和流式输出。`,
    `单工具执行超时：${budget.toolMilliseconds === undefined ? '未设置' : `${budget.toolMilliseconds / 1000} 秒`}。每次执行单独计时，不包含等待授权。当前没有正在执行的工具。`,
    '请根据剩余预算安排操作，预留最终回答的机会。执行器会强制停止超限操作，已发生的工具操作不会回滚。',
    ...(requests === budget.requests ? [terminalTool ? `这是唯一一次请求。请调用 ${terminalTool} 提交结果。不会再有模型请求。`
      : '这是最后一次模型请求。请直接完成回答。只在所需正文已交付且不依赖本批结果时，才用 end_turn 收尾。如果来不及等工具结果，不要提前声称操作已完成。不会再有模型请求。'] : []),
    ...(calls === budget.calls ? ['工具调用预算已用完。请直接给出最终回答，不要再调用工具。'] : []),
    '[/本次运行预算]',
  ].join('\n')
}

/** 每次调用只有一份初始上下文，后续工具循环由 pi 调度。 */
export async function executeOnce(input: ExecuteInput): Promise<ExecutionResult> {
  let text = input.completedText ?? '', previousText = '', endedWithTools = false, requests = input.priorUsage?.requests ?? 0, calls = input.priorUsage?.calls ?? 0, limited: RunLimit | undefined
  if (input.signal.aborted) return { status: 'cancelled', text }
  const budget = { ...input.budget }
  const hasBudget = Object.values(budget).some((value) => value !== undefined)
  let requestTimer: ReturnType<typeof setTimeout> | undefined, requestStartedAt = 0
  const startedAt = performance.now()
  const elapsed = () => (input.priorUsage?.milliseconds ?? 0) + Math.floor(performance.now() - startedAt)
  const controller = new AbortController()
  const signal = AbortSignal.any([input.signal, controller.signal])
  const stopForLimit = (kind: RunLimit['kind'], used: number, maximum: number) => {
    limited ??= { kind, used, maximum }
    controller.abort()
  }
  const checkTime = () => {
    if (budget.milliseconds !== undefined && elapsed() >= budget.milliseconds) stopForLimit('milliseconds', elapsed(), budget.milliseconds)
  }
  const timeout = budget.milliseconds === undefined ? undefined : setTimeout(() => stopForLimit('milliseconds', elapsed(), budget.milliseconds!), Math.max(0, budget.milliseconds - elapsed()))
  // 未显式声明 executionMode 的工具默认按串行保护，避免有副作用的工具在并行模式下产生竞态。
  const tools = (input.tools ?? []).map(tool => tool.executionMode ? tool : { ...tool, executionMode: 'sequential' as const })
  let failure: ModelFailureDiagnostic | undefined
  let requestHint: string | undefined
  const request = input.options.fetch ?? fetch
  const fetchModel: NonNullable<ExecuteInput['options']['fetch']> = async (url, init) => {
    try {
      const response = await request(url, init)
      requestHint = response.ok ? undefined : modelHttpError(response.status)
      return response
    } catch (error) {
      requestHint = modelNetworkError(error)
      throw error
    }
  }
  let mismatch: NonStreamingMismatch | undefined
  const streamFn = input.outputCarrier ? withOutputCarrier(input.streamFn, input.outputCarrier.tool, input.outputCarrier.onResponse) : input.streamFn
  try {
    const generated = await runAgentLoop([], { messages: structuredClone([...input.messages]), tools }, {
      ...input.options, model: input.model, convertToLlm: (messages) => messages.filter((message): message is Message => message.role === 'system' || message.role === 'user' || message.role === 'assistant' || message.role === 'toolResult'),
      finishTurn: ({ message, toolResults }) => {
        const lastCall = message.content.findLast((block) => block.type === 'toolCall')
        if (message.stopReason === 'length' || !tools.length || !lastCall) return { action: 'end' }
        const succeeded = toolResults.length > 0 && toolResults.every(result => !result.isError)
        if (succeeded && !signal.aborted) {
          const part = assistantDisplay(message).text
          text = [previousText, part].filter(Boolean).join('\n\n')
        }
        endedWithTools = succeeded && (!input.requireReplyText || !!text.trim()) && (input.terminalTool === lastCall.name || requestsTurnEnd(lastCall.arguments))
        if (endedWithTools) return { action: 'end' }
      },
      beforeToolCall: input.beforeToolCall, toolExecution: 'parallel',
      // 已锁定的 SDK 补丁用 0 关闭内部 HTTP 定时器，整个请求的超时由本执行器管理。
      maxRetries: 0, timeoutMs: 0, disableContinuation: true,
      // 只在调用者提供稳定的会话 ID 时启用短时缓存，不受 Pi 长时缓存环境变量影响。
      ...(input.promptCacheSessionId ? { sessionId: input.promptCacheSessionId, cacheRetention: 'short' } : { cacheRetention: 'none' }),
    }, async (event) => {
      let requestDurationMs: number | undefined
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        clearTimeout(requestTimer); requestTimer = undefined
        requestDurationMs = performance.now() - requestStartedAt
        const used = Math.floor(requestDurationMs)
        if (budget.requestMilliseconds !== undefined && used >= budget.requestMilliseconds) stopForLimit('requestMilliseconds', used, budget.requestMilliseconds)
      }
      if (event.type === 'tool_execution_start') {
        checkTime()
        signal.throwIfAborted()
        if (budget.calls !== undefined && calls >= budget.calls) {
          stopForLimit('calls', calls, budget.calls)
          signal.throwIfAborted()
        }
        calls++
      }
      if (event.type === 'message_start' && event.message.role === 'assistant') previousText = text
      if (!signal.aborted && (event.type === 'message_update' || event.type === 'message_end') && event.message.role === 'assistant') {
        // 工具轮的文字先保留在执行记录，确认整批成功后才纳入回复。
        const pendingTools = event.type === 'message_end' && event.message.stopReason !== 'length' && event.message.content.some(block => block.type === 'toolCall')
        const part = pendingTools ? '' : assistantDisplay(event.message).text
        text = [previousText, part].filter(Boolean).join('\n\n')
      }
      await input.onEvent?.(event, requestDurationMs)
    }, signal, (model, context, options) => {
      checkTime()
      signal.throwIfAborted()
      if (budget.requests !== undefined && requests >= budget.requests) {
        stopForLimit('requests', requests, budget.requests)
        signal.throwIfAborted()
      }
      requests++
      requestStartedAt = performance.now()
      if (budget.requestMilliseconds !== undefined) {
        const maximum = budget.requestMilliseconds
        requestTimer = setTimeout(() => stopForLimit('requestMilliseconds', Math.floor(performance.now() - requestStartedAt), maximum), maximum)
      }
      requestHint = undefined
      mismatch = undefined
      input.onRequestStart?.()
      const requestOptions = { ...options, fetch: fetchModel, onNonStreamingMismatch: (issue: NonStreamingMismatch) => { mismatch = issue } }
      // 只修改本次请求的副本，避免把预算快照累积到工具循环或会话历史中。
      if (hasBudget) {
        const notice = budgetNotice(budget, requests, calls, elapsed(), input.terminalTool)
        const [head, ...rest] = context.messages
        const messages: Message[] = head?.role === 'system'
          ? [{ ...head, content: typeof head.content === 'string' ? `${head.content}\n\n${notice}` : [...head.content, { type: 'text', text: notice }] }, ...rest]
          : [{ role: 'system', content: notice, timestamp: Date.now() }, ...context.messages]
        return streamFn(model, { ...context, messages }, requestOptions)
      }
      return streamFn(model, context, requestOptions)
    })
    checkTime()
    if (input.signal.aborted) return { status: 'cancelled', text }
    if (limited) return { status: 'failed', text, error: 'limit', limit: limited }
    const response = generated.findLast((message) => message.role === 'assistant')
    if (!response) return { status: 'failed', text, error: 'unsupported-response' }
    if (response.stopReason === 'aborted') return { status: 'cancelled', text }
    const overflow = (response.stopReason === 'error' || response.stopReason === 'length') && (
      isContextOverflow(response, input.model.contextWindow > 0 ? input.model.contextWindow : undefined) ||
      /^(?:context_length_exceeded|model_context_window_exceeded)$/i.test(response.rawStopReason ?? '') ||
      /上下文(?:长度|窗口)?(?:超限|过长|超出|超过)|输入(?:长度)?超出上限/u.test(response.errorMessage ?? '')
    )
    if (response.stopReason === 'error' || overflow) {
      failure = { kind: 'provider', requests, detail: response.errorMessage, stopReason: response.rawStopReason }
      if (overflow) {
        return { status: 'failed', text, error: 'provider', hint: '本次输入超过模型上下文窗口或服务请求大小限制。请打开「上下文预览」压缩历史、批量排除大项，或切换到更大窗口的模型后重试。未自动重试。' }
      }
      return { status: 'failed', text, error: 'provider', ...(mismatch ? { hint: nonStreamingHint(mismatch) } : requestHint ? { hint: `${requestHint}未自动重试。` } : {}) }
    }
    if (response.stopReason === 'length') return { status: 'failed', text, error: 'output-limit' }
    if (endedWithTools) return { status: 'succeeded', text, stopReason: 'toolUse' }
    if (response.content.some((block) => block.type === 'toolCall') || response.stopReason !== 'stop') return { status: 'failed', text, error: 'unsupported-response' }
    if (input.requireReplyText && !text.trim()) return { status: 'failed', text: '', error: 'missing-reply' }
    return { status: 'succeeded', text, stopReason: response.stopReason }
  } catch (error) {
    if (input.signal.aborted) return { status: 'cancelled', text }
    if (limited) return { status: 'failed', text, error: 'limit', limit: limited }
    if (input.onFailure) failure = { kind: 'execution', requests, detail: error instanceof Error ? withCauseDetail(error) : typeof error === 'string' ? error : undefined }
    if (requestHint) return { status: 'failed', text, error: 'provider', hint: `${requestHint}未自动重试。` }
    return { status: 'failed', text, error: 'execution' }
  } finally {
    clearTimeout(timeout); clearTimeout(requestTimer)
    input.onUsage?.({ requests, calls, milliseconds: elapsed() })
    if (failure && input.onFailure) {
      const apiKey = input.diagnosticKey?.() ?? input.options.apiKey
      input.onFailure({ ...failure,
        detail: sanitizeFailureDetail(failure.detail, apiKey),
        stopReason: sanitizeFailureDetail(failure.stopReason, apiKey),
      })
    }
  }
}
