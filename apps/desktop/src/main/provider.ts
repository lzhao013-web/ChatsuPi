import { modelCatalog, resolveChatModel } from '@chatsupi/core/pi'
import type { Api, Message, Model, Usage } from '@earendil-works/pi-ai'
import type { ProbeConfig } from '@chatsupi/core/contracts'
import type { ExecuteInput, ModelFailureDiagnostic } from '@chatsupi/core/pi'

import type { ModelSettings, ProviderSettings, ThinkingLevel } from '@chatsupi/core/model'

export const catalog = modelCatalog

export function logModelFailure(target: ProviderSettings, diagnostic: ModelFailureDiagnostic, proxied = false): void {
  console.error(`[ChatsuPi 模型请求失败] ${JSON.stringify({ provider: target.kind, model: target.modelId, ...(proxied ? { network: 'proxy' } : {}), ...diagnostic })}`)
}

export function resolveProvider(config: Pick<ModelSettings, 'provider' | 'maxTokens' | 'capabilities' | 'requestMode'> & { temperature?: number | null; thinkingLevel?: ThinkingLevel }): Pick<ExecuteInput, 'model' | 'streamFn'> & { reasoning?: Exclude<ThinkingLevel, 'off'> } {
  const settings: ModelSettings = {
    provider: config.provider, maxTokens: config.maxTokens, temperature: config.temperature ?? null, requestMode: config.requestMode,
    ...(config.thinkingLevel === undefined ? {} : { thinkingLevel: config.thinkingLevel }),
    ...(config.capabilities ? { capabilities: config.capabilities } : {}),
  }
  return resolveChatModel(settings)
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
