import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Entity, ModuleInstance } from '../contracts/chat'
import type { ModelSettings } from '../contracts/model'
import { chatPreferencesSchema, connectionProvider, globalConfigurationSchema, type GlobalConfiguration, type GlobalConnection, type SessionSettings } from '../contracts/configuration'
import { toolPreferenceKey } from '../contracts/tools'
import type { ConfigFiles } from './config-files'
import { migrateToolPreferences } from './migrate-tool-preferences'
import { migrateProcessing } from './migrate-processing'
import { migrateVoiceLibrary } from './migrate-voice-library'

export function migrateConfiguration(db: Database.Database, files: ConfigFiles, initial: ModelSettings) {
  files.flush()
  files.migrateSpeechPresets()
  if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='app_settings'").get()) migrateLayeredConfiguration(db, files, initial)
  migrateToolPreferences(db, files)
  const voiceLibraryComplete = migrateVoiceLibrary(db, files)
  migrateProcessing(db, files)
  return { voiceLibraryComplete }
}

function migrateLayeredConfiguration(db: Database.Database, files: ConfigFiles, initial: ModelSettings): void {
  const existing = files.hasGlobal()
  const global: GlobalConfiguration = existing ? files.global() : { schemaVersion: 1, revision: 1, hideExperimentalModules: true, autoApproveAllTools: false, chatPreferences: chatPreferencesSchema.parse({}), connections: [], models: [], personas: [], defaultModelProfileId: '', defaultUserPersonaId: null }
  const modelId = (settings: ModelSettings): string => {
    const { modelId: remoteId, ...provider } = settings.provider
    const identity = (item: typeof settings.provider) => JSON.stringify(item.kind === 'openai-compatible' ? [item.kind, new URL(item.baseUrl).href.replace(/\/$/, ''), item.authMode ?? 'api-key', item.allowInsecureHttp === true] : item.kind === 'google-vertex' ? [item.kind, item.vertex] : [item.kind])
    let connection = global.connections.find((item) => identity(connectionProvider(item, remoteId)) === identity(settings.provider))
    if (!connection) { connection = { id: randomUUID(), name: provider.kind === 'openai-compatible' ? provider.baseUrl.slice(0, 120) : provider.kind === 'anthropic' ? 'Anthropic' : provider.kind === 'google-vertex' ? 'Vertex AI' : 'Google Gemini', ...provider } as GlobalConnection; global.connections.push(connection) }
    let profile = global.models.find((item) => item.connectionId === connection!.id && item.modelId === remoteId && item.maxTokens === settings.maxTokens && item.temperature === settings.temperature)
    if (!profile) { profile = { id: randomUUID(), name: remoteId.slice(0, 120), connectionId: connection.id, modelId: remoteId, maxTokens: settings.maxTokens, temperature: settings.temperature }; global.models.push(profile) }
    return profile.id
  }
  const personaId = (name: string, description: string) => {
    let persona = global.personas.find((item) => item.name === name && item.description === description)
    if (!persona) { persona = { id: randomUUID(), name, description }; global.personas.push(persona) }
    return persona.id
  }
  const defaults = db.prepare('SELECT model_json FROM app_settings WHERE id=1').get() as { model_json: string } | undefined
  if (!existing) {
    global.defaultModelProfileId = modelId(defaults ? JSON.parse(defaults.model_json) : initial)
    global.defaultUserPersonaId = personaId('阿遥', '同行的伙伴。')
  }
  const entities = db.prepare('SELECT id, name, revision, instances_json FROM entities').all() as { id: string; name: string; revision: number; instances_json: string }[]
  const scopes = new Map<string, { persona: string | null; directory: string | null }>()
  const toolKeys = new Map<string, string>()
  const converted: Entity[] = entities.map((row) => {
    const instances: ModuleInstance[] = JSON.parse(row.instances_json)
    const scope: { persona: string | null; directory: string | null } = { persona: global.defaultUserPersonaId, directory: null }
    for (const instance of instances) {
      if (instance.moduleId === 'user-persona') {
        scope.persona = personaId(String(instance.config.name), String(instance.config.description))
        instance.config = { relationship: instance.config.relationship }; instance.configVersion = 2
      } else if (instance.moduleId === 'file-tools') {
        scope.directory = String(instance.config.directory).trim() || null
        const { read, list, search } = instance.config
        const previous = structuredClone(instance.config)
        instance.config = { read, list, search }; instance.configVersion = 2
        for (const toolId of ['read', 'list', 'search']) {
          const key = createHash('sha256').update(JSON.stringify([instance.instanceId, instance.moduleId, '1.0.0', 1, previous, toolId])).digest('hex')
          toolKeys.set(key, toolPreferenceKey({ ...instance, toolId }))
        }
      }
    }
    scopes.set(row.id, scope)
    return { id: row.id, name: row.name, revision: row.revision, instances }
  })
  db.transaction(() => {
    db.exec('ALTER TABLE sessions RENAME COLUMN model_json TO settings_json')
    const rows = db.prepare('SELECT id, entity_id, settings_json, context_json FROM sessions').all() as { id: string; entity_id: string; settings_json: string; context_json: string }[]
    for (const row of rows) {
      const scope = scopes.get(row.entity_id)!
      const settings: SessionSettings = { modelProfileId: modelId(JSON.parse(row.settings_json)), userPersonaId: scope.persona, workspaceDirectory: scope.directory }
      const context = JSON.parse(row.context_json)
      context.disabledTools = context.disabledTools.map((key: string) => toolKeys.get(key) ?? key)
      db.prepare('UPDATE sessions SET settings_json=?, context_json=? WHERE id=?').run(JSON.stringify(settings), JSON.stringify(context), row.id)
    }
    if (existing) global.revision++
    globalConfigurationSchema.parse(global)
    files.saveGlobal(global)
    for (const entity of converted) files.saveEntity(entity)
    db.exec(`ALTER TABLE entities RENAME TO entity_refs;
      ALTER TABLE entity_refs DROP COLUMN name;
      ALTER TABLE entity_refs DROP COLUMN revision;
      ALTER TABLE entity_refs DROP COLUMN instances_json;
      DROP TABLE app_settings;
      DELETE FROM tool_grants;
      DROP TABLE probe_config;
      DROP TABLE probe_runs;`)
  })()
  files.flush()
}
