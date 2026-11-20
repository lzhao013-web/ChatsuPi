import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import { streamSimple as streamAnthropic } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as streamCompatible } from '@earendil-works/pi-ai/api/openai-completions'
import type { Model } from '@earendil-works/pi-ai'
import { chatTemplateThinkingParams, isThinkingControlForProvider, presetChatTemplateThinking, type ModelSettings, type ThinkingLevel } from '../contracts/model'
import type { ExecuteInput } from './execute'
import { resolveContextWindow, resolveThinkingCatalog, type ResolvedThinking } from './model-catalog'
export { modelOutputLimits, resolveAutomaticThinkingCapability, resolveContextWindow, resolveThinkingCapability } from './model-catalog'

const anthropic = getBuiltinModels('anthropic')
export const modelCatalog = anthropic.map(({ id, name }) => ({ id, name }))

export function modelContextWindow(settings: ModelSettings): number | null {
  return resolveContextWindow(settings).contextWindow
}

function checkThinking(settings: ModelSettings, resolved: ResolvedThinking, maximum: number | undefined): string | null {
  const { provider, capabilities, maxTokens, temperature, thinkingLevel } = settings
  if (capabilities?.thinkingControl !== undefined && !isThinkingControlForProvider(capabilities.thinkingControl, provider.kind)) {
    return `模型 ${provider.modelId} 的思考控制协议与当前连接类型不匹配，请调整模型能力配置`
  }
  if (thinkingLevel === undefined) return null
  if (!resolved.info.supported) {
    return `模型 ${provider.modelId} 不支持思考控制，请改为跟随服务端默认或调整模型能力配置`
  }
  if (!resolved.info.levels.includes(thinkingLevel)) {
    return thinkingLevel === 'off'
      ? `模型 ${provider.modelId} 不支持关闭思考，请选择其支持的思考强度或跟随服务端默认`
      : `模型 ${provider.modelId} 不支持当前所选思考强度，请调整为支持的档位或跟随服务端默认`
  }
  if (provider.kind === 'anthropic' && thinkingLevel !== 'off') {
    if (temperature !== null) return `模型 ${provider.modelId} 开启思考时不支持设置 Temperature，请先清空 Temperature 或关闭思考`
    if (resolved.info.protocol === 'anthropic-budget' && (maximum ?? maxTokens) < 2048) {
      return `模型 ${provider.modelId} 开启预算制思考需要至少 2048 的输出上限，请调大最大输出 Token`
    }
  }
  return null
}

export function thinkingIssue(settings: ModelSettings): string | null {
  const known = settings.provider.kind === 'anthropic' ? anthropic.find(({ id }) => id === settings.provider.modelId) : undefined
  const maximum = settings.capabilities?.maxOutputTokens ?? known?.maxTokens
  return checkThinking(settings, resolveThinkingCatalog(settings), maximum)
}

export function resolveChatModel(settings: ModelSettings): Pick<ExecuteInput, 'model' | 'streamFn'> & { reasoning?: Exclude<ThinkingLevel, 'off'> } {
  const { provider, capabilities, maxTokens, temperature, thinkingLevel } = settings
  const known = provider.kind === 'anthropic' ? anthropic.find(({ id }) => id === provider.modelId) : undefined
  const maximum = capabilities?.maxOutputTokens ?? known?.maxTokens
  if (maximum !== undefined && maxTokens > maximum) throw new Error(`模型 ${provider.modelId} 的最大输出为 ${maximum} Token，请调整最大输出或模型能力配置`)
  const minimumTemperature = provider.kind === 'anthropic' ? Math.max(0, capabilities?.temperatureMin ?? 0) : capabilities?.temperatureMin
  const maximumTemperature = provider.kind === 'anthropic' ? Math.min(1, capabilities?.temperatureMax ?? 1) : capabilities?.temperatureMax
  if (temperature !== null && ((minimumTemperature !== undefined && temperature < minimumTemperature) || (maximumTemperature !== undefined && temperature > maximumTemperature))) {
    throw new Error(`模型 ${provider.modelId} 的 Temperature 超出支持范围，请调整参数或留空使用供应商默认`)
  }
  const resolvedThinking = resolveThinkingCatalog(settings)
  const issue = checkThinking(settings, resolvedThinking, maximum)
  if (issue) throw new Error(issue)
  const activeThinking = thinkingLevel !== undefined
  const reasoning = thinkingLevel && thinkingLevel !== 'off' ? thinkingLevel : undefined
  // 兼容接口的目录值是参考值。只向 SDK 传入显式窗口，避免它据参考值缩小既有请求的最大输出。
  const capacity = { contextWindow: capabilities?.contextWindow ?? known?.contextWindow ?? 0, maxTokens: maximum ?? maxTokens }
  const common = { id: provider.modelId, name: provider.modelId, reasoning: false, input: ['text'] as ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
  if (provider.kind === 'anthropic') {
    const baseCompat = known?.compat ? { ...known.compat } : undefined
    if (!activeThinking && baseCompat) delete baseCompat.supportsMidConvoEffort
    const compat = activeThinking ? { ...baseCompat, ...resolvedThinking.anthropicCompat } : baseCompat
    const model: Model<'anthropic-messages'> = {
      ...common, api: 'anthropic-messages', provider: 'anthropic', baseUrl: 'https://api.anthropic.com',
      ...known, ...capacity, reasoning: activeThinking,
      ...(activeThinking && resolvedThinking.thinkingLevelMap ? { thinkingLevelMap: resolvedThinking.thinkingLevelMap } : {}),
      ...(compat && Object.keys(compat).length ? { compat } : { compat: undefined }),
    }
    return { model, streamFn: (m, context, options) => streamAnthropic(m as Model<'anthropic-messages'>, context, options), ...(reasoning ? { reasoning } : {}) }
  }
  const replayReasoning = resolvedThinking.compatibleCompat?.requiresReasoningContentOnAssistantMessages
  const model: Model<'openai-completions'> = {
    ...common, ...capacity, api: 'openai-completions', provider: 'chatsupi-custom', baseUrl: provider.baseUrl.replace(/\/$/, ''),
    reasoning: activeThinking,
    ...(activeThinking && resolvedThinking.thinkingLevelMap ? { thinkingLevelMap: resolvedThinking.thinkingLevelMap } : {}),
    compat: {
      supportsDeveloperRole: false, maxTokensField: 'max_tokens',
      ...(replayReasoning === undefined ? {} : { requiresReasoningContentOnAssistantMessages: replayReasoning }),
      ...(activeThinking ? resolvedThinking.compatibleCompat : {}),
    },
  }
  const templateParams = activeThinking && capabilities?.thinkingControl === 'chat-template'
    ? chatTemplateThinkingParams(capabilities.chatTemplateThinking ?? presetChatTemplateThinking, thinkingLevel !== 'off') : undefined
  return {
    model,
    streamFn: (m, context, options) => streamCompatible(m as Model<'openai-completions'>, context, templateParams && Object.keys(templateParams).length ? {
      ...options,
      onPayload: async (payload, requestModel) => {
        const withTemplate = { ...(payload as Record<string, unknown>), chat_template_kwargs: templateParams }
        const override = await options?.onPayload?.(withTemplate, requestModel)
        return override === undefined ? withTemplate : override
      },
    } : options),
    ...(reasoning ? { reasoning } : {}),
  }
}
