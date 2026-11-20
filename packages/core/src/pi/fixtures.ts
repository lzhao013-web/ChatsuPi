import type { AssistantMessage, Message, Model } from '@earendil-works/pi-ai'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'

export const testModel: Model<'openai-completions'> = {
  id: 'test-model', name: 'Test', api: 'openai-completions', provider: 'test',
  baseUrl: 'https://model.invalid/v1', reasoning: false, input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32_768, maxTokens: 1024,
}
export function assistant(text = '测试输出'): AssistantMessage {
  return {
    role: 'assistant', content: [{ type: 'text', text }], api: testModel.api, provider: testModel.provider,
    model: testModel.id, stopReason: 'stop', timestamp: 1,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  }
}
export function inputMessages(): Message[] {
  return [{ role: 'system', content: '已覆盖的指令', timestamp: 1 },
    { role: 'user', content: '已编辑的问题', timestamp: 2 }]
}
export function responseStream(message = assistant()): AssistantMessageEventStream {
  const stream = new AssistantMessageEventStream()
  stream.push({ type: 'start', partial: message })
  const text = message.content.filter((part) => part.type === 'text').map((part) => part.text).join('')
  stream.push({ type: 'text_delta', contentIndex: 0, delta: text, partial: message })
  if (message.stopReason === 'error' || message.stopReason === 'aborted') {
    stream.push({ type: 'error', reason: message.stopReason, error: message })
  } else {
    stream.push({ type: 'done', reason: message.stopReason === 'length' ? 'length' : 'stop', message })
  }
  return stream
}
