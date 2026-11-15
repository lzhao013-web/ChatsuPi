import { runAgentLoop, type StreamFn, type AgentTool, type AgentEventSink, type AgentLoopConfig } from '@earendil-works/pi-agent-core'
import type { Api, AssistantMessage, Message, Model, SimpleStreamOptions } from '@earendil-works/pi-ai'

export const RUN_LIMITS = { requests: 8, calls: 16, milliseconds: 180_000, toolMilliseconds: 20_000 } as const
export type ExecutionResult =
  | { status: 'succeeded'; text: string; stopReason: 'stop' | 'length' }
  | { status: 'failed'; text: string; error: 'provider' | 'unsupported-response' | 'execution' | 'limit' }
  | { status: 'cancelled'; text: string }
export interface ExecuteInput {
  messages: readonly Message[]; model: Model<Api>; signal: AbortSignal
  options: Pick<SimpleStreamOptions, 'apiKey' | 'temperature' | 'maxTokens' | 'onPayload' | 'fetch' | 'headers'>
  streamFn: StreamFn; onText: (text: string) => void
  tools?: AgentTool[]; beforeToolCall?: AgentLoopConfig['beforeToolCall']; onEvent?: AgentEventSink
}
const textOf = (message: AssistantMessage): string => message.content.filter((block) => block.type === 'text').map((block) => block.text).join('')

/** 每次调用只有一份初始上下文，后续工具循环由 pi 调度。 */
export async function executeOnce(input: ExecuteInput): Promise<ExecutionResult> {
  let text = '', requests = 0, calls = 0, limited = false
  if (input.signal.aborted) return { status: 'cancelled', text }
  const controller = new AbortController()
  const signal = AbortSignal.any([input.signal, controller.signal])
  const timeout = setTimeout(() => { limited = true; controller.abort() }, RUN_LIMITS.milliseconds)
  const tools = input.tools ?? []
  try {
    const generated = await runAgentLoop([], { messages: structuredClone([...input.messages]), tools }, {
      ...input.options, model: input.model, convertToLlm: (messages) => messages.filter((message): message is Message => message.role === 'system' || message.role === 'user' || message.role === 'assistant' || message.role === 'toolResult'),
      finishTurn: ({ message }) => !tools.length || !message.content.some((block) => block.type === 'toolCall') ? { action: 'end' } : undefined,
      beforeToolCall: input.beforeToolCall, toolExecution: 'sequential',
      maxRetries: 0, timeoutMs: 60_000, disableContinuation: true, cacheRetention: 'none',
    }, async (event) => {
      if (event.type === 'tool_execution_start' && ++calls > RUN_LIMITS.calls) { limited = true; controller.abort(); throw new Error('tool limit') }
      if (event.type === 'message_start' && event.message.role === 'assistant') { text = ''; input.onText(text) }
      if (!signal.aborted && event.type === 'message_update' && event.message.role === 'assistant') {
        text = textOf(event.message); input.onText(text)
      }
      await input.onEvent?.(event)
    }, signal, (model, context, options) => {
      signal.throwIfAborted()
      if (++requests > (tools.length ? RUN_LIMITS.requests : 1)) { limited = true; controller.abort(); throw new Error('request limit') }
      return input.streamFn(model, context, options)
    })
    if (input.signal.aborted) return { status: 'cancelled', text }
    if (limited) return { status: 'failed', text, error: 'limit' }
    const response = generated.findLast((message) => message.role === 'assistant')
    if (!response) return { status: 'failed', text, error: 'unsupported-response' }
    text = textOf(response)
    if (response.stopReason === 'aborted') return { status: 'cancelled', text }
    if (response.stopReason === 'error') return { status: 'failed', text, error: 'provider' }
    if (response.content.some((block) => block.type === 'toolCall') || (response.stopReason !== 'stop' && response.stopReason !== 'length')) return { status: 'failed', text, error: 'unsupported-response' }
    return { status: 'succeeded', text, stopReason: response.stopReason }
  } catch {
    return input.signal.aborted ? { status: 'cancelled', text } : { status: 'failed', text, error: limited ? 'limit' : 'execution' }
  } finally { clearTimeout(timeout) }
}
