import { ReplyRelations } from '../contracts/reply-relations'
import { ToolStore } from './tool-store'
import { InitialSessionStore } from './initial-sessions'
import { EntityLibraryStore } from './entity-library'
import { SceneStore } from './scenes'
import { packInput, unpackJson, readSnapshots, saveSnapshot, type PackedSnapshot } from './run-snapshots'
import type Database from 'better-sqlite3'
import type { CompiledContext, Entity, UnavailableEntity, RequestSnapshot, RequestSource, RunOperation, RunSummary, RunPage, Session, SessionSummary } from '../contracts/chat'
import { normalizeSessionSettings, type SessionSettings } from '../contracts/configuration'
import type { SessionThinkingLevel } from '../contracts/model'
import type { ConfigFiles } from './config-files'

function decodeSettings(json: string): SessionSettings {
  const { thinkingLevel, ...settings } = JSON.parse(json) as SessionSettings & { thinkingLevel?: SessionThinkingLevel }
  if (thinkingLevel !== undefined) settings.thinkingLevels = { [settings.modelProfileId]: thinkingLevel, ...settings.thinkingLevels }
  return normalizeSessionSettings(settings)
}

interface SessionRow { scene_id: string; situation: string; members_json:string|null; id: string; entity_id: string; title: string; version: number; settings_json: string; context_json: string; messages_json: string }
function storedSessionSettings(session: Session): string {
  return JSON.stringify(session.scene ? { ...session.settings, speech: undefined } : session.settings)
}

function storedSessionContext(session: Session): string {
  const context = session.scene ? { entries: session.context.entries.filter(({ source }) => source.kind === 'message') } : session.context
  return JSON.stringify({ ...context, forkBaseMessageId: session.forkBaseMessageId, sceneSpeakerPinned: session.scene?.speakerPinned })
}

const summaryColumns = `(SELECT summary_json FROM processing_runs WHERE run_id=chat_runs.id) AS processingJson, speaker_id AS speakerId, id, session_id AS sessionId, status, trigger, result_json AS resultJson, retried_run_id AS retriedRunId,
  text, error, created_at AS createdAt, reply_id AS replyId, output_message_id AS outputMessageId, after_message_id AS afterMessageId`
const runSummaries = `SELECT ${summaryColumns} FROM chat_runs WHERE session_id = ?`
type SummaryRow = Omit<RunSummary, 'result'> & { resultJson: string; processingJson: string | null }
function decodeSummary({ resultJson, processingJson, ...row }: SummaryRow): RunSummary { return { ...row, result: JSON.parse(resultJson), ...(processingJson ? { processing: JSON.parse(processingJson) } : {}) } }

export const guideTable = `CREATE TABLE builtin_guide (
  slot INTEGER PRIMARY KEY CHECK(slot = 1), entity_id TEXT NOT NULL REFERENCES entity_refs(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL
);`

export class ChatStore {
  readonly initial: InitialSessionStore
  readonly scenes: SceneStore
  readonly library: EntityLibraryStore
  constructor(readonly db: Database.Database, readonly configs: ConfigFiles) {
    this.scenes = new SceneStore(db)
    this.initial = new InitialSessionStore(db)
    this.library = new EntityLibraryStore(db)
  }
  transaction<T>(action: () => T): T {
    const outer = !this.db.inTransaction
    if (outer) this.configs.flush()
    const result = this.db.transaction(action)()
    if (outer) this.configs.flush()
    return result
  }
  exclusiveTarget(ids: string[], sceneId: string) {
    const guide = this.guide()
    if (guide && ids.includes(guide.entityId)) return { issue: '内置向导必须保留单聊入口，不能转为场景专属实体。' }
    const groups = this.scenes.groups()
    const scene = groups.find(s => s.id === sceneId)
    if (!scene) return { issue: '目标场景不存在，请核对场景 ID。' }
    const conflicts = groups.filter(s => s.id !== sceneId && s.memberIds.some(id => ids.includes(id)))
    if (conflicts.length) return { issue: `请先从以下场景的默认名册中移除所选实体：${conflicts.map(s => `「${s.name || s.id}」`).join('、')}。已有会话不受影响。` }
    return { scene }
  }
  private entityIds() { return this.db.prepare('SELECT id FROM entity_refs ORDER BY pinned_at IS NULL, pinned_at DESC, rowid').all() as { id: string }[] }
  entities(): Entity[] { return this.entityIds().map(({ id }) => this.configs.entity(id)) }
  entityCatalog() {
    const entities: Entity[] = [], unavailableEntities: (UnavailableEntity & { index: number })[] = []
    for (const [index, { id }] of this.entityIds().entries()) {
      const item = this.configs.readEntity(id)
      if ('issue' in item) unavailableEntities.push({ ...item, index })
      else entities.push(item)
    }
    return { entities, unavailableEntities }
  }
  pinnedEntityIds(): string[] { return (this.db.prepare('SELECT id FROM entity_refs WHERE pinned_at IS NOT NULL ORDER BY pinned_at DESC, rowid').all() as { id: string }[]).map(({ id }) => id) }
  entity(id: string): Entity { return this.configs.entity(id) }
  historicalEntity(id: string): Entity | undefined {
    return this.db.prepare('SELECT 1 FROM entity_refs WHERE id=?').get(id) ? this.entity(id) : undefined
  }
  insertEntity(entity: Entity): void {
    this.transaction(() => { this.db.prepare('INSERT INTO entity_refs (id) VALUES (?)').run(entity.id); this.configs.saveEntity(entity) })
  }
  pinnedOwnerIds(): string[] {
    return this.db.prepare(`SELECT id FROM (
      SELECT id, pinned_at, rowid AS seq FROM entity_refs WHERE pinned_at IS NOT NULL
      UNION ALL SELECT id, pinned_at, rowid FROM scenes WHERE kind='group' AND pinned_at IS NOT NULL
    ) ORDER BY pinned_at DESC, seq`).pluck().all() as string[]
  }
  pinEntity(id: string, pinned: boolean) { this.pinOwner('entity', id, pinned) }
  pinOwner(kind: 'entity' | 'scene', id: string, pinned: boolean): void {
    this.transaction(() => {
      if (kind === 'entity') this.entity(id)
      else this.scenes.group(id)
      const table = kind === 'scene' ? 'scenes' : 'entity_refs'
      const row = this.db.prepare(`SELECT pinned_at FROM ${table} WHERE id = ?`).get(id) as { pinned_at: number | null } | undefined
      if (!row) throw new Error('置顶对象不存在')
      if (pinned === (row.pinned_at !== null)) return
      const { max } = this.db.prepare(`SELECT MAX(coalesce((SELECT MAX(pinned_at) FROM entity_refs), 0),
        coalesce((SELECT MAX(pinned_at) FROM scenes), 0)) AS max`).get() as { max: number }
      this.db.prepare(`UPDATE ${table} SET pinned_at = ? WHERE id = ?`).run(pinned ? Math.max(Date.now(), max + 1) : null, id)
    })
  }
  saveEntity(entity: Entity): void {
    if (this.entity(entity.id).revision !== entity.revision) throw new Error('实体已被修改，请重新加载后编辑')
    this.configs.saveEntity({ ...entity, revision: entity.revision + 1 })
  }
  deleteEntity(id: string): void { this.transaction(() => { this.db.prepare('DELETE FROM entity_refs WHERE id = ?').run(id); this.db.prepare("DELETE FROM scenes WHERE id=? AND kind='direct'").run(id); this.configs.deleteEntity(id) }) }
  recordVisit(sessionId: string): void {
    this.db.prepare(`INSERT INTO session_visits (session_id, opened_at)
      SELECT id, ? FROM sessions WHERE id = ?
      ON CONFLICT(session_id) DO UPDATE SET opened_at = excluded.opened_at`).run(Date.now(), sessionId)
  }
  sessions(): SessionSummary[] {
    const rows = this.db.prepare(`SELECT id, scene_id AS sceneId, entity_id AS entityId, members_json IS NULL AS direct, coalesce(members_json,json_array(entity_id)) AS members,
      CASE WHEN members_json IS NULL THEN json_array(entity_id) ELSE (SELECT json_group_array(c.entity_id) FROM member_contexts c WHERE c.session_id=sessions.id) END AS owners,
      title, version, json_extract(settings_json, '$.modelProfileId') AS modelProfileId, opened_at AS lastOpenedAt
      FROM sessions LEFT JOIN session_visits ON session_visits.session_id = sessions.id ORDER BY sessions.rowid`).all() as (Omit<SessionSummary, 'kind' | 'memberIds' | 'contextOwnerIds'> & { direct: number; members: string; owners: string })[]
    return rows.map(({ direct, members, owners, ...row }) => ({ ...row, kind: direct ? 'direct' : 'group', memberIds: JSON.parse(members), contextOwnerIds: JSON.parse(owners) }))
  }
  guide() {
    return this.db.prepare('SELECT entity_id AS entityId, session_id AS sessionId FROM builtin_guide WHERE slot=1').get() as { entityId: string; sessionId: string | null } | undefined
  }
  registerGuide(entityId: string) {
    this.db.prepare('INSERT INTO builtin_guide (slot,entity_id) VALUES (1,?)').run(entityId)
  }
  detachGuide(entityId: string) {
    // 只解除登记和置顶。即使旧向导的配置文件无法读取，也能重建向导入口。
    this.db.prepare('DELETE FROM builtin_guide WHERE entity_id=?').run(entityId)
    this.db.prepare('UPDATE entity_refs SET pinned_at=NULL WHERE id=?').run(entityId)
  }
  rememberGuideSession(entityId: string, sessionId: string) {
    this.db.prepare('UPDATE builtin_guide SET session_id=? WHERE entity_id=? AND session_id IS NOT ?').run(sessionId, entityId, sessionId)
  }
  resumeGuideSession(entityId: string, preferred: string | null, requested?: string) {
    const id = this.db.prepare(`SELECT id FROM sessions WHERE entity_id=? AND members_json IS NULL
      ORDER BY (id IS ?) DESC, rowid DESC LIMIT 1`).pluck().get(entityId, requested ?? preferred) as string | undefined
    if (requested && requested !== id) throw new Error('这段对话不再是内置向导的单聊')
    if (id && id !== preferred) this.rememberGuideSession(entityId, id)
    return id
  }
  findSessions(query: string) {
    return this.db.prepare('SELECT id, entity_id AS entityId, title, members_json IS NULL AS direct FROM sessions WHERE id=? OR title=? ORDER BY rowid').all(query, query) as { id: string; entityId: string; title: string; direct: number }[]
  }
  /** 配置工具只需会话标识与模块状态，查询不载入消息、指令正文或工作目录。 */
  configurationSummary(id: string) {
    const row = this.db.prepare(`SELECT entity_id AS entityId, title, version, members_json IS NULL AS direct,
      json_extract(context_json,'$.includedInstances') AS included, json_extract(context_json,'$.instanceStates') AS states
      FROM sessions WHERE id=?`).get(id) as { entityId: string; title: string; version: number; direct: number; included: string; states: string } | undefined
    if (!row?.direct) return null
    return { entityId: row.entityId, title: row.title, version: row.version, included: JSON.parse(row.included) as string[], states: JSON.parse(row.states) as Record<string, boolean> }
  }
  sessionVersion(id: string): number {
    const row = this.db.prepare('SELECT version FROM sessions WHERE id=?').get(id) as { version: number } | undefined
    if (!row) throw new Error('会话不存在')
    return row.version
  }
  session(id: string, speakerId?:string): Session {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined
    if (!row) throw new Error('会话不存在')
    const { forkBaseMessageId, sceneSpeakerPinned, ...context } = JSON.parse(row.context_json) as Session['context'] & Pick<Session, 'forkBaseMessageId'> & { sceneSpeakerPinned?: true }
    const session: Session = { id: row.id, entityId: row.entity_id, title: row.title, version: row.version,
      settings: decodeSettings(row.settings_json), context, messages: JSON.parse(row.messages_json), ...(forkBaseMessageId ? { forkBaseMessageId } : {}) }
    if (row.members_json) {
      const group = this.scenes.group(row.scene_id)
      const memberIds: string[] = JSON.parse(row.members_json)
      const names = Object.fromEntries(memberIds.map(id => [id,group.options?.members?.[id]?.name ?? this.configs.readEntity(id).name]))
      const pinned = session.settings.sceneSpeakerMode === 'model' && sceneSpeakerPinned
      session.scene = {options:group.options,id:group.id,name:group.name,background:group.background,situation:row.situation,memberIds,nextSpeakerId:row.entity_id,names, ...(pinned ? { speakerPinned: true as const } : {})}
      session.entityId = speakerId ?? row.entity_id
      const context = this.scenes.context(id,session.entityId)
      if (!context) throw new Error('此成员没有参与过本场会话')
      const { systemOrder, speech, ...member } = context
      const entries = [...member.entries, ...session.context.entries]
      if (systemOrder) {
        const rank = new Map(systemOrder.map((entryId, index) => [entryId, index]))
        entries.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
      }
      session.context = { ...member, entries }
      if (speech) session.settings.speech = speech
    } else if (speakerId && speakerId !== row.entity_id) throw new Error('发言者不属于本场会话')
    return session
  }
  forMessage(session: Session, messageId: string): Session {
    const authorId = session.messages.find(message => message.id === messageId)?.speaker?.id
    return session.scene && authorId && authorId !== session.entityId ? this.session(session.id, authorId) : session
  }
  nextSessionTitle(sceneId: string): string {
    const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE scene_id = ?').get(sceneId) as { count: number }
    return `对话 ${count + 1}`
  }
  insertSession(session: Session, needsTitle: boolean): void {
    const { scene } = session
    if (!scene) this.scenes.direct(session.entityId)
    this.db.prepare('INSERT INTO sessions (id, entity_id, title, version, settings_json, context_json, messages_json, needs_title, scene_id, members_json, situation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(session.id, scene?.nextSpeakerId ?? session.entityId, session.title, session.version, storedSessionSettings(session), storedSessionContext(session),
        JSON.stringify(session.messages), Number(needsTitle), scene?.id ?? session.entityId, scene ? JSON.stringify(scene.memberIds) : null, scene?.situation ?? '')
  }
  claimAutomaticTitle(id: string): boolean {
    return this.db.prepare('UPDATE sessions SET needs_title = 0 WHERE id = ? AND needs_title = 1').run(id).changes === 1
  }
  renameSession(id: string, title: string): void {
    const result = this.db.prepare('UPDATE sessions SET title = ?, needs_title = 0 WHERE id = ?').run(title, id)
    if (result.changes !== 1) throw new Error('会话不存在')
  }
  saveSession(session: Session): void {
    this.db.transaction(() => {
      if (session.scene) this.scenes.saveContext(session.id, session.entityId, session.context, session.settings.speech)
      const result = this.db.prepare('UPDATE sessions SET version = version + 1, settings_json = ?, context_json = ?, messages_json = ? WHERE id = ? AND version = ?')
        .run(storedSessionSettings(session), storedSessionContext(session), JSON.stringify(session.messages), session.id, session.version)
      if (result.changes !== 1) throw new Error('会话已被修改，请重新加载后编辑')
    })()
  }
  deleteSession(id: string): void { this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id) }
  beginRun(id: string, sessionId: string, operation: RunOperation, input: unknown, replyId: string, afterMessageId: string | null, speakerId:string): void {
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO chat_runs (id, session_id, status, trigger, result_json, retried_run_id, created_at, reply_id, after_message_id, speaker_id) VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?, ?)")
        .run(id, sessionId, operation.trigger, JSON.stringify(operation.result), operation.retriedRunId, new Date().toISOString(), replyId, afterMessageId, speakerId)
      this.db.prepare('INSERT INTO run_inputs (run_id, input_json) VALUES (?, ?)').run(id, packInput(JSON.stringify(input, null, 2)))
    })()
  }
  freezeProcessedContext(runId: string, context: CompiledContext): void {
    const row = this.db.prepare("SELECT input_json FROM run_inputs JOIN chat_runs ON id=run_id WHERE run_id=? AND status='running'").get(runId) as { input_json: string | Uint8Array } | undefined
    if (!row) return
    const input = JSON.parse(unpackJson(row.input_json))
    input.compiled = context
    this.db.prepare("UPDATE run_inputs SET input_json=? WHERE run_id=? AND EXISTS (SELECT 1 FROM chat_runs WHERE id=run_id AND status='running')")
      .run(packInput(JSON.stringify(input, null, 2)), runId)
  }
  snapshot(runId: string, sequence: number, snapshot: string | PackedSnapshot, sources: RequestSource[]): void {
    saveSnapshot(this.db, runId, sequence, snapshot, sources)
  }
  finishRun(id: string, status: 'succeeded' | 'failed' | 'cancelled', text: string, error: string | null, outputMessageId: string | null): void {
    const result = this.db.prepare("UPDATE chat_runs SET status = ?, text = ?, error = ?, output_message_id = ? WHERE id = ? AND status = 'running'").run(status, text, error, outputMessageId, id)
    if (result.changes !== 1) throw new Error('运行终态重复提交或运行不存在')
  }
  /** 采用保留的应答不是重新完成一次活动运行。仅允许恢复尚未发布正文的终态。 */
  adoptProcessedReply(sessionId: string, runId: string, text: string, messageId: string): void {
    const result = this.db.prepare(`UPDATE chat_runs SET status='succeeded', text=?, error=NULL, output_message_id=?
      WHERE session_id=? AND id=? AND status IN ('failed','cancelled','interrupted') AND output_message_id IS NULL`)
      .run(text, messageId, sessionId, runId)
    if (result.changes !== 1) throw new Error('运行状态已变化，不能采用保留的应答')
  }
  executions(sessionId: string): RunSummary[] {
    const rows = this.db.prepare(`${runSummaries} ORDER BY rowid`)
      .all(sessionId) as SummaryRow[]
    return rows.map(decodeSummary)
  }
  replyCalledTool(session: Session, runId: string, name: string): boolean {
    const tools = new ToolStore(this.db)
    const called = (id: string) => tools.callIndex(session.id, id).some(call => call.name === name)
    if (called(runId)) return true
    if (!this.db.prepare("SELECT 1 FROM chat_runs WHERE id=? AND session_id=? AND trigger='resume'").get(runId, session.id)) return false
    const chain = new ReplyRelations(session, this.executions(session.id)).resumedRunIds(runId)
    return [...chain].some(id => id !== runId && called(id))
  }
  dismissedRunIds(sessionId: string): string[] {
    const rows = this.db.prepare('SELECT r.id FROM chat_runs r JOIN dismissed_execution_cards d ON d.run_id = r.id WHERE r.session_id = ?').all(sessionId) as { id: string }[]
    return rows.map(({ id }) => id)
  }
  dismissRuns(runIds: string[]): void {
    this.db.prepare('INSERT INTO dismissed_execution_cards (run_id) SELECT value FROM json_each(?)').run(JSON.stringify(runIds))
  }
  latestRun(sessionId: string): RunSummary | undefined {
    const row = this.db.prepare(`${runSummaries} ORDER BY rowid DESC LIMIT 1`).get(sessionId) as SummaryRow | undefined
    return row && decodeSummary(row)
  }
  inputJson(sessionId: string, runId: string): string {
    const row = this.db.prepare('SELECT input_json AS json FROM run_inputs JOIN chat_runs ON id=run_id WHERE session_id=? AND id=?').get(sessionId, runId) as { json: string | Uint8Array } | undefined
    if (!row) throw new Error('找不到本会话的运行输入')
    return unpackJson(row.json)
  }
  runInput(sessionId: string, runId: string): unknown {
    const json = this.inputJson(sessionId, runId)
    try { return JSON.parse(json) }
    catch { throw new Error('历史运行的输入快照损坏，无法分叉') }
  }
  requests(runId: string): RequestSnapshot[] {
    return readSnapshots(this.db, runId)
  }
  hasRun(sessionId: string, runId: string, speakerId?: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM chat_runs WHERE session_id=? AND id=? AND (? IS NULL OR speaker_id=?)')
      .get(sessionId, runId, speakerId ?? null, speakerId ?? null)
  }
  request(sessionId: string, runId: string, sequence: number, speakerId?: string): RequestSnapshot {
    if (!this.hasRun(sessionId, runId, speakerId)) throw new Error('运行不属于此会话')
    const [request] = readSnapshots(this.db, runId, sequence)
    if (!request) throw new Error('找不到本次请求')
    return request
  }
  private historyPage(sessionId: string, before: string | null, speakerId?: string) {
    const speaker = speakerId ?? null
    const cursor = before === null ? null : this.db.prepare('SELECT rowid AS position FROM chat_runs WHERE id = ? AND session_id = ? AND (? IS NULL OR speaker_id=?)').get(before, sessionId, speaker, speaker) as { position: number } | undefined
    if (before !== null && !cursor) throw new Error('历史游标不属于此会话或对应运行已删除')
    const position = cursor?.position ?? null
    const rows = this.db.prepare(`${runSummaries} AND (? IS NULL OR speaker_id=?) AND (? IS NULL OR rowid < ?) ORDER BY rowid DESC LIMIT 21`)
      .all(sessionId, speaker, speaker, position, position) as SummaryRow[]
    const page = rows.slice(0, 20)
    return { runs: page.map(decodeSummary), next: rows.length > page.length ? page.at(-1)!.id : null }
  }
  historyIndex(sessionId: string, before: string | null, speakerId?: string) {
    const { runs, next } = this.historyPage(sessionId, before, speakerId)
    const sequences = this.db.prepare('SELECT sequence FROM request_snapshots WHERE run_id=? ORDER BY sequence')
    return { next, runs: runs.map(run => ({ ...run, sequences: (sequences.all(run.id) as { sequence: number }[]).map(r => r.sequence) })) }
  }
  history(sessionId: string, before: string | null): RunPage {
    const { runs, next } = this.historyPage(sessionId, before)
    return { next, runs: runs.map(run => ({ ...run, inputJson: this.inputJson(sessionId, run.id), requests: this.requests(run.id) })) }
  }
}
