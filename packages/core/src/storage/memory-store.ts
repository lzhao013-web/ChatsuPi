import type Database from 'better-sqlite3'
import type { MemoryConfig, MemoryEntry } from '../contracts/memory'

export function migrateMemory(db: Database.Database): void {
  // 新库尚未发布分层配置，实体表将在迁移时连同外键引用一起改名。
  const parent = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='entities'").get() ? 'entities' : 'entity_refs'
  db.exec(`CREATE TABLE memory_books (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, entity_id TEXT NOT NULL REFERENCES ${parent}(id) ON DELETE CASCADE, session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE, revision INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX memory_instances ON memory_books(instance_id);
    CREATE TABLE memory_entries (book_id TEXT NOT NULL REFERENCES memory_books(id) ON DELETE CASCADE, key TEXT NOT NULL, entry_json TEXT NOT NULL, PRIMARY KEY(book_id,key));`)
}
export const memoryBookId = (instanceId: string, ownerId: string) => `${instanceId}:${ownerId}`
export class MemoryStore {
  constructor(private readonly db: Database.Database) {}
  sessionBooks(sessionId: string): { id: string; instanceId: string; entityId: string }[] {
    return this.db.prepare('SELECT id, instance_id AS instanceId, entity_id AS entityId FROM memory_books WHERE session_id=?').all(sessionId) as { id: string; instanceId: string; entityId: string }[]
  }
  create(instanceId: string, entityId: string, sessionId: string | null, initial: MemoryConfig['initial']): void {
    const id = memoryBookId(instanceId, sessionId ?? entityId)
    this.db.prepare('INSERT INTO memory_books(id,instance_id,entity_id,session_id) VALUES(?,?,?,?)').run(id, instanceId, entityId, sessionId)
    for (const entry of initial) this.put(id, entry)
  }
  createScene(instanceId: string, sceneId: string, initial: MemoryEntry[]) {
    const id = memoryBookId(instanceId, sceneId)
    this.db.prepare('INSERT INTO memory_books(id,instance_id,scene_id) VALUES(?,?,?)').run(id, instanceId, sceneId)
    for (const entry of initial) this.put(id, entry)
  }
  removeInstance(instanceId: string): void { this.db.prepare('DELETE FROM memory_books WHERE instance_id=?').run(instanceId) }
  has(id: string): boolean { return !!this.db.prepare('SELECT 1 FROM memory_books WHERE id=?').get(id) }
  load(id: string): { revision: number; entries: MemoryEntry[] } {
    const book = this.db.prepare('SELECT revision FROM memory_books WHERE id=?').get(id) as { revision: number } | undefined
    if (!book) throw new Error('记忆本不存在')
    const rows = this.db.prepare('SELECT entry_json FROM memory_entries WHERE book_id=? ORDER BY rowid').all(id) as { entry_json: string }[]
    return { revision: book.revision, entries: rows.map((row) => JSON.parse(row.entry_json) as MemoryEntry) }
  }
  entry(id: string, key: string): MemoryEntry | undefined {
    const row = this.db.prepare('SELECT entry_json FROM memory_entries WHERE book_id=? AND key=?').get(id, key) as { entry_json: string } | undefined
    return row && JSON.parse(row.entry_json) as MemoryEntry
  }
  private put(id: string, entry: MemoryEntry): void {
    this.db.prepare('INSERT INTO memory_entries VALUES(?,?,?) ON CONFLICT(book_id,key) DO UPDATE SET entry_json=excluded.entry_json').run(id, entry.key, JSON.stringify(entry))
  }
  change(id: string, value: MemoryEntry | string, revision?: number): void {
    this.db.transaction(() => {
      const changed = this.db.prepare('UPDATE memory_books SET revision=revision+1 WHERE id=? AND (? IS NULL OR revision=?)').run(id, revision ?? null, revision ?? null)
      if (!changed.changes) throw new Error('记忆本已更新，请查看最新条目后编辑')
      if (typeof value !== 'string') this.put(id, value)
      else if (!this.db.prepare('DELETE FROM memory_entries WHERE book_id=? AND key=?').run(id, value).changes) throw new Error('记忆条目不存在')
    })()
  }
  restore(id: string, entries: MemoryEntry[]): void {
    this.db.transaction(() => {
      if (!this.db.prepare('UPDATE memory_books SET revision=revision+1 WHERE id=?').run(id).changes) return
      this.db.prepare('DELETE FROM memory_entries WHERE book_id=?').run(id)
      for (const entry of entries) this.put(id, entry)
    })()
  }
}
