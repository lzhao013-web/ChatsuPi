import { getBuiltinModels, getBuiltinProviders } from '@earendil-works/pi-ai/providers/all'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { ContextWindowInfo, ModelSettings, ProviderSettings } from '../contracts/model'

const models = getBuiltinProviders().flatMap(getBuiltinModels)
const byId = new Map<string, Model<Api>[]>()
const providersByAddress = new Map<string, Set<string>>()
for (const model of models) {
  const matches = byId.get(model.id) ?? []
  matches.push(model); byId.set(model.id, matches)
  const providers = providersByAddress.get(model.baseUrl) ?? new Set<string>()
  providers.add(model.provider); providersByAddress.set(model.baseUrl, providers)
}
const endpoints = [...providersByAddress].filter(([address]) => URL.canParse(address)).map(([address, providers]) => ({ url: new URL(address), providers }))
const path = (url: URL) => url.pathname.replace(/\/+$/, '')

function endpointProviders(provider: ProviderSettings): Set<string> {
  if (provider.kind === 'anthropic') return new Set(['anthropic'])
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

export function resolveContextWindow(settings: ModelSettings): ContextWindowInfo {
  if (settings.capabilities?.contextWindow !== undefined) return { contextWindow: settings.capabilities.contextWindow, source: 'manual' }
  const providers = endpointProviders(settings.provider)
  const matches = (byId.get(settings.provider.modelId) ?? []).filter((model) => !providers.size || providers.has(model.provider))
  const windows = new Set(matches.map((model) => model.contextWindow))
  if (!windows.size) return { contextWindow: null, source: 'unknown' }
  if (windows.size > 1) return { contextWindow: null, source: 'ambiguous' }
  return { contextWindow: matches[0].contextWindow, source: providers.size ? 'pi-endpoint' : 'pi-model-id' }
}
