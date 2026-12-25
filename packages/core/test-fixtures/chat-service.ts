import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type Database from 'better-sqlite3'
import type { ToolCall } from '@earendil-works/pi-ai'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import { afterEach } from 'vitest'
import type { ChatEvent, Entity } from '../src/contracts/chat'
import { globalConfigurationSchema, type GlobalConfiguration } from '../src/contracts/configuration'
import { memoryConfigSchema, memoryIdentity, type MemoryConfig } from '../src/contracts/memory'
import { ModuleRegistry, type ModuleDefinition } from '../src/modules/registry'
import { assistant, responseStream, testModel } from './pi'
import { ConfigFiles } from '../src/storage/config-files'
import { processingTables } from '../src/storage/processing-store'
import { migrateReplyResources } from '../src/storage/reply-resources'
import { drawingJobTable, illustrationTables } from '../src/storage/illustrations'
import { speechTables } from '../src/storage/speech'
import { migrateMemory } from '../src/storage/memory-store'
import { ChatService } from '../src/runtime/chat-service'
import type { SelectTokenCounter } from '../src/context/token-count'

const testMemoryModule: ModuleDefinition<MemoryConfig> = {
  ...memoryIdentity, name: '记忆本', repeatable: true,
  defaultConfig: { scope: 'session', role: 'user', position: 'end', depth: 0, read: true, write: true, guidance: '', initial: [] },
  configSchema: memoryConfigSchema, memoryBook: (config) => config,
  editor: { category: 'content', description: '测试记忆', variables: [], hints: [], fields: [] },
  contributeContext: (config, scope, instanceId) => [{
    contributionId: 'notes', name: '记忆与目录', template: false, text: scope.memoryText?.get(instanceId) ?? '', memoryScope: config.scope,
    mode: config.role === 'system' ? { kind: 'system' } : { kind: 'history', role: config.role, position: config.position === 'depth' ? { kind: 'depth', depth: config.depth } : config.position },
  }],
}

import { guideTable } from '../src/storage/chat-store'
import { initialSessionTable } from '../src/storage/initial-sessions'
import { runSnapshotTables } from '../src/storage/run-snapshots'
import { entityToolGrantsTable, structuredToolGrants } from '../src/storage/migrate-tools'
import { sceneTables, sessionSituationColumn } from '../src/storage/scenes'
import { sceneStatusWriters, statusTurnTable } from '../src/storage/status-store'
import { entityLibraryTable } from '../src/storage/entity-library'

function createTestDatabase(): Database.Database & { close: () => void } {
  const raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON;')
  raw.exec(`
    CREATE TABLE config_publications (id INTEGER PRIMARY KEY, path TEXT NOT NULL, content TEXT, previous_hash TEXT);
    CREATE TABLE configuration_initializations (name TEXT PRIMARY KEY);
    CREATE TABLE entity_refs (id TEXT PRIMARY KEY, pinned_at INTEGER);
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, entity_id TEXT NOT NULL REFERENCES entity_refs(id) ON DELETE CASCADE,
      title TEXT NOT NULL, version INTEGER NOT NULL, settings_json TEXT NOT NULL,
      context_json TEXT NOT NULL, messages_json TEXT NOT NULL, needs_title INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE session_visits (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      opened_at INTEGER NOT NULL
    );
    CREATE TABLE chat_runs (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      status TEXT NOT NULL, trigger TEXT NOT NULL, result_json TEXT NOT NULL, retried_run_id TEXT,
      text TEXT NOT NULL DEFAULT '', error TEXT, input_json TEXT NOT NULL, created_at TEXT NOT NULL,
      reply_id TEXT, output_message_id TEXT, after_message_id TEXT
    );
    CREATE TABLE dismissed_execution_cards (run_id TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE);
    CREATE TABLE request_snapshots (run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE, sequence INTEGER NOT NULL, payload_json TEXT NOT NULL, sources_json TEXT, PRIMARY KEY (run_id, sequence));
    CREATE TABLE run_steps (run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE, sequence INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (run_id, sequence));
    CREATE TABLE tool_groups (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, json TEXT NOT NULL);
    CREATE TABLE tool_calls (run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE, call_id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (run_id, call_id));
    CREATE TABLE tool_grants (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, key TEXT NOT NULL, scope TEXT NOT NULL, instance_id TEXT NOT NULL, PRIMARY KEY (session_id, key, scope));
  `)
  let depth = 0
  const proxy = new Proxy(raw, {
    get(target, prop, receiver) {
      if (prop === 'prepare') return (sql: string) => {
        const statement = target.prepare(sql)
        return Object.assign(statement, { pluck: () => ({
          all: (...args: SQLInputValue[]) => statement.all(...args).map(row => Object.values(row)[0]),
          get: (...args: SQLInputValue[]) => Object.values(statement.get(...args) ?? {})[0],
        }) })
      }
      if (prop === 'inTransaction') return depth > 0
      if (prop === 'transaction') {
        return <T extends (...args: never[]) => unknown>(fn: T) => (...args: Parameters<T>): ReturnType<T> => {
          const savepoint = `sp_${++depth}`
          target.exec(depth === 1 ? 'BEGIN' : `SAVEPOINT ${savepoint}`)
          try {
            const out = fn(...args) as ReturnType<T>
            target.exec(depth === 1 ? 'COMMIT' : `RELEASE ${savepoint}`)
            return out
          } catch (error) {
            target.exec(depth === 1 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}`)
            if (depth > 1) target.exec(`RELEASE ${savepoint}`)
            throw error
          } finally {
            depth--
          }
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  }) as unknown as Database.Database & { close: () => void }
  raw.exec(guideTable)
  raw.exec(entityToolGrantsTable)
  raw.exec(structuredToolGrants)
  raw.exec(sceneTables)
  raw.exec(initialSessionTable)
  raw.exec(entityLibraryTable)
  raw.exec(`ALTER TABLE scenes ADD COLUMN pinned_at INTEGER;
    ALTER TABLE scenes ADD COLUMN options_json TEXT;
    CREATE TABLE scene_status (scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
      binding TEXT NOT NULL, owner TEXT NOT NULL, values_json TEXT NOT NULL, PRIMARY KEY(scene_id, binding, owner));`)
  raw.exec(statusTurnTable)
  raw.exec(sceneStatusWriters)
  raw.exec(sessionSituationColumn)
  raw.exec(processingTables)
  raw.exec(runSnapshotTables)
  raw.exec(illustrationTables)
  raw.exec(drawingJobTable)
  raw.exec(speechTables)
  migrateReplyResources(proxy)
  migrateMemory(proxy)
  return proxy
}

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()!() })

export async function createHarness(selectTokenCounter?: SelectTokenCounter) {
  const dir = mkdtempSync(join(tmpdir(), 'chatsupi-memory-sync-'))
  const db = createTestDatabase()
  cleanups.push(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const registry = new ModuleRegistry()
  registry.register(testMemoryModule)
  const configs = new ConfigFiles(dir, db)
  const connectionId = randomUUID(), modelId = randomUUID()
  const global: GlobalConfiguration = globalConfigurationSchema.parse({
    schemaVersion: 1, revision: 1,
    connections: [{ id: connectionId, name: '测试连接', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'none' }],
    models: [{ id: modelId, name: '测试模型', connectionId, modelId: 'test-model', maxTokens: 512, temperature: null }],
    defaultModelProfileId: modelId, personas: [], defaultUserPersonaId: null,
    chatPreferences: { sendShortcut: 'enter', autoSessionTitle: false, notifyReplyCompleted: false, notifyToolApproval: false },
  })
  db.transaction(() => configs.saveGlobal(global))()
  configs.flush()

  let nextStream: StreamFn = () => responseStream(assistant('默认回答'))
  const capturedInputs: string[] = []
  const notices: { sessionId: string; message: string }[] = []
  const events: ChatEvent[] = []

  const service = new ChatService(db, {
    registry, selectTokenCounter, presets: [], guideModules: () => [], configs, catalog: [{ id: 'test-model', name: '测试模型' }],
    validateModel: () => {}, readMessageImage: () => { throw new Error('没有测试图片') }, restoreEntityImages: () => {},
    credentials: { has: () => true, save: () => {} },
    searchCredentials: { has: () => false, save: () => {} },
    prepare: () => ({
      model: testModel,
      options: {
        onPayload: (payload) => { capturedInputs.push(JSON.stringify(payload)) },
      },
      streamFn: (model, context, options) => {
        capturedInputs.push(JSON.stringify(context.messages))
        return nextStream(model, context, options)
      },
    }),
    emit: (event) => {
      events.push(event)
      if (event.type === 'memory.notice') notices.push({ sessionId: event.sessionId, message: event.message })
    },
    onFatal: () => { throw new Error('unexpected fatal') },
  })

  const localId = randomUUID(), sharedId = randomUUID()
  const created = service.command({ type: 'entity.create', name: '测试实体', presetId: null })
  if (!('id' in created)) throw new Error('实体创建失败')
  const entity: Entity = {
    ...(await service.load(null)).entities.find(item => item.id === created.id)!,
    instances: [
      { instanceId: localId, moduleId: 'memory', name: '会话状态本', configVersion: 1, enabled: true, config: { scope: 'session', role: 'user', position: 'end', depth: 0, read: true, write: true, guidance: '', initial: [] } },
      { instanceId: sharedId, moduleId: 'memory', name: '实体记忆本', configVersion: 1, enabled: true, config: { scope: 'entity', role: 'system', position: 'end', depth: 0, read: true, write: true, guidance: '', initial: [{ key: 'pref', title: '偏好', content: '初始偏好', summary: '初始摘要', mode: 'pinned', enabled: true }] } },
    ],
  }
  service.command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const sessionCreated = service.command({ type: 'session.create', entityId: entity.id, title: '主会话' })
  if (!('id' in sessionCreated)) throw new Error('会话创建失败')
  const sessionId = sessionCreated.id

  const waitRun = async (runId: string, owner = sessionId, range: 'all' | 'resource' = 'all') => {
    for (let i = 0; i < 200; i++) {
      const state = await service.load(owner)
      const pending = state.toolCalls.find((call) => call.runId === runId && call.approval)
      if (pending) service.command({ type: 'tool.approve', sessionId: owner, runId, callId: pending.callId, approvalId: pending.approval!.id, decision: { duration: 'session', range } })
      if (!state.active.some((run) => run.runId === runId)) return state
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error('运行未在预期时间内完成')
  }

  const planToolThenAnswer = (calls: { id: string; args: ToolCall['arguments'] }[], answer: string | 'error') => {
    let step = 0
    nextStream = () => {
      step++
      if (step === 1) {
        const msg = assistant('')
        msg.content = calls.map((item) => ({ type: 'toolCall' as const, id: item.id, name: 'memory', arguments: item.args }))
        msg.stopReason = 'toolUse'
        return responseStream(msg)
      }
      if (answer === 'error') {
        const failed = assistant('')
        failed.stopReason = 'error'
        return responseStream(failed)
      }
      return responseStream(assistant(answer))
    }
  }

  return { db, configs, service, registry, sessionId, localId, sharedId, capturedInputs, notices, events, waitRun, planToolThenAnswer, setStream: (fn: StreamFn) => { nextStream = fn } }
}
