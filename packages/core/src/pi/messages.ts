import type { Api, AssistantMessage, Message, Model } from '@earendil-works/pi-ai'
import type { InputMessage } from '../contracts/chat'

export function assistantDisplay(message: AssistantMessage): { text: string; thinking: string } {
  return {
    text: message.content.filter((block) => block.type === 'text').map((block) => block.text).join(''),
    thinking: message.content.filter((block) => block.type === 'thinking').filter((block) => !block.redacted).map((block) => block.thinking).join('\n'),
  }
}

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
  const input = Object.fromEntries([
    'model', 'system', 'messages', 'input', 'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'temperature', 'stream',
    'thinking', 'output_config', 'reasoning_effort', 'reasoning', 'enable_thinking', 'store', 'include', 'prompt_cache_key',
    'chat_template_kwargs', 'chat_template_args', 'thinking_budget', 'thinking_budget_tokens', 'thinking_token_budget',
    'tools', 'tool_choice', 'systemInstruction', 'contents', 'generationConfig', 'toolConfig', 'safetySettings',
  ].filter((key) => key in body).map((key) => [key, body[key]]))
  return JSON.stringify(input, null, 2)
}
