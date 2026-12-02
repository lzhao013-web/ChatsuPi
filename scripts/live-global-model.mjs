import { randomUUID } from 'node:crypto'

export async function configureGlobalModel(command, load, settings, apiKey) {
  const config = (await load()).global
  config.chatPreferences.downloadTokenizers = false
  const connectionId = randomUUID(), modelProfileId = randomUUID()
  const { modelId, ...provider } = settings.provider
  config.connections.push({ id: connectionId, name: '真实验收连接', ...provider })
  config.models.push({ id: modelProfileId, name: '真实验收模型', connectionId, modelId, maxTokens: settings.maxTokens, temperature: settings.temperature, ...(settings.capabilities ? { capabilities: settings.capabilities } : {}) })
  config.defaultModelProfileId = modelProfileId
  await command({ type: 'global.save', config })
  if (apiKey) await command({ type: 'connection.key', connectionId, key: apiKey })
}
