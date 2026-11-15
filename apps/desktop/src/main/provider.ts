import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { streamSimple as streamAnthropic } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as streamCompatible } from '@earendil-works/pi-ai/api/openai-completions'
import type { Api, Message, Model, Usage } from '@earendil-works/pi-ai'
import type { ProbeConfig } from '@chatsupi/core/contracts'
import type { ExecuteInput } from '@chatsupi/core/pi'

const anthropic = anthropicProvider()
export const catalog = anthropic.getModels().map(({ id, name }) => ({ id, name }))

export function resolveProvider(config: Pick<ProbeConfig, 'provider' | 'maxTokens'>): Pick<ExecuteInput, 'model' | 'streamFn'> {
  if (config.provider.kind === 'anthropic') {
    const model = anthropic.getModels().find(({ id }) => id === config.provider.modelId)
    if (!model) throw new Error('所选模型不在已锁定版本的 Anthropic 目录中')
    return { model, streamFn: (m, context, options) => streamAnthropic(m as Model<'anthropic-messages'>, context, options) }
  }
  const model: Model<'openai-completions'> = {
    id: config.provider.modelId,
    name: config.provider.modelId,
    api: 'openai-completions',
    provider: 'chatsupi-custom',
    baseUrl: config.provider.baseUrl.replace(/\/$/, ''),
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32_768,
    maxTokens: config.maxTokens,
    compat: { supportsDeveloperRole: false, maxTokensField: 'max_tokens' },
  }
  return { model, streamFn: (m, context, options) => streamCompatible(m as Model<'openai-completions'>, context, options) }
}

/** 仅用于阶段 0 技术验证，不替代后续按模块和会话编译的上下文服务。 */
export function compileProbe(config: ProbeConfig, model: Model<Api>): Message[] {
  const messages: Message[] = []
  const timestamp = Date.now()
  if (config.systemEnabled && config.system) {
    messages.push({ role: 'system', content: config.system, timestamp })
  }
  if (config.history === 'empty') return messages
  messages.push({ role: 'user', content: config.user, timestamp })
  if (config.annotation) {
    messages.push({ role: 'user', content: `[历史内注入：验证资料]\n${config.annotation}\n[/历史内注入]`, timestamp })
  }
  if (config.history === 'assistant') {
    const usage: Usage = {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    }
    messages.push({
      role: 'assistant', content: [{ type: 'text', text: config.assistant }],
      api: model.api, provider: model.provider, model: model.id, usage, stopReason: 'stop', timestamp,
    })
  }
  return messages
}

export const initialConfig: ProbeConfig = {
  provider: { kind: 'anthropic', modelId: catalog[0].id },
  systemEnabled: true,
  system: '你是一个简洁的助手。请用中文回答。',
  history: 'user',
  user: '请用一句话介绍自己。',
  assistant: '你好，我可以帮你梳理问题。',
  annotation: '',
  maxTokens: 256,
}
