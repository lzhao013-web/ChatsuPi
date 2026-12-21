import { DatabaseSync } from 'node:sqlite'
import type Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import type { Entity } from '../contracts/chat'
import { chatCommandSchema } from '../contracts/chat'
import { ChatStore } from './chat-store'
import type { ConfigFiles } from './config-files'
import { migrateEntityPinning } from './migrate-entity-pinning'

function createAdapter(db: DatabaseSync): Database.Database {
  let depth = 0
  return Object.assign(db, {
    get inTransaction() { return depth > 0 },
    transaction<T>(action: () => T) {
      return () => {
        const outer = depth === 0
        if (outer) db.exec('BEGIN')
        depth++
        try {
          const result = action()
          depth--
          if (outer) db.exec('COMMIT')
          return result
        } catch (error) {
          depth--
          if (outer) db.exec('ROLLBACK')
          throw error
        }
      }
    },
  }) as unknown as Database.Database
}

describe('v11 实体置顶迁移与存储', () => {
  it('为已迁移的 entity_refs 和未迁移的 entities 表补充 pinned_at 列，且可重复执行', () => {
    const modern = new DatabaseSync(':memory:')
    const legacy = new DatabaseSync(':memory:')
    try {
      modern.exec('CREATE TABLE entity_refs (id TEXT PRIMARY KEY);')
      modern.prepare('INSERT INTO entity_refs (id) VALUES (?)').run('entity-1')
      migrateEntityPinning(modern as unknown as Database.Database)
      migrateEntityPinning(modern as unknown as Database.Database)
      expect(modern.prepare('SELECT id, pinned_at FROM entity_refs').all()).toEqual([{ id: 'entity-1', pinned_at: null }])

      legacy.exec('CREATE TABLE entities (id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL, instances_json TEXT NOT NULL);')
      legacy.prepare('INSERT INTO entities VALUES (?, ?, ?, ?)').run('entity-old', '旧助手', 1, '[]')
      migrateEntityPinning(legacy as unknown as Database.Database)
      legacy.exec(`ALTER TABLE entities RENAME TO entity_refs;
        ALTER TABLE entity_refs DROP COLUMN name;
        ALTER TABLE entity_refs DROP COLUMN revision;
        ALTER TABLE entity_refs DROP COLUMN instances_json;`)
      expect(legacy.prepare('SELECT id, pinned_at FROM entity_refs').all()).toEqual([{ id: 'entity-old', pinned_at: null }])
    } finally {
      modern.close()
      legacy.close()
    }
  })

  it('置顶按最新置顶优先排序、取消置顶恢复原序、同毫秒连续置顶严格有序且不改写实体配置', () => {
    const raw = new DatabaseSync(':memory:')
    try {
      raw.exec('CREATE TABLE entity_refs (id TEXT PRIMARY KEY); CREATE TABLE scenes (id TEXT PRIMARY KEY, kind TEXT, pinned_at INTEGER);')
      migrateEntityPinning(raw as unknown as Database.Database)
      const entities = new Map<string, Entity>()
      const saveEntity = vi.fn((entity: Entity) => { entities.set(entity.id, structuredClone(entity)) })
      const deleteEntity = vi.fn((id: string) => { entities.delete(id) })
      const configs = {
        flush: vi.fn(),
        entity(id: string) {
          const item = entities.get(id)
          if (!item) throw new Error('实体配置文件不存在')
          return structuredClone(item)
        },
        saveEntity,
        deleteEntity,
      } as unknown as ConfigFiles
      const store = new ChatStore(createAdapter(raw), configs)
      for (const [id, name] of [['e1', '实体一'], ['e2', '实体二'], ['e3', '实体三']]) {
        store.insertEntity({ id, name, revision: 1, instances: [] })
      }
      saveEntity.mockClear()

      expect(store.entities().map((item) => item.id)).toEqual(['e1', 'e2', 'e3'])
      expect(store.pinnedEntityIds()).toEqual([])

      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
      try {
        store.pinEntity('e2', true)
        store.pinEntity('e3', true)
        // 重复置顶保持幂等，不重新改变已置顶顺序
        store.pinEntity('e2', true)
      } finally {
        nowSpy.mockRestore()
      }

      expect(store.pinnedEntityIds()).toEqual(['e3', 'e2'])
      expect(store.entities().map((item) => item.id)).toEqual(['e3', 'e2', 'e1'])
      expect(saveEntity).not.toHaveBeenCalled()
      expect(store.entity('e2').revision).toBe(1)
      expect(store.entity('e3').revision).toBe(1)

      // 取消置顶后回到创建顺序
      store.pinEntity('e3', false)
      expect(store.pinnedEntityIds()).toEqual(['e2'])
      expect(store.entities().map((item) => item.id)).toEqual(['e2', 'e1', 'e3'])

      // 删除已置顶实体后同步清理置顶列表
      store.deleteEntity('e2')
      expect(store.pinnedEntityIds()).toEqual([])
      expect(store.entities().map((item) => item.id)).toEqual(['e1', 'e3'])

      // 不存在的实体拒绝置顶
      expect(() => store.pinEntity('missing', true)).toThrow('实体配置文件不存在')
    } finally {
      raw.close()
    }
  })

  it('协议校验接受合法的 entity.pin 命令并拒绝多余字段或非法类型', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    expect(chatCommandSchema.parse({ type: 'entity.pin', id, pinned: true })).toEqual({ type: 'entity.pin', id, pinned: true })
    expect(() => chatCommandSchema.parse({ type: 'entity.pin', id, pinned: 'yes' })).toThrow()
    expect(() => chatCommandSchema.parse({ type: 'entity.pin', id, pinned: true, extra: 1 })).toThrow()
  })
})
