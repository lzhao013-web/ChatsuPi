import type { Api, AssistantMessage, SimpleStreamOptions, ThinkingContent } from '@earendil-works/pi-ai'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import { encodeThinkingSignature, parseOpenAIReasoningDetail, OPENAI_COMPLETIONS_REASONING_FIELDS } from '@earendil-works/pi-ai/api/openai-completions-reasoning'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { withCauseDetail } from '@earendil-works/pi-ai/utils/error-body'

export type NonStreamingMismatch = 'event-stream' | 'invalid-response'
export type ModelStreamFn = (model: Parameters<StreamFn>[0], context: Parameters<StreamFn>[1],
  options?: SimpleStreamOptions & { onNonStreamingMismatch?: (issue: NonStreamingMismatch) => void }) => ReturnType<StreamFn>

const messages: Record<NonStreamingMismatch, string> = {
  'event-stream': '接口在非流式模式下仍返回了事件流。请检查接口设置，或将模型配置切回「流式」。',
  'invalid-response': '接口未返回当前协议所需的完整 JSON 响应。请检查接口设置，或将模型配置切回「流式」。',
}
export const nonStreamingHint = (issue: NonStreamingMismatch): string => messages[issue]

type JsonObject = Record<string, unknown>
type Event = { data: JsonObject; event?: string }
type AdaptedResponse = { events: Event[]; thinkingSignature?: string }
const object = (value: unknown): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value)
const project = (value: JsonObject, fields: readonly string[]): JsonObject => Object.fromEntries(fields.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]))

function completions(body: JsonObject): AdaptedResponse | undefined {
  const choice: unknown = Array.isArray(body.choices) ? body.choices[0] : undefined
  if (!object(choice) || !object(choice.message)) return
  const message = choice.message
  if (message.content != null && typeof message.content !== 'string') return
  const delta = project(message, ['content', 'reasoning_opaque', ...OPENAI_COMPLETIONS_REASONING_FIELDS])
  if (message.tool_calls != null) {
    if (!Array.isArray(message.tool_calls)) return
    const calls: JsonObject[] = []
    for (const [index, call] of message.tool_calls.entries()) {
      if (!object(call)) return
      calls.push({ index, id: call.id,
        ...(object(call.function) ? { function: project(call.function, ['name', 'arguments']) } : {}),
        ...(object(call.custom) ? { custom: project(call.custom, ['name', 'input']) } : {}),
      })
    }
    delta.tool_calls = calls
  }
  const details = Array.isArray(message.reasoning_details)
    ? message.reasoning_details.map(parseOpenAIReasoningDetail).filter((detail) => detail !== undefined) : []
  if (message.role !== 'assistant' && Object.keys(delta).length === 0 && !details.length) return
  // 完整响应里的条目已分段，逐条校验后保存，不交给流解析器合并。
  const thinkingSignature = details.length ? encodeThinkingSignature({ kind: 'details', details }) : undefined
  // 已有结构化回放数据时，opaque 不需要进入 Pi 的流式签名计算。
  if (thinkingSignature !== undefined) delete delta.reasoning_opaque
  return { thinkingSignature, events: [{ data: { ...project(body, ['id', 'model', 'usage']), object: 'chat.completion.chunk',
    choices: [{ ...project(choice, ['index', 'finish_reason', 'native_finish_reason', 'usage']), delta }],
  } }] }
}

const namedEvent = (type: string, data: JsonObject = {}): Event => ({ event: type, data: { type, ...data } })
function anthropic(body: JsonObject): AdaptedResponse | undefined {
  if (body.type !== 'message' || !Array.isArray(body.content) || !object(body.usage) || typeof body.stop_reason !== 'string') return
  const events = [namedEvent('message_start', { message: { ...body, content: [], stop_reason: null } })]
  for (const [index, block] of body.content.entries()) {
    if (!object(block)) return
    events.push(namedEvent('content_block_start', { index, content_block: block.type === 'tool_use' ? { ...block, input: {} } : block }))
    if (block.type === 'tool_use') {
      if (!object(block.input)) return
      events.push(namedEvent('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } }))
    }
    events.push(namedEvent('content_block_stop', { index }))
  }
  events.push(namedEvent('message_delta', { delta: { stop_reason: body.stop_reason, stop_details: body.stop_details }, usage: body.usage }), namedEvent('message_stop'))
  return { events }
}

function responses(body: JsonObject): AdaptedResponse | undefined {
  if (body.status !== 'completed' && body.status !== 'incomplete' && body.status !== 'failed') return
  if (!Array.isArray(body.output) && body.status !== 'failed') return
  const events: Event[] = []
  if (Array.isArray(body.output)) for (const [index, item] of body.output.entries()) {
    if (!object(item)) return
    events.push({ data: { type: 'response.output_item.done', output_index: index, item } })
  }
  events.push({ data: { type: `response.${body.status}`, response: body } })
  return { events }
}

function google(body: JsonObject): AdaptedResponse | undefined {
  if (body.candidates !== undefined && !Array.isArray(body.candidates)) return
  if (Array.isArray(body.candidates) || object(body.promptFeedback) || object(body.usageMetadata) || typeof body.responseId === 'string' || typeof body.modelVersion === 'string') {
    return { events: [{ data: body }] }
  }
}

const protocols: Partial<Record<Api, (body: JsonObject) => AdaptedResponse | undefined>> = {
  'openai-completions': completions, 'openai-responses': responses, 'anthropic-messages': anthropic,
  'google-generative-ai': google, 'google-vertex': google,
}

function providerErrorEvents(api: Api, error: JsonObject): Event[] {
  if (api === 'anthropic-messages') return [namedEvent('error', { error })]
  if (api === 'openai-responses') return [{ data: { type: 'response.failed', response: { status: 'failed', error } } }]
  if ((api === 'google-generative-ai' || api === 'google-vertex') && !(typeof error.code === 'number' && error.code >= 400 && error.code < 600)) {
    // Google SDK 的事件错误必须带 4xx/5xx code。中转缺少该字段时仍保留真实错误，不猜测状态码。
    throw new Error(typeof error.message === 'string' && error.message ? error.message : JSON.stringify(error))
  }
  return [{ data: { error } }]
}

function eventResponse(response: Response, events: Event[]): Response {
  const wire = events.map(({ event, data }) => `${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`).join('')
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete('content-encoding')
  headers.set('content-type', 'text/event-stream')
  return new Response(wire, { status: response.status, headers })
}

function restoreThinking(message: AssistantMessage, thinkingSignature: string): AssistantMessage {
  const first = message.content.find((block) => block.type === 'thinking')
  if (first) return { ...message, content: message.content.map((block) => block === first ? { ...first, thinkingSignature } : block) }
  const thinking: ThinkingContent = { type: 'thinking', thinking: '', thinkingSignature }
  return { ...message, content: [thinking, ...message.content] }
}

/** 只在模型请求边界改为非流式。收到完整 JSON 后，才向 Pi 交付结果。 */
export function withNonStreaming(api: Api, streamFn: StreamFn): ModelStreamFn {
  const adapt = protocols[api]
  if (!adapt) throw new Error('应用尚未适配此模型协议的非流式请求，请在模型配置中切回「流式」。')
  const usesGoogleEndpoint = api === 'google-generative-ai' || api === 'google-vertex'
  return (model, context, options) => {
    const { fetch: transport = globalThis.fetch, onPayload, onNonStreamingMismatch, ...rest } = options ?? {}
    const output = new AssistantMessageEventStream()
    const started = Date.now()
    let thinkingSignature: string | undefined
    const fail = (status: number, issue: NonStreamingMismatch): never => {
      if (issue === 'event-stream' || status === 200) {
        onNonStreamingMismatch?.(issue)
        throw new Error(nonStreamingHint(issue))
      }
      throw new Error(`HTTP ${status} 未返回可解析的生成结果。`)
    }
    const adjustPayload = (payload: JsonObject) => {
      if (usesGoogleEndpoint) return
      payload.stream = false
      delete payload.stream_options
      delete payload.tool_stream
    }
    void (async () => {
      try {
        const source = await streamFn(model, context, { ...rest, fetch: async (input, init) => {
          if (typeof init?.body !== 'string') throw new Error('无法转换模型请求体为非流式请求。')
          const body: JsonObject = JSON.parse(init.body)
          let target = input
          if (usesGoogleEndpoint) {
            const url = new URL(String(input))
            if (!url.pathname.endsWith(':streamGenerateContent')) throw new Error('无法识别 Google 文本生成请求地址。')
            url.pathname = url.pathname.replace(/:streamGenerateContent$/, ':generateContent')
            url.searchParams.delete('alt')
            target = url
          }
          adjustPayload(body)
          const override = await onPayload?.(body, model)
          const payload = override === undefined ? body : override as JsonObject
          adjustPayload(payload)
          const headers = new Headers(init.headers)
          headers.delete('content-length')
          headers.set('accept', 'application/json')
          const response = await transport(target, { ...init, headers, body: JSON.stringify(payload) })
          if (!response.ok) return response
          if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'text/event-stream') {
            void response.body?.cancel().catch(() => {})
            return fail(response.status, 'event-stream')
          }
          const value: unknown = await response.json().catch((error: unknown) => {
            if (error instanceof SyntaxError) return fail(response.status, 'invalid-response')
            throw error
          })
          options?.signal?.throwIfAborted()
          if (!object(value)) return fail(response.status, 'invalid-response')
          if (object(value.error)) return eventResponse(response, providerErrorEvents(api, value.error))
          if (typeof value.error === 'string' && value.error) return eventResponse(response, providerErrorEvents(api, { message: value.error }))
          const adapted = adapt(value)
          if (!adapted) return fail(response.status, 'invalid-response')
          thinkingSignature = adapted.thinkingSignature
          return eventResponse(response, adapted.events)
        } })
        const final = await source.result()
        output.end(thinkingSignature !== undefined && final.stopReason !== 'error' && final.stopReason !== 'aborted' ? restoreThinking(final, thinkingSignature) : final)
      } catch (error) {
        const stopReason = options?.signal?.aborted ? 'aborted' : 'error'
        output.end({ role: 'assistant', api: model.api, provider: model.provider, model: model.id, content: [], timestamp: started, stopReason,
          errorMessage: error instanceof Error ? withCauseDetail(error) : String(error),
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        })
      }
    })()
    return output
  }
}
