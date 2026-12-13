import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type Database from 'better-sqlite3'
import type { ToolCall } from '@earendil-works/pi-ai'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatEvent, Entity } from '../contracts/chat'
import { globalConfigurationSchema, type GlobalConfiguration } from '../contracts/configuration'
import { memoryConfigSchema, type MemoryConfig } from '../contracts/memory'
import { ModuleRegistry, type ModuleDefinition } from '../modules/registry'
import { assistant, responseStream, testModel } from '../../test-fixtures/pi'
import { ConfigFiles } from '../storage/config-files'
import { processingTables } from '../storage/processing-store'
import { migrateReplyResources } from '../storage/reply-resources'
import { illustrationTables } from '../storage/illustrations'
import { speechTables } from '../storage/speech'
import { migrateMemory } from '../storage/memory-store'
import { ChatService } from './chat-service'

const testMemoryModule: ModuleDefinition<MemoryConfig> = {
  moduleId: 'memory', name: '记忆本', version: '1.0.0', configVersion: 1, repeatable: true,
  defaultConfig: { scope: 'session', role: 'user', position: 'end', depth: 0, read: true, write: true, guidance: '', initial: [] },
  configSchema: memoryConfigSchema, memoryBook: (config) => config,
  editor: { category: 'content', description: '测试记忆', variables: [], hints: [], fields: [] },
  contributeContext: (config, scope, instanceId) => [{
    contributionId: 'notes', name: '记忆与目录', template: false, text: scope.memoryText?.get(instanceId) ?? '', memoryScope: config.scope,
    mode: config.role === 'system' ? { kind: 'system' } : { kind: 'history', role: config.role, position: config.position === 'depth' ? { kind: 'depth', depth: config.depth } : config.position },
  }],
}

import { guideTable } from '../storage/chat-store'
import { runSnapshotTables } from '../storage/run-snapshots'
import { entityToolGrantsTable, structuredToolGrants } from '../storage/migrate-tools'
import { sceneTables, sessionSituationColumn } from '../storage/scenes'
import { entityLibraryTable } from '../storage/entity-library'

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
  raw.exec(entityLibraryTable)
  raw.exec('ALTER TABLE scenes ADD COLUMN options_json TEXT')
  raw.exec(sessionSituationColumn)
  raw.exec(processingTables)
  raw.exec(runSnapshotTables)
  raw.exec(illustrationTables)
  raw.exec(speechTables)
  migrateReplyResources(proxy)
  migrateMemory(proxy)
  return proxy
}

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()!() })

async function createHarness() {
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
    registry, presets: [], guideModules: () => [], configs, catalog: [{ id: 'test-model', name: '测试模型' }],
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

  const waitRun = async (runId: string, owner = sessionId) => {
    for (let i = 0; i < 200; i++) {
      const state = await service.load(owner)
      const pending = state.toolCalls.find((call) => call.runId === runId && call.approval)
      if (pending) service.command({ type: 'tool.approve', sessionId: owner, runId, callId: pending.callId, approvalId: pending.approval!.id, decision: { duration: 'session', range: 'all' } })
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

  return { db, service, sessionId, localId, sharedId, capturedInputs, notices, events, waitRun, planToolThenAnswer, setStream: (fn: StreamFn) => { nextStream = fn } }
}

describe('场景中的记忆与工具授权', () => {
  it('读取记忆只推送调用、审批、步骤和历史增量，写入记忆才要求重读会话', async () => {
    const { service, sessionId, sharedId, waitRun, planToolThenAnswer, events } = await createHarness()
    planToolThenAnswer([
      { id: 'read', args: { operation: 'read', book: sharedId, key: 'pref' } },
      { id: 'write', args: { operation: 'upsert', book: sharedId, key: 'pref', content: '新偏好' } },
    ], '已记下')
    const { session } = await service.load(sessionId)
    const result = await service.command({ type: 'send', sessionId, version: session!.version, text: '查看并修改偏好' })
    if (result.kind !== 'run') throw new Error('未启动运行')
    const state = await waitRun(result.id)
    const changes = events.filter(event => event.type === 'tools')
    const calls = changes.flatMap(event => event.update.kind === 'call' ? [event.update] : [])
    expect(calls.filter(update => update.refresh).map(update => update.call.callId)).toEqual(['write'])
    expect(changes.some(event => event.awaitingApproval && event.update.kind === 'call' && event.update.call.approval)).toBe(true)
    expect(calls.flatMap(update => update.grant ? [update.grant] : [])).toEqual(state.toolGrants)
    for (const call of state.toolCalls) {
      const last = calls.findLast(update => update.call.callId === call.callId)
      expect(last?.call).toEqual(call)
      expect(last?.call.approval).toBeUndefined()
    }
    expect(changes.flatMap(({ update }) => update.kind === 'step' ? [update.step] : [])).toEqual(state.runSteps)
    expect(changes.flatMap(({ update }) => update.kind === 'group' ? [update.group] : [])).toMatchObject([
      { id: state.toolGroups[0].id, enabled: false, messages: state.toolGroups[0].messages },
    ])
    expect(state.toolGroups[0].enabled).toBe(true)
  })

  it('公共回复随会话移动，但两个成员各自读取并授权自己的记忆本', async () => {
    const { service, sessionId, sharedId, waitRun, planToolThenAnswer, events } = await createHarness()
    const first = (await service.load(sessionId)).session!
    planToolThenAnswer([{ id: 'read-a', args: { operation: 'read', book: sharedId, key: 'pref' } }], '只分享公开结论')
    const a = await service.command({ type: 'send', sessionId, version: first.version, text: '请查阅笔记' })
    if (a.kind !== 'run') throw new Error('未启动运行')
    const afterA = await waitRun(a.id)
    const member = await service.command({type:'entity.create',name:'第二位成员',presetId:null})
    if (member.kind !== 'entity') throw new Error('未创建成员')
    const bookId = randomUUID(), instance = afterA.currentEntity!.instances.find(i=>i.instanceId===sharedId)!
    await service.command({type:'entity.save',id:member.id,name:'第二位成员',revision:1,confirmedRemovedIds:[],confirmedSessionIds:[],instances:[{...instance,instanceId:bookId,config:{...instance.config,initial:[{key:'pref',title:'偏好',summary:'',content:'第二位的笔记',enabled:true,mode:'pinned'}]}}]})
    await service.command({type:'session.members',sessionId,version:afterA.session!.version,memberIds:[first.entityId,member.id]})
    const next = (await service.load(sessionId)).session!
    const view = await service.previewInput({type:'generate',sessionId,version:next.version})
    expect(view.ok).toBe(true)
    if (!view.ok) throw new Error(view.error)
    const content = JSON.stringify(view.messages)
    expect(content).toContain('只分享公开结论'); expect(content).toContain('第二位的笔记')
    expect(content).not.toContain('初始偏好'); expect(content).not.toContain('read-a')
    const batch = { type: 'context.participation' as const, sessionId, version: next.version, enabled: false,
      messageIds: [next.messages.at(-1)!.id], groupIds: [afterA.toolGroups[0].id] }
    expect(() => service.command(batch)).toThrow('工具历史')
    expect((await service.load(sessionId)).session).toEqual(next)
    planToolThenAnswer([{id:'read-b',args:{operation:'read',book:bookId,key:'pref'}}], '另一份公开结论')
    const b = await service.command({type:'generate',sessionId,version:next.version})
    if (b.kind !== 'run') throw new Error('未启动成员运行')
    const afterB = await waitRun(b.id)
    expect(events).toContainEqual({type:'tool.approval',sessionId,runId:b.id,callId:'read-b',approvalId:expect.any(String),pending:true})
    expect(afterB.toolGrants.map(g=>g.instanceId)).toEqual(expect.arrayContaining([sharedId,bookId]))
    expect(afterB.session!.scene!.nextSpeakerId).toBe(first.entityId)
    await service.command({ ...batch, version: afterB.session!.version })
    const organized = await service.load(sessionId)
    expect(organized.toolGroups[0]).toEqual({ ...afterA.toolGroups[0], enabled: false })
    const other = await service.previewInput({ type: 'generate', sessionId, version: organized.session!.version, speakerId: member.id })
    if (!other.ok) throw new Error(other.error)
    expect(JSON.stringify(other.messages)).not.toContain('只分享公开结论')
    expect(JSON.stringify(other.messages)).toContain('read-b')
  })
})

describe('记忆本回滚、版本切换、冲突保护与未完成恢复', () => {
  it('重新生成同时回滚会话本与实体记忆本，预览与新请求均不携带旧分支记忆，并在界面提醒', async () => {
    const { service, sessionId, localId, sharedId, capturedInputs, notices, waitRun, planToolThenAnswer } = await createHarness()
    planToolThenAnswer([
      { id: 'c1', args: { operation: 'upsert', book: localId, key: 'scene', title: '场景', content: '旧分支地牢' } },
      { id: 'c2', args: { operation: 'upsert', book: sharedId, key: 'pref', content: '旧分支偏好' } },
    ], '第一版回复')
    const s0 = (await service.load(sessionId)).session!
    const r1 = await service.command({ type: 'send', sessionId, version: s0.version, text: '推进剧情' })
    if (r1.kind !== 'run') throw new Error('未启动运行')
    const afterFirst = await waitRun(r1.id)
    expect(afterFirst.memoryBooks.find((b) => b.instanceId === localId)!.entries).toMatchObject([{ key: 'scene', content: '旧分支地牢' }])
    expect(afterFirst.memoryBooks.find((b) => b.instanceId === sharedId)!.entries).toMatchObject([{ key: 'pref', content: '旧分支偏好' }])

    const replyId = afterFirst.session!.messages.at(-1)!.id
    // 预览重新生成：上下文应已回滚，但数据库本身不被预览改写
    const preview = await service.previewInput({ type: 'regenerate', sessionId, version: afterFirst.session!.version, messageId: replyId })
    expect(preview.ok).toBe(true)
    if (preview.ok) {
      const joined = JSON.stringify(preview.messages)
      expect(joined).not.toContain('旧分支地牢')
      expect(joined).not.toContain('旧分支偏好')
      expect(joined).toContain('初始偏好')
    }
    expect((await service.load(sessionId)).memoryBooks.find((b) => b.instanceId === localId)!.entries).toHaveLength(1)

    capturedInputs.length = 0
    notices.length = 0
    planToolThenAnswer([
      { id: 'c3', args: { operation: 'upsert', book: localId, key: 'scene', title: '场景', content: '新分支酒馆' } },
    ], '第二版回复')
    const r2 = await service.command({ type: 'regenerate', sessionId, version: afterFirst.session!.version, messageId: replyId })
    if (r2.kind !== 'run') throw new Error('未启动重新生成')
    const afterRegen = await waitRun(r2.id)

    expect(capturedInputs[0]).not.toContain('旧分支地牢')
    expect(capturedInputs[0]).not.toContain('旧分支偏好')
    expect(capturedInputs[0]).toContain('初始偏好')
    expect(afterRegen.memoryBooks.find((b) => b.instanceId === localId)!.entries).toMatchObject([{ key: 'scene', content: '新分支酒馆' }])
    expect(afterRegen.memoryBooks.find((b) => b.instanceId === sharedId)!.entries).toMatchObject([{ key: 'pref', content: '初始偏好' }])
    expect(notices.at(0)?.message).toContain('已回滚原回复写入的记忆')
    expect(notices.at(-1)?.message).toBe('已回滚上一版回复写入的记忆：「会话状态本」（scene）、「实体记忆本 · 跨会话共享」（pref）。')
  })

  it('重新生成中途失败或取消时，撤回半截写入并恢复原回复的记忆状态', async () => {
    const { service, sessionId, localId, sharedId, notices, waitRun, planToolThenAnswer } = await createHarness()
    planToolThenAnswer([
      { id: 'c1', args: { operation: 'upsert', book: localId, key: 'quest', content: '原回复进度' } },
      { id: 'c2', args: { operation: 'upsert', book: sharedId, key: 'pref', content: '原回复偏好' } },
    ], '稳定的原回复')
    const s0 = (await service.load(sessionId)).session!
    const r1 = await service.command({ type: 'send', sessionId, version: s0.version, text: '开始任务' })
    if (r1.kind !== 'run') throw new Error('未启动')
    const state1 = await waitRun(r1.id)
    const replyId = state1.session!.messages.at(-1)!.id

    notices.length = 0
    // 重新生成中途先写入半截新记忆，随后模型请求报错失败
    planToolThenAnswer([
      { id: 'c-half', args: { operation: 'upsert', book: localId, key: 'half', content: '半截脏状态' } },
    ], 'error')
    const rFail = await service.command({ type: 'regenerate', sessionId, version: state1.session!.version, messageId: replyId })
    if (rFail.kind !== 'run') throw new Error('未启动')
    const afterFail = await waitRun(rFail.id)

    expect(afterFail.session!.messages.at(-1)!.text).toBe('稳定的原回复')
    expect(afterFail.memoryBooks.find((b) => b.instanceId === localId)!.entries).toMatchObject([{ key: 'quest', content: '原回复进度' }])
    expect(afterFail.memoryBooks.find((b) => b.instanceId === sharedId)!.entries).toMatchObject([{ key: 'pref', content: '原回复偏好' }])
    expect(notices.at(-1)?.message).toContain('重新生成未完成，已恢复原回复的记忆状态')
  })

  it('只读会话重新生成失败，不覆盖另一个会话刚提交的共享记忆', async () => {
    const { service, sessionId, sharedId, waitRun, setStream, planToolThenAnswer } = await createHarness()
    const first = (await service.load(sessionId)).session!
    const sent = await service.command({ type: 'send', sessionId, version: first.version, text: '开始' })
    if (sent.kind !== 'run') throw new Error('未启动')
    const session = (await waitRun(sent.id)).session!
    await service.command({ type: 'memory.read-only', sessionId, version: session.version, instanceId: sharedId, readOnly: true })
    const other = await service.command({ type: 'session.create', entityId: session.entityId })
    if (other.kind !== 'session') throw new Error('未创建会话')
    let started!: () => void, release!: () => void
    const entered = new Promise<void>((resolve) => { started = resolve }), gate = new Promise<void>((resolve) => { release = resolve })
    setStream(async () => { started(); await gate; return responseStream({ ...assistant(''), stopReason: 'error' }) })
    const rerun = await service.command({ type: 'regenerate', sessionId, version: (await service.load(sessionId)).session!.version, messageId: session.messages.at(-1)!.id })
    if (rerun.kind !== 'run') throw new Error('未启动重新生成')
    try {
      await entered
      planToolThenAnswer([{ id: 'shared-write', args: { operation: 'upsert', book: sharedId, key: 'pref', content: '另一会话的新偏好' } }], '已保存')
      const written = await service.command({ type: 'send', sessionId: other.id, version: (await service.load(other.id)).session!.version, text: '更新偏好' })
      if (written.kind !== 'run') throw new Error('未启动共享记忆写入')
      const before = await waitRun(written.id, other.id)
      expect(before.executions.at(-1)?.status).toBe('succeeded')
      expect(before.memoryBooks.find((book) => book.instanceId === sharedId)!.entries[0].content).toBe('另一会话的新偏好')
    } finally { release() }
    const after = await waitRun(rerun.id)
    expect(after.executions.at(-1)?.status).toBe('failed')
    expect(after.memoryBooks.find((book) => book.instanceId === sharedId)!.entries[0].content).toBe('另一会话的新偏好')
  })

  it('切换回复版本双向同步记忆，手动修改过的条目受冲突保护不被覆盖并提示保留项', async () => {
    const { service, sessionId, localId, sharedId, notices, waitRun, planToolThenAnswer } = await createHarness()
    planToolThenAnswer([
      { id: 'v1-a', args: { operation: 'upsert', book: localId, key: 'route', content: '东门路线' } },
      { id: 'v1-b', args: { operation: 'upsert', book: sharedId, key: 'pref', content: '版本一偏好' } },
    ], '版本一正文')
    const s0 = (await service.load(sessionId)).session!
    const r1 = await service.command({ type: 'send', sessionId, version: s0.version, text: '选路线' })
    if (r1.kind !== 'run') throw new Error('未启动')
    const s1 = await waitRun(r1.id)
    const replyId = s1.session!.messages.at(-1)!.id

    planToolThenAnswer([
      { id: 'v2-a', args: { operation: 'upsert', book: localId, key: 'route', content: '北港路线' } },
      { id: 'v2-b', args: { operation: 'upsert', book: sharedId, key: 'pref', content: '版本二偏好' } },
    ], '版本二正文')
    const r2 = await service.command({ type: 'regenerate', sessionId, version: s1.session!.version, messageId: replyId })
    if (r2.kind !== 'run') throw new Error('未启动')
    const s2 = await waitRun(r2.id)

    notices.length = 0
    await service.command({ type: 'message.version', sessionId, version: s2.session!.version, messageId: replyId, runId: r1.id })
    const backToV1 = await service.load(sessionId)
    expect(backToV1.memoryBooks.find((b) => b.instanceId === localId)!.entries).toMatchObject([{ key: 'route', content: '东门路线' }])
    expect(backToV1.memoryBooks.find((b) => b.instanceId === sharedId)!.entries).toMatchObject([{ key: 'pref', content: '版本一偏好' }])
    expect(notices.at(-1)?.message).toBe('已随回复版本同步记忆：「会话状态本」（route）、「实体记忆本 · 跨会话共享」（pref）。')

    // 用户手动改写实体记忆本中的 pref，再切回版本二：route 应同步为北港路线，而 pref 保留手动修改
    const sharedBook = backToV1.memoryBooks.find((b) => b.instanceId === sharedId)!
    await service.command({
      type: 'memory.save', sessionId, version: backToV1.session!.version, instanceId: sharedId, revision: sharedBook.revision,
      create: false, entry: { ...sharedBook.entries[0]!, content: '用户手动修订偏好' },
    })
    notices.length = 0
    const latestSession = (await service.load(sessionId)).session!
    await service.command({ type: 'message.version', sessionId, version: latestSession.version, messageId: replyId, runId: r2.id })
    const switchedWithManual = await service.load(sessionId)
    expect(switchedWithManual.memoryBooks.find((b) => b.instanceId === localId)!.entries).toMatchObject([{ key: 'route', content: '北港路线' }])
    expect(switchedWithManual.memoryBooks.find((b) => b.instanceId === sharedId)!.entries).toMatchObject([{ key: 'pref', content: '用户手动修订偏好' }])
    expect(notices.at(-1)?.message).toBe('已随回复版本同步记忆：「会话状态本」（route）；保留后续已修改项：「实体记忆本 · 跨会话共享」（pref）。')
  })

  it('分叉只倒放已采用回复的会话记忆，保留人工冲突与共享记忆，不继承工具授权', async () => {
    const { db, service, sessionId, localId, sharedId, notices, waitRun, planToolThenAnswer } = await createHarness()
    const write = (id: string, book: string, key: string, content: string) => ({ id, args: { operation: 'upsert', book, key, content } })
    const latest = async () => (await service.load(sessionId)).session!.version
    const send = async (text: string) => {
      const run = await service.command({ type: 'send', sessionId, version: await latest(), text })
      if (run.kind !== 'run') throw new Error('未启动')
      return waitRun(run.id)
    }
    planToolThenAnswer([write('initial', localId, 'route', '灰港')], '出发')
    const cut = (await send('计划路线')).session!.messages.at(-1)!
    planToolThenAnswer([
      write('route-a', localId, 'route', '东门'), write('note-a', localId, 'note', '自动记录'), write('shared', sharedId, 'pref', '后续共享设定'),
    ], '去东门')
    const adopted = await send('选择下一站')
    const tail = adopted.session!.messages.at(-1)!
    planToolThenAnswer([write('route-b', localId, 'route', '北港')], '去北港')
    const regenerated = await service.command({ type: 'regenerate', sessionId, version: await latest(), messageId: tail.id })
    if (regenerated.kind !== 'run') throw new Error('未启动')
    await waitRun(regenerated.id)
    const setOriginalToolResult = db.prepare("UPDATE tool_calls SET json=json_set(json, '$.result', ?) WHERE run_id=? AND call_id='route-a'")
    setOriginalToolResult.run('{', tail.runId)
    const newerFork = await service.command({ type: 'session.fork', sessionId, version: await latest(), messageId: cut.id })
    if (newerFork.kind !== 'session') throw new Error('未从已采用版本创建分叉')
    expect((await service.load(newerFork.id)).memoryBooks.find(({ instanceId }) => instanceId === localId)!.entries).toMatchObject([{ key: 'route', content: '灰港' }])
    setOriginalToolResult.run(adopted.toolCalls.find(({ callId }) => callId === 'route-a')!.result, tail.runId)
    await service.command({ type: 'message.version', sessionId, version: await latest(), messageId: tail.id, runId: tail.runId! })
    const book = (await service.load(sessionId)).memoryBooks.find(({ instanceId }) => instanceId === localId)!
    await service.command({ type: 'memory.save', sessionId, version: await latest(), instanceId: localId, revision: book.revision, create: false,
      entry: { ...book.entries.find(({ key }) => key === 'note')!, content: '手动补记' } })
    const before = await service.load(sessionId)
    const forkCommand = { type: 'session.fork', sessionId, version: before.session!.version, messageId: cut.id } as const
    const fork = await service.command(forkCommand)
    if (fork.kind !== 'session') throw new Error('未创建分叉')
    const branch = await service.load(fork.id)
    expect(branch.memoryBooks.find(({ instanceId }) => instanceId === localId)!.entries).toMatchObject([
      { key: 'route', content: '灰港' }, { key: 'note', content: '手动补记' },
    ])
    expect(branch.memoryBooks.find(({ instanceId }) => instanceId === sharedId)!.entries).toMatchObject([{ key: 'pref', content: '后续共享设定' }])
    expect(notices.at(-1)).toEqual({ sessionId: fork.id, message: expect.stringContaining('note') })
    expect(before.toolGrants.length).toBeGreaterThan(0)
    expect(branch.toolGrants).toEqual([]); expect(branch.toolGroups).toEqual([]); expect(branch.toolCalls).toEqual([])
    expect((await service.load(sessionId)).memoryBooks).toEqual(before.memoryBooks)

    setOriginalToolResult.run('{', tail.runId)
    expect(() => service.command(forkCommand)).toThrow('记忆写入记录损坏')
    expect((await service.load(null)).sessions.map(({ id }) => id)).toEqual([sessionId, newerFork.id, fork.id])
  })

  it('批量调整消息和工具历史只改参与状态，删除后续消息按写入顺序回滚记忆并保留执行记录', async () => {
    const { service, sessionId, localId, waitRun, planToolThenAnswer } = await createHarness()
    const send = async (id: string, content: string) => {
      planToolThenAnswer([{ id, args: { operation: 'upsert', book: localId, key: 'route', content } }], content)
      const run = await service.command({ type: 'send', sessionId, version: (await service.load(sessionId)).session!.version, text: `去${content}` })
      if (run.kind !== 'run') throw new Error('未启动')
      return waitRun(run.id)
    }
    const kept = await send('first', '东门')
    const anchor = kept.session!.messages.at(-1)!
    const middle = await send('second', '北港')
    const before = await send('third', '南站')
    const batch = { type: 'context.participation' as const, sessionId, version: before.session!.version, enabled: false,
      messageIds: [anchor.id, middle.session!.messages.at(-1)!.id], groupIds: [before.toolGroups.at(-1)!.id] }
    expect(() => service.command({ ...batch, groupIds: [...batch.groupIds, randomUUID()] })).toThrow('工具历史')
    expect((await service.load(sessionId)).session).toEqual(before.session)
    await service.command(batch)
    const excluded = await service.load(sessionId)
    expect(excluded.session!.version).toBe(batch.version + 1)
    expect(excluded.session!.messages).toEqual(before.session!.messages)
    expect(excluded.session!.context.entries.filter(entry => entry.source.kind === 'message' && !entry.enabled)).toHaveLength(2)
    expect(excluded.toolGroups.map(group => group.enabled)).toEqual([true, true, false])
    expect(excluded.memoryBooks).toEqual(before.memoryBooks)
    const cut = { type: 'message.deleteAfter', sessionId, messageId: anchor.id, version: excluded.session!.version } as const
    expect(() => service.command({ ...cut, version: before.session!.version })).toThrow()
    expect(() => service.command({ ...cut, messageId: randomUUID() })).toThrow()
    await service.command(cut)
    const after = await service.load(sessionId)
    expect(after.session!.version).toBe(cut.version + 1)
    expect(after.session!.messages).toEqual(kept.session!.messages)
    expect(after.session!.context.entries.filter(item => item.source.kind === 'message')).toHaveLength(kept.session!.messages.length)
    expect(after.toolGroups.map(group => group.enabled)).toEqual([true, false, false])
    expect(after.toolCalls).toEqual(before.toolCalls)
    expect(after.executions).toEqual(before.executions)
    expect(after.memoryBooks.find(book => book.instanceId === localId)!.entries).toMatchObject([{ key: 'route', content: '东门' }])
  })

  it('成功写入的历史记录损坏时仍可查看会话，但不删除回复或部分回滚记忆', async () => {
    const { db, service, sessionId, localId, waitRun, planToolThenAnswer } = await createHarness()
    planToolThenAnswer([
      { id: 'kept-write', args: { operation: 'upsert', book: localId, key: 'plan', content: '已保存计划' } },
      { id: 'damaged-write', args: { operation: 'upsert', book: localId, key: 'progress', content: '已完成进度' } },
    ], '已保存回复')
    const { session } = await service.load(sessionId)
    const run = await service.command({ type: 'send', sessionId, version: session!.version, text: '记录进度' })
    if (run.kind !== 'run') throw new Error('未启动运行')
    const before = await waitRun(run.id)
    const reply = before.session!.messages.at(-1)!
    expect(before.memoryBooks.find(({ instanceId }) => instanceId === localId)!.entries.map(({ key }) => key)).toEqual(['plan', 'progress'])
    db.prepare("UPDATE tool_calls SET json = json_set(json, '$.result', ?) WHERE run_id = ? AND call_id = ?")
      .run('{', run.id, 'damaged-write')
    const damaged = await service.load(sessionId)
    await expect(service.previewInput({ type: 'regenerate', sessionId, version: damaged.session!.version, messageId: reply.id })).rejects.toThrow('记忆写入记录损坏')
    expect(() => service.command({ type: 'message.deleteAfter', sessionId, version: damaged.session!.version, messageId: damaged.session!.messages[0].id }))
      .toThrow('记忆写入记录损坏')
    expect(() => service.command({ type: 'message.delete', sessionId, version: damaged.session!.version, messageId: reply.id }))
      .toThrow('记忆写入记录损坏')
    const after = await service.load(sessionId)
    expect(after.session).toEqual(before.session)
    expect(after.memoryBooks).toEqual(before.memoryBooks)
  })

  it('断点继续替换回复时复用已执行的记忆结果，新版本仍可撤销对应写入', async () => {
    const { service, sessionId, localId, waitRun, planToolThenAnswer, setStream, capturedInputs } = await createHarness()
    const keys = (value: Awaited<ReturnType<typeof waitRun>>) => value.memoryBooks.find(book => book.instanceId === localId)!.entries.map(entry => entry.key)
    planToolThenAnswer([{ id: 'old-write', args: { operation: 'upsert', book: localId, key: 'old', content: '原回复' } }], '旧答')
    const original = await service.command({ type: 'send', sessionId, version: (await service.load(sessionId)).session!.version, text: '开始' })
    if (original.kind !== 'run') throw new Error('未启动')
    const initial = await waitRun(original.id), reply = initial.session!.messages.at(-1)!
    planToolThenAnswer([{ id: 'retained-write', args: { operation: 'upsert', book: localId, key: 'new', content: '断点前写入' } }], 'error')
    const replacement = await service.command({ type: 'regenerate', sessionId, version: initial.session!.version, messageId: reply.id })
    if (replacement.kind !== 'run') throw new Error('未启动替换')
    const failed = await waitRun(replacement.id)
    expect(keys(failed)).toEqual(['old'])
    setStream(() => responseStream(assistant('新答')))
    const resumed = await service.command({ type: 'resume', sessionId, version: failed.session!.version, runId: replacement.id })
    if (resumed.kind !== 'run') throw new Error('未启动续跑')
    const done = await waitRun(resumed.id)
    expect(done.session!.messages.at(-1)).toMatchObject({ id: reply.id, text: '新答', runId: resumed.id })
    expect(keys(done)).toEqual(['new'])
    expect(capturedInputs.at(-1)).toContain('retained-write')
    expect(capturedInputs.at(-1)).not.toContain('old-write')
    expect(done.toolCalls).toEqual(failed.toolCalls)
    expect(done.memoryWriteMessageIds).toContain(reply.id)
    await service.command({ type: 'message.delete', sessionId, version: done.session!.version, messageId: reply.id })
    expect(keys(await service.load(sessionId))).toEqual([])
  })

  it('从头重试不继承失败尝试的写入提示', async () => {
    const { service, sessionId, localId, waitRun, planToolThenAnswer, setStream } = await createHarness()
    planToolThenAnswer([{ id: 'discarded', args: { operation: 'upsert', book: localId, key: 'note', content: '旧尝试' } }], 'error')
    const first = await service.command({ type: 'generate', sessionId, version: (await service.load(sessionId)).session!.version })
    if (first.kind !== 'run') throw new Error('未启动')
    const failed = await waitRun(first.id)
    setStream(() => responseStream(assistant('没有写入的新答')))
    const retry = await service.command({ type: 'retry', sessionId, version: failed.session!.version, runId: first.id })
    if (retry.kind !== 'run') throw new Error('未启动重试')
    const done = await waitRun(retry.id)
    expect(done.session!.messages.at(-1)).toMatchObject({ runId: retry.id, text: '没有写入的新答' })
    expect(done.toolCalls).toEqual(failed.toolCalls)
    expect(done.memoryWriteMessageIds).toEqual([])
  })

  it('未完成运行点击重试与删除回复消息均回滚对应记忆，并保留只读执行记录', async () => {
    const { service, sessionId, localId, notices, waitRun, planToolThenAnswer, setStream } = await createHarness()
    planToolThenAnswer([
      { id: 'fail-1', args: { operation: 'upsert', book: localId, key: 'draft-step', content: '失败尝试写入' } },
    ], 'error')
    const s0 = (await service.load(sessionId)).session!
    const failedRun = await service.command({ type: 'send', sessionId, version: s0.version, text: '执行任务' })
    if (failedRun.kind !== 'run') throw new Error('未启动')
    const afterFailed = await waitRun(failedRun.id)
    expect(afterFailed.memoryBooks.find((b) => b.instanceId === localId)!.entries).toMatchObject([{ key: 'draft-step', content: '失败尝试写入' }])

    // 点击重试：应回滚上次失败运行写入的 draft-step
    notices.length = 0
    planToolThenAnswer([
      { id: 'ok-1', args: { operation: 'upsert', book: localId, key: 'final-step', content: '正式完成进度' } },
    ], '重试成功回复')
    const retryRun = await service.command({ type: 'retry', sessionId, version: afterFailed.session!.version, runId: failedRun.id })
    if (retryRun.kind !== 'run') throw new Error('未启动重试')
    const afterRetry = await waitRun(retryRun.id)
    expect(notices[0]?.message).toBe('已回滚上次未完成运行写入的记忆：「会话状态本」（draft-step）。')
    expect(afterRetry.memoryBooks.find((b) => b.instanceId === localId)!.entries).toEqual([
      expect.objectContaining({ key: 'final-step', content: '正式完成进度' }),
    ])

    // 删除该条成功回复：回滚 final-step，同时原始 toolCalls 记录完好保留
    notices.length = 0
    setStream(() => responseStream(assistant('unused')))
    const replyId = afterRetry.session!.messages.at(-1)!.id
    const callCountBefore = afterRetry.toolCalls.length
    await service.command({ type: 'message.delete', sessionId, version: afterRetry.session!.version, messageId: replyId })
    const afterDelete = await service.load(sessionId)
    expect(afterDelete.memoryBooks.find((b) => b.instanceId === localId)!.entries).toEqual([])
    expect(afterDelete.toolCalls).toHaveLength(callCountBefore)
    expect(notices.at(-1)?.message).toBe('已随删除回复回滚记忆：「会话状态本」（final-step）。')
  })
})
