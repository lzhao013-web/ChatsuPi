import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { streamSimple as streamAnthropic } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as streamCompatible } from '@earendil-works/pi-ai/api/openai-completions'
import type { Model } from '@earendil-works/pi-ai'
import type { ModelSettings } from '../contracts/model'
import type { ExecuteInput } from './execute'

const anthropic = anthropicProvider()
export const modelCatalog = anthropic.getModels().map(({ id, name }) => ({ id, name }))

export function resolveChatModel(settings: ModelSettings): Pick<ExecuteInput, 'model' | 'streamFn'> {
  const { provider, capabilities, maxTokens, temperature } = settings
  const known = provider.kind === 'anthropic' ? anthropic.getModels().find(({ id }) => id === provider.modelId) : undefined
  const maximum = capabilities?.maxOutputTokens ?? known?.maxTokens
  if (maximum !== undefined && maxTokens > maximum) throw new Error(`模型 ${provider.modelId} 的最大输出为 ${maximum} Token，请调整最大输出或模型能力配置`)
  const minimumTemperature = provider.kind === 'anthropic' ? Math.max(0, capabilities?.temperatureMin ?? 0) : capabilities?.temperatureMin
  const maximumTemperature = provider.kind === 'anthropic' ? Math.min(1, capabilities?.temperatureMax ?? 1) : capabilities?.temperatureMax
  if (temperature !== null && ((minimumTemperature !== undefined && temperature < minimumTemperature) || (maximumTemperature !== undefined && temperature > maximumTemperature))) {
    throw new Error(`模型 ${provider.modelId} 的 Temperature 超出支持范围，请调整参数或留空使用供应商默认`)
  }
  // SDK 在 contextWindow <= 0 时跳过额度预估，未知模型不虚构窗口。
  const capacity = { contextWindow: capabilities?.contextWindow ?? known?.contextWindow ?? 0, maxTokens: maximum ?? maxTokens }
  const common = { id: provider.modelId, name: provider.modelId, reasoning: false, input: ['text'] as ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
  if (provider.kind === 'anthropic') {
    const model: Model<'anthropic-messages'> = { ...common, api: 'anthropic-messages', provider: 'anthropic', baseUrl: 'https://api.anthropic.com', ...known, ...capacity }
    return { model, streamFn: (m, context, options) => streamAnthropic(m as Model<'anthropic-messages'>, context, options) }
  }
  const model: Model<'openai-completions'> = {
    ...common, ...capacity, api: 'openai-completions', provider: 'chatsupi-custom', baseUrl: provider.baseUrl.replace(/\/$/, ''),
    compat: { supportsDeveloperRole: false, maxTokensField: 'max_tokens' },
  }
  return { model, streamFn: (m, context, options) => streamCompatible(m as Model<'openai-completions'>, context, options) }
}
