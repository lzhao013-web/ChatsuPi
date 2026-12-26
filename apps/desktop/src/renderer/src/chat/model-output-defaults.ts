import { useState } from 'react'
import { connectionProvider, type GlobalConfiguration, type GlobalModelProfile } from '@chatsupi/core/configuration'
import { modelOutputLimit, unknownModelOutputTokens, type AvailableModel, type ModelOutputLimits } from '@chatsupi/core/model'

export const outputTokenPresets = [8_192, 16_384, 32_768, 65_536]

type OutputTarget = Pick<GlobalModelProfile, 'connectionId' | 'modelId' | 'capabilities'>

function outputLimit(limits: ModelOutputLimits, model: OutputTarget, connections: GlobalConfiguration['connections']) {
  const connection = connections.find((item) => item.id === model.connectionId)!
  if (connection.kind === 'chatgpt-subscription') return null
  return model.capabilities?.maxOutputTokens ?? modelOutputLimit(limits, connectionProvider(connection, model.modelId))
}

export function newModelProfile(item: AvailableModel, connectionId: string, config: GlobalConfiguration, limits: ModelOutputLimits, unknownTokens = unknownModelOutputTokens): GlobalModelProfile {
  const model = { id: crypto.randomUUID(), name: item.name, connectionId, modelId: item.id, temperature: null }
  const limit = outputLimit(limits, model, config.connections)
  return { ...model, maxTokens: limit === undefined ? unknownTokens : limit }
}

export function useModelOutputDefaults(config: GlobalConfiguration, setConfig: (config: GlobalConfiguration) => void) {
  const [catalog, setCatalog] = useState<ModelOutputLimits | null>(null)
  const [automatic, setAutomatic] = useState(new Set<string>())

  const loadLimits = async (refresh = false) => {
    if (catalog !== null && !refresh) return catalog
    const limits = await window.chatsupiChat.modelOutputLimits()
    setCatalog(limits)
    return limits
  }

  const apply = (next: GlobalConfiguration, ids: Set<string>, limits: ModelOutputLimits) => {
    setConfig({ ...next, models: next.models.map((model) => {
      if (!ids.has(model.id)) return model
      const limit = outputLimit(limits, model, next.connections)
      return { ...model, maxTokens: limit === undefined ? unknownModelOutputTokens : limit }
    }) })
  }
  return {
    change: (next: GlobalConfiguration) => catalog ? apply(next, automatic, catalog) : setConfig(next),
    loadLimits,
    addModels: async (items: AvailableModel[], connectionId: string, unknownTokens = unknownModelOutputTokens) => {
      const limits = await loadLimits()
      const ids = new Set(automatic)
      const added = items.map(item => {
        const model = newModelProfile(item, connectionId, config, limits, unknownTokens)
        if (unknownTokens === unknownModelOutputTokens || outputLimit(limits, model, config.connections) !== undefined) ids.add(model.id)
        return model
      })
      setAutomatic(ids)
      const first = !config.models.length && added.length === 1 ? added[0].id : config.defaultModelProfileId
      setConfig({ ...config, defaultModelProfileId: first, models: [...config.models, ...added] })
      return added
    },
    setMaxTokens: (id: string, maxTokens: number) => {
      setAutomatic((ids) => new Set([...ids].filter((item) => item !== id)))
      setConfig({ ...config, models: config.models.map((model) => model.id === id ? { ...model, maxTokens } : model) })
    },
    isUnknown: (model: OutputTarget) => model.modelId.trim() !== '' && catalog !== null && outputLimit(catalog, model, config.connections) === undefined,
    markSaved: () => setAutomatic(new Set()),
  }
}
