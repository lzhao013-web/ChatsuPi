import type Database from 'better-sqlite3'
import type { EntityPlacement, LibraryAction } from '../contracts/chat'

export const entityLibraryTable = `CREATE TABLE entity_library (
  entity_id TEXT PRIMARY KEY REFERENCES entity_refs(id) ON DELETE CASCADE,
  scene_id TEXT REFERENCES scenes(id) ON DELETE SET NULL,
  folder TEXT NOT NULL DEFAULT '', tags_json TEXT NOT NULL DEFAULT '[]',
  sidebar TEXT NOT NULL DEFAULT 'auto' CHECK(sidebar IN ('auto','show','hide'))
);`

export class EntityLibraryStore {
  constructor(private readonly db: Database.Database) {}

  entries(): Record<string, EntityPlacement> {
    const rows = this.db.prepare('SELECT entity_id AS id, scene_id AS sceneId, folder, tags_json, sidebar FROM entity_library').all() as
      (Omit<EntityPlacement, 'tags'> & { id: string; tags_json: string })[]
    return Object.fromEntries(rows.map(({ id, tags_json, ...item }) => [id, { ...item, tags: JSON.parse(tags_json) }]))
  }

  addExclusive(id: string, sceneId: string) {
    this.db.prepare('INSERT INTO entity_library(entity_id, scene_id) VALUES (?, ?)').run(id, sceneId)
  }

  assertScope(ids: string[], sceneId?: string) {
    const outside = this.db.prepare(`SELECT 1 FROM entity_library WHERE scene_id IS NOT NULL AND scene_id IS NOT ?
      AND entity_id IN (SELECT value FROM json_each(?)) LIMIT 1`).get(sceneId ?? null, JSON.stringify(ids))
    if (outside) throw new Error('场景专属实体只能在所属场景使用。请先在实体库转为通用实体。')
  }

  organize(ids: string[], action: LibraryAction) {
    const entries = this.entries()
    const put = this.db.prepare(`INSERT INTO entity_library(entity_id, scene_id, folder, tags_json, sidebar) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(entity_id) DO UPDATE SET scene_id=excluded.scene_id, folder=excluded.folder, tags_json=excluded.tags_json, sidebar=excluded.sidebar`)
    for (const id of ids) {
      const item = entries[id] ?? { sceneId: null, folder: '', tags: [], sidebar: 'auto' }
      switch (action.kind) {
        case 'folder': item.folder = action.name; break
        case 'addTags': item.tags = [...new Set([...item.tags, ...action.tags])]; break
        case 'removeTags': item.tags = item.tags.filter(tag => !action.tags.includes(tag)); break
        case 'makeExclusive':
          if (item.sceneId !== action.previousSceneId) throw new Error('实体归属已变化，请重新选择。')
          item.sceneId = action.sceneId
          this.db.prepare('UPDATE entity_refs SET pinned_at=NULL WHERE id=?').run(id)
          break
        case 'makeGeneral':
          if (item.sceneId !== action.sceneId) throw new Error('实体归属已变化，请重新选择。')
          item.sceneId = null
          break
        case 'sidebar':
          if (item.sceneId) throw new Error('场景专属实体不单独显示在侧栏。')
          item.sidebar = action.value
          if (item.sidebar === 'hide') this.db.prepare('UPDATE entity_refs SET pinned_at=NULL WHERE id=?').run(id)
          break
      }
      put.run(id, item.sceneId, item.folder, JSON.stringify(item.tags), item.sidebar)
    }
  }
}
