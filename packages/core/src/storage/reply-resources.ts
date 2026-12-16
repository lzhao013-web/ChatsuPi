import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { contentValueSchema, resourceVersion, type ReplyResource, type ResourcePlacement } from '../contracts/entity-content'
import type { Illustration } from '../contracts/illustration'

export const replyResourceTable = `CREATE TABLE reply_resources (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, id TEXT NOT NULL,
  resource_json TEXT NOT NULL, detail_kind TEXT, detail_json TEXT, PRIMARY KEY(session_id,id));`

export const replyAudioTable = `CREATE TABLE reply_resource_audio(id TEXT PRIMARY KEY, wav BLOB NOT NULL);
CREATE INDEX reply_audio_refs ON reply_resources(json_extract(resource_json, '$.content.value'))
  WHERE json_extract(resource_json, '$.content.kind') = 'audio';
CREATE TRIGGER reply_audio_release AFTER DELETE ON reply_resources
WHEN json_extract(OLD.resource_json, '$.content.kind') = 'audio'
BEGIN
  DELETE FROM reply_resource_audio WHERE id = json_extract(OLD.resource_json, '$.content.value') AND NOT EXISTS (
    SELECT 1 FROM reply_resources WHERE json_extract(resource_json, '$.content.kind') = 'audio'
      AND json_extract(resource_json, '$.content.value') = reply_resource_audio.id
  );
END;`

/** 资源值是展示契约。提供者可另存生成详情，宿主不解释详情。 */
export class ReplyResourceStore {
  constructor(private readonly db: Database.Database) {}
  publish(sessionId: string, resource: ReplyResource, detail?: { kind: string; data: unknown }, audioWav?: Uint8Array) {
    contentValueSchema.parse(resource.content)
    if (audioWav) {
      if (resource.content.kind !== 'audio') throw new Error('只有音频资源可以保存 WAV。')
      this.db.prepare('INSERT INTO reply_resource_audio VALUES(?,?)').run(resource.content.value, audioWav)
    }
    this.db.prepare('INSERT INTO reply_resources VALUES(?,?,?,?,?)').run(sessionId, resource.id, JSON.stringify(resource), detail?.kind ?? null, detail ? JSON.stringify(detail.data) : null)
  }
  place(sessionId: string, id: string, placement: ResourcePlacement): void {
    this.db.prepare(`UPDATE reply_resources SET resource_json=json_set(resource_json, '$.placement', json(?)) WHERE session_id=? AND id=?`)
      .run(JSON.stringify(placement), sessionId, id)
  }
  list(sessionId: string): ReplyResource[] {
    const rows = this.db.prepare('SELECT resource_json AS json FROM reply_resources WHERE session_id=? ORDER BY rowid').all(sessionId) as { json: string }[]
    return rows.map(({ json }) => JSON.parse(json) as ReplyResource)
  }
  inherit(sessionId: string, sources: ReadonlySet<string>, replyId: string, runId: string) {
    const inherited = new Map<string, string>()
    const insert = this.db.prepare('INSERT INTO reply_resources VALUES(?,?,?,?,?)')
    const rows = this.db.prepare('SELECT resource_json,detail_kind,detail_json FROM reply_resources WHERE session_id=? ORDER BY rowid').all(sessionId) as { resource_json: string; detail_kind: string | null; detail_json: string | null }[]
    for (const row of rows) {
      const resource = JSON.parse(row.resource_json) as ReplyResource
      if (!sources.has(resource.versionKey)) continue
      const adopted = { ...resource, id: randomUUID(), messageId: replyId, versionKey: runId }
      insert.run(sessionId, adopted.id, JSON.stringify(adopted), row.detail_kind, row.detail_json)
      inherited.set(resource.id, adopted.id)
    }
    return inherited
  }
  fork(source: string, destination: string, kept: ReadonlyMap<string, Parameters<typeof resourceVersion>[0]>) {
    const insert = this.db.prepare('INSERT INTO reply_resources VALUES(?,?,?,?,?)')
    for (const row of this.db.prepare('SELECT * FROM reply_resources WHERE session_id=? ORDER BY rowid').all(source) as { id: string; resource_json: string; detail_kind: string | null; detail_json: string | null }[]) {
      const resource = JSON.parse(row.resource_json) as ReplyResource, message = kept.get(resource.messageId)
      if (!message || resourceVersion(message) !== resource.versionKey) continue
      resource.versionKey = resourceVersion({ ...message, runId: null })
      insert.run(destination, row.id, JSON.stringify(resource), row.detail_kind, row.detail_json)
    }
  }
}

export function migrateReplyResources(db: Database.Database) {
  db.exec(replyResourceTable)
  const store = new ReplyResourceStore(db)
  const old = db.prepare(`SELECT i.session_id AS sessionId,i.json,
    (SELECT json_extract(value,'$.author') FROM json_each(s.messages_json) WHERE json_extract(value,'$.id')=json_extract(i.json,'$.messageId')) AS author
    FROM illustrations i JOIN sessions s ON s.id=i.session_id ORDER BY i.rowid`).all() as { sessionId: string; json: string; author: string | null }[]
  for (const row of old) {
    const { messageId, runId, greetingIndex, id, ...detail } = JSON.parse(row.json) as Illustration
    store.publish(row.sessionId, { id, messageId, versionKey: resourceVersion({ author: row.author ?? '', runId, greetingIndex }), owner: null,
      label: '本次对话生成的插画', content: { kind: 'image', value: id } }, { kind: 'illustration', data: detail })
  }
  db.exec('DROP TABLE illustrations; ALTER TABLE speech_clips ADD COLUMN owner_json TEXT;')
}
