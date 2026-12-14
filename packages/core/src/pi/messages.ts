import type { Api, AssistantMessage, ImageContent, Message, Model } from '@earendil-works/pi-ai'
import type { InputMessage } from '../contracts/chat'

export function assistantDisplay(message: AssistantMessage): { text: string; thinking: string } {
  return {
    text: message.content.filter((block) => block.type === 'text').map((block) => block.text).join(''),
    thinking: message.content.filter((block) => block.type === 'thinking').filter((block) => !block.redacted).map((block) => block.thinking).join('\n'),
  }
}

export const imageInputIssue = '当前模型未声明支持图片输入。请检查模型配置中的「图片输入」或切换模型。继续使用纯文本模型时，请移除草稿图片，并排除带图的消息或工具历史。'
export function hasImageInput({ images, native }: InputMessage): boolean {
  return !!images?.length || (native?.role === 'toolResult' && native.content.some(part => part.type === 'image'))
}
export const attachmentLabel = (index: number, resourceId: string) => `图 ${index + 1} · resourceId: ${resourceId}`

export function toPiMessages(messages: InputMessage[], model: Model<Api>, readImage?: (id: string) => ImageContent): Message[] {
  if (!model.input.includes('image') && messages.some(hasImageInput)) throw new Error(imageInputIssue)
  return messages.map((message): Message => {
    if (message.native) return structuredClone(message.native)
    if (message.images?.length) {
      if (!readImage) throw new Error('无法读取消息附图。')
      return { role: 'user', timestamp: Date.now(), content: [
        ...(message.content.trim() ? [{ type: 'text' as const, text: message.content }] : []),
        ...message.images.flatMap(({ assetId, resourceId }, i) => [{ type: 'text' as const, text: attachmentLabel(i, resourceId) }, readImage(assetId)]),
      ] }
    }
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
