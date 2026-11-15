import type { Api, Message, Model } from '@earendil-works/pi-ai'
import type { InputMessage } from '../contracts/chat'

export function toPiMessages(messages: InputMessage[], model: Model<Api>): Message[] {
  return messages.map((message): Message => {
    if (message.native) return structuredClone(message.native)
    if (message.role === 'toolResult') throw new Error('工具结果缺少原生协议记录')
    return message.role === 'assistant' ? {
    role: 'assistant', content: [{ type: 'text', text: message.content }],
    api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: 'stop',
    // 手工历史没有模型用量，此结构仅满足 pi 的输入协议，不作为实际用量展示。
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  } : { role: message.role, content: message.content, timestamp: Date.now() }
  })
}

export function requestFields(payload: unknown): string {
  const body = payload as Record<string, unknown>
  const input = Object.fromEntries(['model', 'system', 'messages', 'max_tokens', 'max_completion_tokens', 'temperature', 'stream', 'tools', 'tool_choice']
    .filter((key) => key in body).map((key) => [key, body[key]]))
  return JSON.stringify(input, null, 2)
}
