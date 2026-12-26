import { getBuiltinModels, getBuiltinProviders } from '@earendil-works/pi-ai/providers/all'
import { getSupportedThinkingLevels, type AnthropicMessagesCompat, type Api, type Model, type OpenAICompletionsCompat, type ThinkingLevelMap } from '@earendil-works/pi-ai'
import {
  modelOutputEndpoint, thinkingCapabilityForControl, thinkingLevels, type AvailableModel, type ModelOutputLimits,
  type ContextWindowInfo, type ImageInputInfo, type ModelSettings, type ProviderSettings, type ThinkingCapabilityInfo, type ThinkingControl, type ThinkingLevel,
} from '../contracts/model'
import { opencodeGoModel, opencodeGoOutputLimits } from './opencode-go-catalog'
import type { GlobalConnection } from '../contracts/configuration'

type CompatibleThinkingCompat = Pick<
  OpenAICompletionsCompat,
  'thinkingFormat' | 'supportsReasoningEffort' | 'requiresReasoningContentOnAssistantMessages'
  | 'thinkingTokenBudgetField' | 'supportsThinkingTokenBudget' | 'chatTemplateKwargs' | 'chatTemplateArgs'
>
type AnthropicThinkingCompat = Pick<AnthropicMessagesCompat, 'forceAdaptiveThinking' | 'supportsTemperature' | 'supportsMidConvoEffort'>

export interface ResolvedThinking {
  info: ThinkingCapabilityInfo
  thinkingLevelMap?: ThinkingLevelMap
  compatibleCompat?: CompatibleThinkingCompat
  anthropicCompat?: AnthropicThinkingCompat
}

const allLevelMap: ThinkingLevelMap = {
  off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
}
const effortOnlyMap: ThinkingLevelMap = {
  minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
}
const models = getBuiltinProviders().flatMap(getBuiltinModels)
export const chatGptEndpoint = 'https://api.openai.com/v1'
const chatGptModels = getBuiltinModels('openai').filter((model): model is Model<'openai-responses'> => model.api === 'openai-responses')
export const chatGptModel = (id: string) => chatGptModels.find((model) => model.id === id)
export const chatGptModelCatalog = chatGptModels.map(({ id, name }) => ({ id, name }))
const geminiModels = getBuiltinModels('google').filter((model): model is Model<'google-generative-ai'> => model.api === 'google-generative-ai')
const vertexModels = getBuiltinModels('google-vertex').filter((model): model is Model<'google-vertex'> => model.api === 'google-vertex')
export const googleGeminiModel = (id: string) => geminiModels.find((model) => model.id === id)
export const googleVertexModel = (id: string) => vertexModels.find((model) => model.id === id)
export const vertexModelCatalog = vertexModels.map(({ id, name }) => ({ id, name }))
// pi 1.6.0 更新了 Qwen Token Plan 目录地址。旧网关仍可用，别名只用于查目录，不改写请求地址。
const legacyQwenAddresses = new Map([
  ['https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1', 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'],
  ['https://token-plan.maas.qwencloudapi.com/compatible-mode/v1', 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1'],
])
function catalogAddresses(baseUrl: string): string[] {
  const legacy = legacyQwenAddresses.get(baseUrl)
  return legacy === undefined ? [baseUrl] : [baseUrl, legacy]
}

// 首次接入只能按协议和完整地址列出模型。中转地址不能沿用上游服务商的目录。
export function builtinConnectionModels(connection: Pick<GlobalConnection, 'kind' | 'baseUrl'>): AvailableModel[] {
  const { kind, baseUrl } = connection
  if (kind === 'chatgpt-subscription') return chatGptModelCatalog
  if (kind === 'google-vertex') return vertexModelCatalog
  if (kind === 'google-gemini') return geminiModels.map(({ id, name }) => ({ id, name }))
  if (kind !== 'openai-compatible') return getBuiltinModels(kind).map(({ id, name }) => ({ id, name }))
  const endpoint = baseUrl && modelOutputEndpoint(baseUrl)
  if (!endpoint) return []
  const entries = new Map<string, AvailableModel>()
  for (const model of models) {
    if (model.api !== 'openai-completions' && model.api !== 'openai-responses') continue
    if (!catalogAddresses(model.baseUrl).some(address => modelOutputEndpoint(address) === endpoint)) continue
    entries.set(model.id, { id: model.id, name: model.name.slice(0, 120) })
  }
  return [...entries.values()]
}

// 只采用精确接口上的模型。目录条目若给出不同上限，不任选一个。
function collectOutputLimits(): ModelOutputLimits {
  const anthropic = new Map<string, number | null>()
  const compatible = new Map<string, Map<string, number | null>>()
  const record = (entries: Map<string, number | null>, { id, maxTokens }: Model<Api>) => {
    const previous = entries.get(id)
    const valid = Number.isSafeInteger(maxTokens) && maxTokens > 0
    entries.set(id, valid && (previous === undefined || previous === maxTokens) ? maxTokens : null)
  }
  for (const model of models) {
    if (model.provider === 'anthropic' && model.api === 'anthropic-messages') record(anthropic, model)
    else if (model.api === 'openai-completions' || model.api === 'openai-responses') {
      for (const address of catalogAddresses(model.baseUrl)) {
        const endpoint = modelOutputEndpoint(address)
        if (endpoint === undefined) continue
        const entries = compatible.get(endpoint) ?? new Map()
        record(entries, model)
        compatible.set(endpoint, entries)
      }
    }
  }
  const known = (entries: Map<string, number | null>) => Object.fromEntries([...entries].filter((entry): entry is [string, number] => entry[1] !== null))
  const googleGemini = new Map<string, number | null>()
  for (const model of geminiModels) record(googleGemini, model)
  const googleVertex = new Map<string, number | null>()
  for (const model of vertexModels) record(googleVertex, model)
  return { get opencodeGo() { return opencodeGoOutputLimits() }, anthropic: known(anthropic), googleGemini: known(googleGemini), googleVertex: known(googleVertex), compatible: Object.fromEntries([...compatible].map(([endpoint, entries]) => [endpoint, known(entries)])) }
}

export const modelOutputLimits = collectOutputLimits()
const byId = new Map<string, Model<Api>[]>()
const providersByAddress = new Map<string, Set<string>>()
for (const model of models) {
  const matches = byId.get(model.id) ?? []
  matches.push(model); byId.set(model.id, matches)
  for (const address of catalogAddresses(model.baseUrl)) {
    const providers = providersByAddress.get(address) ?? new Set<string>()
    providers.add(model.provider); providersByAddress.set(address, providers)
  }
}
const endpoints = [...providersByAddress].filter(([address]) => URL.canParse(address)).map(([address, providers]) => ({ url: new URL(address), providers }))
const path = (url: URL) => url.pathname.replace(/\/+$/, '')

function endpointProviders(provider: Exclude<ProviderSettings, { kind: 'opencode-go' }>): Set<string> {
  if (provider.kind === 'anthropic') return new Set(['anthropic'])
  if (provider.kind === 'google-gemini') return new Set(['google'])
  if (provider.kind === 'google-vertex') return new Set(['google-vertex'])
  if (provider.kind === 'chatgpt-subscription') return new Set(['openai'])
  const url = new URL(provider.baseUrl)
  const configuredPath = path(url)
  let best = -1
  let providers = new Set<string>()
  for (const endpoint of endpoints) {
    if (endpoint.url.origin !== url.origin) continue
    const catalogPath = path(endpoint.url)
    if (configuredPath !== catalogPath && !configuredPath.startsWith(`${catalogPath}/`) && !catalogPath.startsWith(`${configuredPath}/`)) continue
    const score = Math.min(configuredPath.length, catalogPath.length)
    if (score < best) continue
    if (score > best) { best = score; providers = new Set() }
    for (const id of endpoint.providers) providers.add(id)
  }
  return providers
}

function catalogMatches(provider: Exclude<ProviderSettings, { kind: 'opencode-go' }>) {
  const providers = endpointProviders(provider)
  const matches = (byId.get(provider.modelId) ?? []).filter((model) => !providers.size || providers.has(model.provider))
  return { matches, source: providers.size ? 'pi-endpoint' as const : 'pi-model-id' as const }
}

export function resolveAutomaticImageInput(provider: ProviderSettings, reported?: boolean | null): ImageInputInfo {
  if (reported === null) return { supported: null, source: 'ambiguous' }
  if (reported !== undefined) return { supported: reported, source: 'remote' }
  if (provider.kind === 'opencode-go') {
    const model = opencodeGoModel(provider.modelId)
    return model ? { supported: model.input.includes('image'), source: 'opencode-go' } : { supported: null, source: 'unknown' }
  }
  const { matches, source } = catalogMatches(provider)
  if (!matches.length) return { supported: null, source: 'unknown' }
  const supported = matches[0].input.includes('image')
  if (matches.some(model => model.input.includes('image') !== supported)) return { supported: null, source: 'ambiguous' }
  return { supported, source }
}

export function resolveContextWindow(settings: ModelSettings): ContextWindowInfo {
  if (settings.capabilities?.contextWindow !== undefined) return { contextWindow: settings.capabilities.contextWindow, source: 'manual' }
  if (settings.provider.kind === 'opencode-go') {
    const model = opencodeGoModel(settings.provider.modelId)
    return model ? { contextWindow: model.contextWindow, source: 'opencode-go' } : { contextWindow: null, source: 'unknown' }
  }
  const { matches, source } = catalogMatches(settings.provider)
  const windows = new Set(matches.map((model) => model.contextWindow))
  if (!windows.size) return { contextWindow: null, source: 'unknown' }
  if (windows.size > 1) return { contextWindow: null, source: 'ambiguous' }
  return { contextWindow: matches[0].contextWindow, source }
}

function detectCompatibleFormat(model: Model<'openai-completions'>): { thinkingFormat: NonNullable<OpenAICompletionsCompat['thinkingFormat']>; supportsReasoningEffort: boolean } {
  const { provider, baseUrl } = model
  const isZai = provider === 'zai' || provider === 'zai-coding-cn' || baseUrl.includes('api.z.ai') || baseUrl.includes('open.bigmodel.cn')
  const isTogether = provider === 'together' || baseUrl.includes('api.together.ai') || baseUrl.includes('api.together.xyz')
  const isMoonshot = provider === 'moonshotai' || provider === 'moonshotai-cn' || baseUrl.includes('api.moonshot.')
  const isOpenRouter = provider === 'openrouter' || baseUrl.includes('openrouter.ai')
  const isCloudflareAiGateway = provider === 'cloudflare-ai-gateway' || baseUrl.includes('gateway.ai.cloudflare.com')
  const isNvidia = provider === 'nvidia' || baseUrl.includes('integrate.api.nvidia.com')
  const isAntLing = provider === 'ant-ling' || baseUrl.includes('api.ant-ling.com')
  const isDeepSeek = provider === 'deepseek' || baseUrl.toLowerCase().includes('deepseek.com')
  const isGrok = provider === 'xai' || baseUrl.includes('api.x.ai')
  const detectedFormat: NonNullable<OpenAICompletionsCompat['thinkingFormat']> = isDeepSeek || isAntLing ? 'deepseek'
    : isZai ? 'zai' : isTogether ? 'together' : isOpenRouter ? 'openrouter' : 'openai'
  const detectedEffort = !isGrok && !isZai && !isMoonshot && !isTogether && !isCloudflareAiGateway && !isNvidia && !isAntLing
  return {
    thinkingFormat: model.compat?.thinkingFormat ?? detectedFormat,
    supportsReasoningEffort: model.compat?.supportsReasoningEffort ?? detectedEffort,
  }
}

function resolveManualThinking(control: ThinkingControl): ResolvedThinking {
  const info = thinkingCapabilityForControl(control)
  switch (control) {
    case 'none': return { info }
    case 'anthropic-adaptive':
      return { info, thinkingLevelMap: { xhigh: 'xhigh', max: 'max' }, anthropicCompat: { forceAdaptiveThinking: true } }
    case 'anthropic-budget':
      return { info, anthropicCompat: { forceAdaptiveThinking: false } }
    case 'openai':
      return { info, thinkingLevelMap: allLevelMap, compatibleCompat: { thinkingFormat: 'openai', supportsReasoningEffort: true } }
    case 'chat-template':
      return { info, compatibleCompat: { thinkingFormat: 'chat-template', supportsReasoningEffort: false, chatTemplateKwargs: {} } }
    case 'qwen':
      return { info, compatibleCompat: { thinkingFormat: 'qwen', supportsReasoningEffort: false } }
    case 'qwen-effort':
      return { info, thinkingLevelMap: effortOnlyMap, compatibleCompat: { thinkingFormat: 'qwen', supportsReasoningEffort: true } }
    case 'deepseek':
      return { info, compatibleCompat: { thinkingFormat: 'deepseek', supportsReasoningEffort: false, requiresReasoningContentOnAssistantMessages: true } }
    case 'deepseek-effort':
      return { info, thinkingLevelMap: effortOnlyMap, compatibleCompat: { thinkingFormat: 'deepseek', supportsReasoningEffort: true, requiresReasoningContentOnAssistantMessages: true } }
    case 'zai':
      return { info, compatibleCompat: { thinkingFormat: 'zai', supportsReasoningEffort: false } }
    case 'zai-effort':
      return { info, thinkingLevelMap: effortOnlyMap, compatibleCompat: { thinkingFormat: 'zai', supportsReasoningEffort: true } }
    case 'openrouter':
      return { info, thinkingLevelMap: allLevelMap, compatibleCompat: { thinkingFormat: 'openrouter', supportsReasoningEffort: true } }
  }
}

function protocolLabel(format: NonNullable<OpenAICompletionsCompat['thinkingFormat']>, supportsEffort: boolean): ThinkingControl {
  if (format === 'qwen-chat-template' || format === 'chat-template') return 'chat-template'
  if (format === 'qwen') return supportsEffort ? 'qwen-effort' : 'qwen'
  if (format === 'deepseek') return supportsEffort ? 'deepseek-effort' : 'deepseek'
  if (format === 'zai') return supportsEffort ? 'zai-effort' : 'zai'
  if (format === 'openrouter') return 'openrouter'
  return 'openai'
}

function fromAnthropicCatalog(entry: Model<'anthropic-messages'>): ResolvedThinking {
  if (!entry.reasoning) return { info: { supported: false, mode: 'none', levels: [], protocol: 'none', source: 'pi-endpoint' } }
  const adaptive = entry.compat?.forceAdaptiveThinking === true
  const raw = getSupportedThinkingLevels(entry) as ThinkingLevel[]
  // Anthropic 自适应思考会把未单独映射的 minimal 折叠成 low，避免界面给出无差异的重复档位。
  const levels = adaptive && entry.thinkingLevelMap?.minimal === undefined ? raw.filter((level) => level !== 'minimal') : raw
  return {
    info: { supported: true, mode: 'levels', levels, protocol: adaptive ? 'anthropic-adaptive' : 'anthropic-budget', source: 'pi-endpoint' },
    ...(entry.thinkingLevelMap ? { thinkingLevelMap: entry.thinkingLevelMap } : {}),
    anthropicCompat: {
      ...(entry.compat?.forceAdaptiveThinking !== undefined ? { forceAdaptiveThinking: entry.compat.forceAdaptiveThinking } : {}),
      ...(entry.compat?.supportsTemperature !== undefined ? { supportsTemperature: entry.compat.supportsTemperature } : {}),
      ...(entry.compat?.supportsMidConvoEffort !== undefined ? { supportsMidConvoEffort: entry.compat.supportsMidConvoEffort } : {}),
    },
  }
}

function fromCompatibleCatalog(entry: Model<Api>): ResolvedThinking {
  if (!entry.reasoning) return { info: { supported: false, mode: 'none', levels: [], protocol: 'none', source: 'pi-endpoint' } }
  if (entry.api !== 'openai-completions') {
    const levels = getSupportedThinkingLevels(entry) as ThinkingLevel[]
    const thinkingLevelMap: ThinkingLevelMap | undefined = entry.thinkingLevelMap || levels.includes('off')
      ? { ...entry.thinkingLevelMap, ...(levels.includes('off') && entry.thinkingLevelMap?.off === undefined ? { off: 'none' } : {}) }
      : undefined
    return {
      info: { supported: true, mode: 'levels', levels, protocol: 'openai', source: 'pi-endpoint' },
      ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
      compatibleCompat: { thinkingFormat: 'openai', supportsReasoningEffort: true },
    }
  }
  const compatModel = entry as Model<'openai-completions'>
  const { thinkingFormat, supportsReasoningEffort } = detectCompatibleFormat(compatModel)
  const rawCompat = compatModel.compat
  const extraCompat: CompatibleThinkingCompat = {
    thinkingFormat, supportsReasoningEffort,
    ...(rawCompat?.requiresReasoningContentOnAssistantMessages !== undefined ? { requiresReasoningContentOnAssistantMessages: rawCompat.requiresReasoningContentOnAssistantMessages } : {}),
    ...(rawCompat?.thinkingTokenBudgetField !== undefined ? { thinkingTokenBudgetField: rawCompat.thinkingTokenBudgetField } : {}),
    ...(rawCompat?.supportsThinkingTokenBudget !== undefined ? { supportsThinkingTokenBudget: rawCompat.supportsThinkingTokenBudget } : {}),
    ...(rawCompat?.chatTemplateKwargs ? { chatTemplateKwargs: rawCompat.chatTemplateKwargs } : {}),
    ...(rawCompat?.chatTemplateArgs ? { chatTemplateArgs: rawCompat.chatTemplateArgs } : {}),
  }
  if (thinkingFormat === 'openai' && !supportsReasoningEffort) {
    return { info: { supported: false, mode: 'none', levels: [], protocol: 'none', source: 'pi-endpoint' }, compatibleCompat: extraCompat }
  }
  const rawLevels = getSupportedThinkingLevels(compatModel) as ThinkingLevel[]
  const toggleOnly = thinkingFormat === 'qwen-chat-template'
    || ((thinkingFormat === 'qwen' || thinkingFormat === 'deepseek' || thinkingFormat === 'zai' || thinkingFormat === 'together') && !supportsReasoningEffort)
  const levels: ThinkingLevel[] = toggleOnly
    ? [...(rawLevels.includes('off') ? ['off' as const] : []), ...(rawLevels.some((level) => level !== 'off') ? ['high' as const] : [])]
    : rawLevels
  const needsExplicitOff = thinkingFormat === 'openai' && supportsReasoningEffort && levels.includes('off') && compatModel.thinkingLevelMap?.off === undefined
  const thinkingLevelMap = compatModel.thinkingLevelMap || needsExplicitOff
    ? { ...compatModel.thinkingLevelMap, ...(needsExplicitOff ? { off: 'none' } : {}) }
    : undefined
  return {
    info: { supported: levels.length > 0, mode: levels.length > 0 ? (toggleOnly ? 'toggle' : 'levels') : 'none', levels, protocol: protocolLabel(thinkingFormat, supportsReasoningEffort), source: 'pi-endpoint' },
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    compatibleCompat: extraCompat,
  }
}

function fromGoogleCatalog(known: Model<Api> | undefined): ResolvedThinking {
  if (!known?.reasoning) return { info: { supported: false, mode: 'none', levels: [], protocol: 'none', source: known ? 'pi-endpoint' : 'custom' } }
  const levels = getSupportedThinkingLevels(known).filter((level) => {
    // 原生适配器只支持到 high。Gemini 2.5 Pro 不允许将预算设为零。
    if (level === 'xhigh' || level === 'max') return false
    return level !== 'off' || !known.id.startsWith('gemini-2.5-pro')
  })
  return { info: { supported: levels.length > 0, mode: levels.length ? 'levels' : 'none', levels, protocol: 'google-gemini', source: 'pi-endpoint' } }
}

export function resolveThinkingCatalog(settings: Pick<ModelSettings, 'provider' | 'capabilities'>): ResolvedThinking {
  if (settings.capabilities?.thinkingControl !== undefined) return resolveManualThinking(settings.capabilities.thinkingControl)
  if (settings.provider.kind === 'chatgpt-subscription') {
    const model = chatGptModel(settings.provider.modelId)
    const levels = model?.reasoning ? getSupportedThinkingLevels(model) : []
    return { info: { supported: levels.length > 0, mode: levels.length ? 'levels' : 'none', levels, protocol: 'openai', source: model ? 'pi-endpoint' : 'custom' } }
  }
  if (settings.provider.kind === 'opencode-go') {
    const go = opencodeGoModel(settings.provider.modelId)
    if (!go) return { info: { supported: false, mode: 'none', levels: [], protocol: 'none', source: 'custom' } }
    const resolved = go.api === 'google-generative-ai' ? fromGoogleCatalog(go)
      : go.api === 'anthropic-messages' ? fromAnthropicCatalog(go as Model<'anthropic-messages'>) : fromCompatibleCatalog(go)
    return { ...resolved, info: { ...resolved.info, source: 'opencode-go' } }
  }
  if (settings.provider.kind === 'google-gemini') return fromGoogleCatalog(googleGeminiModel(settings.provider.modelId))
  if (settings.provider.kind === 'google-vertex') return fromGoogleCatalog(googleVertexModel(settings.provider.modelId))
  const providers = endpointProviders(settings.provider)
  if (settings.provider.kind === 'anthropic') {
    const known = (byId.get(settings.provider.modelId) ?? []).find((model): model is Model<'anthropic-messages'> => model.provider === 'anthropic' && model.api === 'anthropic-messages')
    if (known) return fromAnthropicCatalog(known)
    return { info: { supported: false, mode: 'none', levels: [], protocol: 'none', source: 'custom' } }
  }
  if (providers.size > 0) {
    const candidates = (byId.get(settings.provider.modelId) ?? []).filter((model) => providers.has(model.provider))
    const completions = candidates.filter((model) => model.api === 'openai-completions')
    const matched = completions.length ? completions : candidates.filter((model) => model.api === 'openai-responses')
    if (matched.length > 0) {
      const resolved = matched.map(fromCompatibleCatalog)
      const fingerprints = new Set(resolved.map((item) => JSON.stringify(item)))
      if (fingerprints.size === 1) return resolved[0]
    }
  }
  return {
    info: { supported: true, mode: 'levels', levels: [...thinkingLevels], protocol: 'auto-openai', source: 'custom' },
    thinkingLevelMap: allLevelMap,
    compatibleCompat: { thinkingFormat: 'openai', supportsReasoningEffort: true },
  }
}

export function resolveAutomaticThinkingCapability(provider: ProviderSettings): ThinkingCapabilityInfo {
  return resolveThinkingCatalog({ provider }).info
}

export function resolveThinkingCapability(settings: ModelSettings): ThinkingCapabilityInfo {
  return resolveThinkingCatalog(settings).info
}
