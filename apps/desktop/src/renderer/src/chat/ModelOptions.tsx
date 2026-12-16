import type { GlobalConfiguration } from '@chatsupi/core/configuration'

export function ModelOptions({ config }: { config: GlobalConfiguration }) {
  return config.connections.map((connection) => {
    const models = config.models.filter((model) => model.connectionId === connection.id)
    return models.length > 0 ? <optgroup key={connection.id} label={connection.name}>
      {models.map((model) => <option key={model.id} value={model.id}>{model.name}{model.modelId && model.name !== model.modelId && ` (${model.modelId})`}</option>)}
    </optgroup> : null
  })
}
