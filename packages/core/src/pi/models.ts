import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import { stream as streamGoogle, streamSimple as streamSimpleGoogle } from '@earendil-works/pi-ai/api/google-generative-ai'
import { stream as streamVertex, streamSimple as streamSimpleVertex, type GoogleVertexOptions } from '@earendil-works/pi-ai/api/google-vertex'
import { streamSimple as streamAnthropic } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as streamResponses } from '@earendil-works/pi-ai/api/openai-responses'
import { streamSimple as streamCompatible } from '@earendil-works/pi-ai/api/openai-completions'
import type { Model } from '@earendil-works/pi-ai'
import { googleGeminiEndpoint, googleGeminiModelId, chatTemplateThinkingParams, isThinkingControlForProvider, presetChatTemplateThinking, vertexEndpoint, type ModelSettings, type ThinkingLevel } from '../contracts/model'
import type { ExecuteInput } from './execute'
import { withNonStreaming } from './non-streaming'
import { chatGptEndpoint, chatGptModel, googleGeminiModel, googleVertexModel, resolveAutomaticImageInput, resolveThinkingCatalog, type ResolvedThinking } from './model-catalog'
import { opencodeGo, opencodeGoModel } from './opencode-go-catalog'
export { modelOutputLimits, resolveAutomaticImageInput, resolveAutomaticThinkingCapability, resolveContextWindow, resolveThinkingCapability } from './model-catalog'

const anthropic = getBuiltinModels('anthropic')
export const modelCatalog = anthropic.map(({ id, name }) => ({ id, name }))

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
  if ((resolved.info.protocol === 'anthropic-budget' || resolved.info.protocol === 'anthropic-adaptive') && thinkingLevel !== 'off') {
    if (temperature !== null) return `模型 ${provider.modelId} 开启思考时不支持设置 Temperature，请先清空 Temperature 或关闭思考`
    const budgetCeiling = provider.kind === 'opencode-go' ? maxTokens : maximum ?? maxTokens
    if (resolved.info.protocol === 'anthropic-budget' && (budgetCeiling ?? 0) < 2048) {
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

// 两条原生 Google 文本接口共有的可配置类别，不覆盖服务端强制保护。
const googleTextSafetySettings = [
  'HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH',
  'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT',
].map((category) => ({ category, threshold: 'OFF' }))

function googleStreamOptions(model: ExecuteInput['model'], options: Parameters<ExecuteInput['streamFn']>[2]) {
  const { onPayload, fetch: transport = globalThis.fetch, ...rest } = options ?? {}
  return { ...rest, fetch: async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    // GenAI SDK 的 config 不是线上请求体。在 HTTP 边界记录转换后的字段，不记录 URL 或鉴权头。
    if (typeof init?.body !== 'string') return transport(url, { ...init, redirect: 'error' })
    const payload = { ...JSON.parse(init.body), safetySettings: googleTextSafetySettings }
    const override = await onPayload?.(payload, model)
    return transport(url, { ...init, body: JSON.stringify(override ?? payload), redirect: 'error' })
  } }
}

function vertexAdcThinking(modelId: string, level: ThinkingLevel | undefined): GoogleVertexOptions['thinking'] {
  if (level === undefined) return undefined
  if (level === 'off') return { enabled: false }
  if (level === 'xhigh' || level === 'max') throw new Error('Vertex AI 当前模型不支持该思考档位')
  // ADC 需要直接传入 project 和 location，不能使用会丢弃这两项的 streamSimple。
  if (modelId.startsWith('gemini-2.5-')) {
    const budgets = { minimal: 128, low: 2048, medium: 8192, high: modelId.startsWith('gemini-2.5-pro') ? 32768 : 24576 }
    return { enabled: true, budgetTokens: budgets[level] }
  }
  const levels = { minimal: 'MINIMAL', low: 'LOW', medium: 'MEDIUM', high: 'HIGH' } as const
  return { enabled: true, level: levels[level] }
}

type ResolvedModel = Pick<ExecuteInput, 'model' | 'streamFn'> & { reasoning?: Exclude<ThinkingLevel, 'off'> }

export function resolveChatModel(settings: ModelSettings, reportedImageInput?: boolean | null): ResolvedModel {
  const resolved = resolveChatTransport(settings)
  const imageInput = settings.capabilities?.imageInput ?? resolveAutomaticImageInput(settings.provider, reportedImageInput).supported
  resolved.model.input = imageInput ? ['text', 'image'] : ['text']
  if (settings.requestMode !== 'non-streaming') return resolved
  return { ...resolved, streamFn: withNonStreaming(resolved.model.api, resolved.streamFn) }
}

function resolveChatTransport(settings: ModelSettings): ResolvedModel {
  const { provider, capabilities, maxTokens, temperature, thinkingLevel } = settings
  const known = provider.kind === 'anthropic' ? anthropic.find(({ id }) => id === provider.modelId) : undefined
  const gemini = provider.kind === 'google-gemini' ? googleGeminiModel(provider.modelId) : undefined
  const vertexModel = provider.kind === 'google-vertex' ? googleVertexModel(provider.modelId) : undefined
  if ((provider.kind === 'google-gemini' || provider.kind === 'google-vertex') && !googleGeminiModelId.safeParse(provider.modelId).success) {
    throw new Error('Gemini 模型 ID 请填写不含 models/ 前缀的短名称')
  }
  if (provider.kind === 'chatgpt-subscription') {
    if (maxTokens !== null || temperature !== null) throw new Error('ChatGPT 订阅的最大输出 Token 和 Temperature 由服务端决定，请清除显式值')
    if (capabilities?.maxOutputTokens !== undefined || capabilities?.temperatureMin !== undefined || capabilities?.temperatureMax !== undefined) {
      throw new Error('ChatGPT 订阅不支持覆盖输出上限或 Temperature 范围，请清除这些模型能力设置')
    }
    if (capabilities?.chatTemplateThinking !== undefined) throw new Error('ChatGPT 订阅不支持自定义聊天模板参数')
    const entry = chatGptModel(provider.modelId)
    const issue = checkThinking(settings, resolveThinkingCatalog(settings), undefined)
    if (issue) throw new Error(issue)
    const model: Model<'openai-responses'> = {
      id: provider.modelId, name: provider.modelId, reasoning: false, input: ['text'],
      contextWindow: 0, maxTokens: 0, ...entry,
      api: 'openai-responses', provider: 'openai', baseUrl: chatGptEndpoint,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      ...(capabilities?.contextWindow === undefined ? {} : { contextWindow: capabilities.contextWindow }),
      // 工具集在运行开始时冻结，统一使用顶层声明，不发中途增删工具的事件。
      compat: { ...entry?.compat, supportsAdditionalTools: false, supportsToolSearch: false },
      // SDK 默认会发送 effort=none。只有显式选择档位才发送 reasoning 参数。
      thinkingLevelMap: { ...entry?.thinkingLevelMap, ...(thinkingLevel === undefined ? { off: null } : {}) },
    }
    return { model, streamFn: (m, context, options) => streamResponses(m as Model<'openai-responses'>, context, options),
      ...(thinkingLevel && thinkingLevel !== 'off' ? { reasoning: thinkingLevel } : {}) }
  }
  if (maxTokens === null) throw new Error('请填写最大输出 Token')
  const go = provider.kind === 'opencode-go' ? opencodeGoModel(provider.modelId) : undefined
  const goAnthropic = go?.api === 'anthropic-messages' ? go as Model<'anthropic-messages'> : undefined
  const maximum = capabilities?.maxOutputTokens ?? go?.maxTokens ?? known?.maxTokens ?? gemini?.maxTokens ?? vertexModel?.maxTokens
  if (maximum !== undefined && maxTokens > maximum) throw new Error(`模型 ${provider.modelId} 的最大输出为 ${maximum} Token，请调整最大输出或模型能力配置`)
  const minimumTemperature = provider.kind === 'anthropic' || goAnthropic ? Math.max(0, capabilities?.temperatureMin ?? 0) : capabilities?.temperatureMin
  const maximumTemperature = provider.kind === 'anthropic' || goAnthropic ? Math.min(1, capabilities?.temperatureMax ?? 1) : capabilities?.temperatureMax
  if (temperature !== null && ((minimumTemperature !== undefined && temperature < minimumTemperature) || (maximumTemperature !== undefined && temperature > maximumTemperature))) {
    throw new Error(`模型 ${provider.modelId} 的 Temperature 超出支持范围，请调整参数或留空使用供应商默认`)
  }
  const resolvedThinking = resolveThinkingCatalog(settings)
  const issue = checkThinking(settings, resolvedThinking, maximum)
  if (issue) throw new Error(issue)
  const activeThinking = thinkingLevel !== undefined
  const reasoning = thinkingLevel && thinkingLevel !== 'off' ? thinkingLevel : undefined
  if (provider.kind === 'opencode-go') {
    if (!go) throw new Error(`OpenCode Go 目录中没有模型 ${provider.modelId}，请在模型配置中获取最新列表`)
    if (goAnthropic?.compat?.supportsTemperature === false && temperature !== null) throw new Error(`模型 ${go.id} 不支持设置 Temperature，请留空`)
    if (go.api === 'openai-responses' && maxTokens < 16) throw new Error('OpenAI Responses 的最大输出 Token 不能小于 16')
    const model: typeof go = {
      ...go, reasoning: activeThinking, contextWindow: capabilities?.contextWindow ?? go.contextWindow,
      maxTokens,
      ...(activeThinking && resolvedThinking.thinkingLevelMap ? { thinkingLevelMap: resolvedThinking.thinkingLevelMap } : {}),
      ...(goAnthropic && !activeThinking ? { compat: { ...goAnthropic.compat, supportsMidConvoEffort: false } } : {}),
    }
    return { model, streamFn: (m, context, options) => opencodeGo.streamSimple(m as typeof model, context,
      m.api === 'google-generative-ai' ? googleStreamOptions(m, options) : options), ...(reasoning ? { reasoning } : {}) }
  }
  // 兼容接口按显式窗口限制输出。Gemini 的目录输入窗口与输出额度独立，不用前者缩减后者。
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
  if (provider.kind === 'google-gemini') {
    const model: Model<'google-generative-ai'> = {
      ...common, ...gemini, ...capacity, api: 'google-generative-ai', provider: 'google', baseUrl: googleGeminiEndpoint,
      reasoning: activeThinking,
    }
    const aliasLevels = { low: 'LOW', medium: 'MEDIUM', high: 'HIGH' } as const
    const aliasLevel = model.id === 'gemini-pro-latest' && (thinkingLevel === 'low' || thinkingLevel === 'medium' || thinkingLevel === 'high')
      ? aliasLevels[thinkingLevel] : undefined
    const streamFn: ExecuteInput['streamFn'] = (m, context, options) => {
      const googleOptions = googleStreamOptions(m, options)
      // Pi 的分档协议识别不包含 Pro 的 latest 别名。
      if (aliasLevel) return streamGoogle(m as Model<'google-generative-ai'>, context, { ...googleOptions, thinking: { enabled: true, level: aliasLevel } })
      return streamSimpleGoogle(m as Model<'google-generative-ai'>, context, googleOptions)
    }
    return { model, streamFn, ...(reasoning ? { reasoning } : {}) }
  }
  if (provider.kind === 'google-vertex') {
    const { vertex } = provider
    const model: Model<'google-vertex'> = {
      ...common, ...vertexModel, ...capacity, api: 'google-vertex', provider: 'google-vertex', baseUrl: vertexEndpoint(vertex),
      reasoning: activeThinking,
    }
    const streamFn: ExecuteInput['streamFn'] = (m, context, options) => {
      const googleOptions = googleStreamOptions(m, options)
      const vertexModel = m as Model<'google-vertex'>
      if (vertex.mode === 'adc') return streamVertex(vertexModel, context, {
        ...googleOptions, apiKey: undefined, project: vertex.project, location: vertex.location,
        maxTokens: googleOptions.maxTokens ?? maxTokens, thinking: vertexAdcThinking(vertexModel.id, thinkingLevel),
      })
      const key = googleOptions.apiKey?.trim()
      // Pi 将这些占位值解释为 ADC。Express 连接不应改用本机凭据。
      if (!key || key === 'gcp-vertex-credentials' || /^<[^>]+>$/.test(key)) throw new Error('请提供 Vertex AI API Key')
      return streamSimpleVertex(vertexModel, context, googleOptions)
    }
    return { model, streamFn, ...(reasoning ? { reasoning } : {}) }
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
