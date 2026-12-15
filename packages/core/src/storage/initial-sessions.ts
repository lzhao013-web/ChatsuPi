import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { InitialSession, InitialSummary } from '../contracts/initial-sessions'

export const initialSessionTable = `
  CREATE TABLE initial_sessions (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
    source_id TEXT UNIQUE REFERENCES sessions(id) ON DELETE SET NULL,
    position INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
    content TEXT NOT NULL, title TEXT GENERATED ALWAYS AS (json_extract(content, '$.title')) STORED,
    message_count INTEGER GENERATED ALWAYS AS (json_array_length(content, '$.messages')) STORED
  );
  CREATE INDEX initial_owner ON initial_sessions(owner_id, position);
  CREATE TRIGGER remove_initial_source BEFORE DELETE ON sessions BEGIN
    UPDATE initial_sessions SET source_id=NULL, revision=revision+1 WHERE source_id=OLD.id;
  END;
  CREATE TRIGGER detach_initial AFTER UPDATE OF scene_id ON sessions WHEN NEW.scene_id != OLD.scene_id BEGIN
    UPDATE initial_sessions SET source_id=NULL, revision=revision+1 WHERE source_id=NEW.id;
  END;`

export class InitialSessionStore {
  constructor(private readonly db: Database.Database) {}
  summaries(ownerId?: string): InitialSummary[] {
    return this.db.prepare(`SELECT id, owner_id AS ownerId, revision, title, source_id AS sourceId, message_count AS messageCount
      FROM initial_sessions ${ownerId ? 'WHERE owner_id=?' : ''} ORDER BY owner_id, position`).all(...ownerId ? [ownerId] : []) as InitialSummary[]
  }
  contents(ownerId?: string): InitialSession[] {
    const rows = this.db.prepare(`SELECT content FROM initial_sessions ${ownerId ? 'WHERE owner_id=?' : ''} ORDER BY position`).all(...ownerId ? [ownerId] : []) as { content: string }[]
    return rows.map(row => JSON.parse(row.content))
  }
  get(ownerId: string, ref: { id: string; revision: number }) {
    const row = this.db.prepare('SELECT source_id AS sourceId, content FROM initial_sessions WHERE owner_id=? AND id=? AND revision=?')
      .get(ownerId, ref.id, ref.revision) as { sourceId: string | null; content: string } | undefined
    if (!row) throw new Error('初始会话已变化，请刷新后重试。')
    return { sourceId: row.sourceId, item: JSON.parse(row.content) as InitialSession }
  }
  add(ownerId: string, item: InitialSession, sourceId: string | null) {
    const id = randomUUID()
    this.db.prepare(`INSERT INTO initial_sessions(id,owner_id,source_id,position,content)
      SELECT ?, ?, ?, coalesce(max(position),0)+1, ? FROM initial_sessions WHERE owner_id=?`)
      .run(id, ownerId, sourceId, JSON.stringify(item), ownerId)
    return id
  }
  update(id: string, item: InitialSession, sourceId: string | null) {
    this.db.prepare('UPDATE initial_sessions SET content=?, source_id=?, revision=revision+1 WHERE id=?').run(JSON.stringify(item), sourceId, id)
  }
  move(ownerId: string, id: string, direction: 'up' | 'down') {
    const rows = this.db.prepare('SELECT id, position FROM initial_sessions WHERE owner_id=? ORDER BY position').all(ownerId) as { id: string; position: number }[]
    const index = rows.findIndex(r => r.id === id), other = rows[index + (direction === 'up' ? -1 : 1)]
    if (!other) throw new Error('初始会话已在列表边界。')
    const move = this.db.prepare('UPDATE initial_sessions SET position=?, revision=revision+1 WHERE id=?')
    move.run(other.position, id)
    move.run(rows[index].position, other.id)
  }
  remove(id: string) { this.db.prepare('DELETE FROM initial_sessions WHERE id=?').run(id) }
}
