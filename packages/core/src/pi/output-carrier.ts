import type { AssistantMessage, ToolCall, Tool } from '@earendil-works/pi-ai'
import type { ModelStreamFn } from './non-streaming'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { OutputCarrierResponse } from '../contracts/tools'

function carriedText(call: ToolCall): string | undefined {
  const value = call.arguments.display_stream
  return typeof value === 'string' ? value : undefined
}

function restore(message: AssistantMessage, name: string, final: boolean): AssistantMessage {
  const own = message.content.filter((block): block is ToolCall => block.type === 'toolCall' && block.name === name)
  let text = message.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('')
  for (const call of own) {
    const value = carriedText(call)
    if (value !== undefined && value.length >= text.length) text = value
  }
  const content = message.content.filter((block) => block.type !== 'text' && !(block.type === 'toolCall' && block.name === name))
  if (text) content.push({ type: 'text', text })
  const hasRealCalls = content.some((block) => block.type === 'toolCall')
  const invalid = final && own.some((call) => call.argumentsError || carriedText(call) === undefined)
  return { ...message, content,
    stopReason: invalid && (message.stopReason === 'toolUse' || message.stopReason === 'stop') ? 'error'
      : message.stopReason === 'toolUse' && !hasRealCalls ? 'stop' : message.stopReason,
    ...(invalid ? { errorMessage: '正文传输工具未返回有效的 display_stream 字符串' } : {}),
  }
}

/** 在 pi 的供应商流与工具循环之间还原正文。只识别本次声明的唯一名称。 */
export function withOutputCarrier(streamFn: ModelStreamFn, tool: Tool, onResponse?: (response: OutputCarrierResponse) => void): ModelStreamFn {
  return (model, context, options) => {
    const messages = structuredClone(context.messages)
    const declaration = { name: tool.name, description: tool.description, parameters: tool.parameters }
    const head = messages[0]
    if (head?.role === 'system') head.toolsAdded = [...head.toolsAdded ?? [], declaration]
    else messages.unshift({ role: 'system', content: '', toolsAdded: [declaration], timestamp: Date.now() })
    const output = new AssistantMessageEventStream()
    let latest: AssistantMessage | undefined
    void (async () => {
      try {
        const source = await streamFn(model, { ...context, messages }, options)
        let previousText = ''
        for await (const event of source) {
          if (event.type === 'done' || event.type === 'error') continue
          const partial = restore(event.partial, tool.name, false)
          latest = partial
          if (event.type === 'start') { output.push({ type: 'start', partial }); continue }
          // 使用 SDK 已增量解码的参数，不重复解析 SSE 或未闭合 JSON。
          const text = partial.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('')
          if (event.type.startsWith('thinking_')) {
            output.push({ ...event, contentIndex: partial.content.indexOf(event.partial.content[event.contentIndex]), partial })
          } else if (event.type.startsWith('toolcall_') && event.partial.content[event.contentIndex]?.type === 'toolCall'
            && (event.partial.content[event.contentIndex] as ToolCall).name !== tool.name) {
            output.push({ ...event, contentIndex: partial.content.indexOf(event.partial.content[event.contentIndex]), partial })
          } else {
            const delta = text.startsWith(previousText) ? text.slice(previousText.length) : ''
            output.push({ type: 'text_delta', contentIndex: Math.max(0, partial.content.findIndex((block) => block.type === 'text')), delta, partial })
          }
          previousText = text
        }
        const raw = await source.result()
        onResponse?.({ stopReason: raw.stopReason, calls: structuredClone(raw.content.filter((block): block is ToolCall => block.type === 'toolCall' && block.name === tool.name)),
          text: raw.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('') })
        const message = restore(raw, tool.name, true)
        if (message.stopReason === 'error' || message.stopReason === 'aborted') output.push({ type: 'error', reason: message.stopReason, error: message })
        else output.push({ type: 'done', reason: message.stopReason === 'length' ? 'length' : message.stopReason === 'toolUse' ? 'toolUse' : 'stop', message })
      } catch (error) {
        // 让执行器保留网络异常的诊断，不把流中断伪装成成功。
        const message: AssistantMessage = { role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), ...latest,
          stopReason: options?.signal?.aborted ? 'aborted' : 'error', errorMessage: error instanceof Error ? error.message : '正文传输失败',
          content: latest?.content ?? [], usage: latest?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }
        output.push({ type: 'error', reason: message.stopReason === 'aborted' ? 'aborted' : 'error', error: message })
      }
    })()
    return output
  }
}
