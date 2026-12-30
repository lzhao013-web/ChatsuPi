import type Database from 'better-sqlite3'
import type { Scene, SceneOptions, SessionContext } from '../contracts/chat'
import { statusPanelModuleId } from '../contracts/status-panel'
import type { SessionSettings } from '../contracts/configuration'
import type { RuntimeRegexRule } from '../contracts/regex'

export function migrateSceneOptions(db: Database.Database) {
  const parent = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='entities'").get() ? 'entities' : 'entity_refs'
  db.exec(`ALTER TABLE scenes ADD COLUMN options_json TEXT;
   CREATE TABLE scene_status (
     scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
     binding TEXT NOT NULL, owner TEXT NOT NULL, values_json TEXT NOT NULL,
     PRIMARY KEY(scene_id, binding, owner)
   );
   ALTER TABLE memory_entries RENAME TO old_memory_entries;
   ALTER TABLE memory_books RENAME TO old_memory_books;
   CREATE TABLE memory_books (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL,
     entity_id TEXT REFERENCES ${parent}(id) ON DELETE CASCADE,
     session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE, revision INTEGER NOT NULL DEFAULT 1,
     scene_id TEXT REFERENCES scenes(id) ON DELETE CASCADE, CHECK ((entity_id IS NULL) != (scene_id IS NULL)));
   INSERT INTO memory_books SELECT *, NULL FROM old_memory_books;
   CREATE TABLE memory_entries (book_id TEXT NOT NULL REFERENCES memory_books(id) ON DELETE CASCADE,
     key TEXT NOT NULL, entry_json TEXT NOT NULL, PRIMARY KEY(book_id,key));
   INSERT INTO memory_entries SELECT * FROM old_memory_entries;
   DROP TABLE old_memory_entries;
   DROP TABLE old_memory_books;
   CREATE INDEX memory_instances ON memory_books(instance_id);`)
}

export const sceneTables = `
  CREATE TABLE scenes (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('direct','group')), name TEXT NOT NULL, background TEXT NOT NULL, members_json TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
  INSERT INTO scenes (id, kind, name, background, members_json) SELECT DISTINCT entity_id, 'direct', '', '', json_array(entity_id) FROM sessions;
  ALTER TABLE sessions ADD COLUMN scene_id TEXT REFERENCES scenes(id);
  ALTER TABLE sessions ADD COLUMN members_json TEXT;
  UPDATE sessions SET scene_id = entity_id;
  CREATE INDEX sessions_scene ON sessions(scene_id);
  CREATE TABLE member_contexts (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, entity_id TEXT NOT NULL, context_json TEXT NOT NULL, retired_rules TEXT, PRIMARY KEY(session_id, entity_id));
  ALTER TABLE chat_runs ADD COLUMN speaker_id TEXT;
  UPDATE chat_runs SET speaker_id = (SELECT entity_id FROM sessions WHERE sessions.id = chat_runs.session_id);
`

export const sessionSituationColumn = "ALTER TABLE sessions ADD COLUMN situation TEXT NOT NULL DEFAULT ''"

type SceneRow = Omit<Scene, 'memberIds'> & { members_json: string; options_json: string | null }
function decode({ members_json, options_json, ...row }: SceneRow): Scene {
  const options: SceneOptions | undefined = options_json ? JSON.parse(options_json) : undefined
  // 旧场景只有一块面板。在交给编辑器和向导前绑定到实例，避免新增或调序时套用到其他面板。
  if (options?.memberFields) {
    const panel = options.instances?.find(i => i.moduleId === statusPanelModuleId)
    if (panel) panel.config.memberFields ??= options.memberFields
    delete options.memberFields
  }
  return { ...row, memberIds: JSON.parse(members_json), ...(options && { options }) }
}
const groupRows = "SELECT id, name, background, members_json, options_json, revision FROM scenes WHERE kind='group'"
type MemberContext = SessionContext & { systemOrder?: string[]; speech?: SessionSettings['speech'] }

export class SceneStore {
  constructor(private readonly db: Database.Database) {}
  groups(): Scene[] { return (this.db.prepare(`${groupRows} ORDER BY rowid`).all() as SceneRow[]).map(decode) }
  group(id: string): Scene {
    const row = this.db.prepare(`${groupRows} AND id=?`).get(id) as SceneRow | undefined
    if (!row) throw new Error('场景不存在')
    return decode(row)
  }
  direct(id: string) {
    this.db.prepare("INSERT OR IGNORE INTO scenes(id,kind,name,background,members_json) VALUES (?, 'direct','','',json_array(?))").run(id, id)
  }
  create(scene: Scene) {
    this.db.prepare("INSERT INTO scenes(id,kind,name,background,members_json,options_json) VALUES (?, 'group',?,?,?,?)")
      .run(scene.id, scene.name, scene.background, JSON.stringify(scene.memberIds), JSON.stringify(scene.options) ?? null)
  }
  update(scene: Scene) {
    const result = this.db.prepare("UPDATE scenes SET name=?, background=?, members_json=?, options_json=?, revision=revision+1 WHERE id=? AND kind='group' AND revision=?")
      .run(scene.name, scene.background, JSON.stringify(scene.memberIds), JSON.stringify(scene.options) ?? null, scene.id, scene.revision)
    if (!result.changes) throw new Error('场景已变化，请重新打开设置')
    this.db.prepare('UPDATE sessions SET version=version+1 WHERE scene_id=?').run(scene.id)
  }
  sessionSummaries(sceneId: string) {
    const rows = this.db.prepare(`SELECT id, title, members_json AS members, situation FROM sessions
      WHERE scene_id=? AND members_json IS NOT NULL ORDER BY rowid`).all(sceneId) as { id: string; title: string; members: string; situation: string }[]
    return rows.map(({ members, ...row }) => ({ ...row, memberIds: JSON.parse(members) as string[] }))
  }
  sessionIds(id: string): string[] {
    return this.db.prepare('SELECT id FROM sessions WHERE scene_id=?').pluck().all(id) as string[]
  }
  deleteGroup(id: string) {
    this.db.prepare("DELETE FROM scenes WHERE id=? AND kind='group'").run(id)
  }
  contextOwners(sessionId: string): string[] {
    return this.db.prepare('SELECT entity_id FROM member_contexts WHERE session_id=?').pluck().all(sessionId) as string[]
  }
  context(sessionId: string, entityId: string): MemberContext | undefined {
    const row = this.db.prepare('SELECT context_json FROM member_contexts WHERE session_id=? AND entity_id=?').get(sessionId, entityId) as { context_json: string } | undefined
    return row && JSON.parse(row.context_json)
  }
  saveContext(sessionId: string, entityId: string, context: SessionContext, speech?: SessionSettings['speech']) {
    // 公共消息只有一份。移入系统区的公共消息可以和私人贡献交错，只记位置而不复制正文。
    const systemOrder = 'systemOrder' in context ? (context as MemberContext).systemOrder
      : context.entries.some(e => e.source.kind === 'message' && e.mode.kind === 'system')
        ? context.entries.filter(e => e.mode.kind === 'system').map(e => e.id) : undefined
    const privateContext: MemberContext = { ...context, entries: context.entries.filter(e => e.source.kind !== 'message'), speech, systemOrder }
    this.db.prepare(`INSERT INTO member_contexts(session_id,entity_id,context_json) VALUES (?,?,?)
      ON CONFLICT(session_id,entity_id) DO UPDATE SET context_json=excluded.context_json`).run(sessionId, entityId, JSON.stringify(privateContext))
  }
  retire(sessionId: string, entityId: string, rules: RuntimeRegexRule[]) {
    this.db.prepare('UPDATE member_contexts SET retired_rules=? WHERE session_id=? AND entity_id=?').run(JSON.stringify(rules), sessionId, entityId)
  }
  retiredRules(sessionId: string, entityId: string): RuntimeRegexRule[] | undefined {
    const value = this.db.prepare('SELECT retired_rules FROM member_contexts WHERE session_id=? AND entity_id=?').pluck().get(sessionId, entityId) as string | null | undefined
    return value ? JSON.parse(value) : undefined
  }
  roster(sessionId: string, sceneId: string, members: string[], next: string, situation: string) {
    this.db.prepare('UPDATE sessions SET scene_id=?, members_json=?, entity_id=?, situation=?, version=version+1 WHERE id=?')
      .run(sceneId, JSON.stringify(members), next, situation, sessionId)
  }
  chooseSpeaker(sessionId: string, speakerId: string) {
    this.db.prepare('UPDATE sessions SET entity_id=?, version=version+1 WHERE id=?').run(speakerId, sessionId)
  }
  advance(sessionId: string, next: string) { this.db.prepare('UPDATE sessions SET entity_id=? WHERE id=?').run(next, sessionId) }
}
