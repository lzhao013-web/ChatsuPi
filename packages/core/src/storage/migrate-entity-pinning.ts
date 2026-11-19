import type Database from 'better-sqlite3'

/** 为实体引用表补充置顶顺序字段，兼容新库初始化与已迁移的旧库。 */
export function migrateEntityPinning(db: Database.Database): void {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('entity_refs', 'entities')").all() as { name: 'entity_refs' | 'entities' }[]
  for (const { name } of tables) {
    const columns = db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]
    if (!columns.some((column) => column.name === 'pinned_at')) {
      db.exec(`ALTER TABLE ${name} ADD COLUMN pinned_at INTEGER`)
    }
  }
}
