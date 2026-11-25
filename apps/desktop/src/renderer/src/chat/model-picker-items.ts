import type { GlobalConfiguration, GlobalModelProfile } from '@chatsupi/core/configuration'

export function modelPickerItems({ models, connections, modelPicker }: GlobalConfiguration) {
  const entries = new Map(modelPicker?.map((entry, index) => [entry.modelProfileId, { index, folded: entry.folded === true }]))
  const connectionNames = new Map(connections.map(({ id, name }) => [id, name]))
  return models.map((model) => {
    const entry = entries.get(model.id)
    return { model, folded: entry?.folded ?? false, order: entry?.index ?? entries.size, connectionName: connectionNames.get(model.connectionId)! }
  }).sort((a, b) => a.order - b.order)
}

export function modelPickerName(model: GlobalModelProfile) {
  return model.name || model.modelId
}

export function modelPickerDetail(model: GlobalModelProfile, connectionName: string) {
  return modelPickerName(model) === model.modelId ? connectionName : `${connectionName} · ${model.modelId}`
}
