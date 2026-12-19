import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConfigConflictError, ConfigFiles } from './config-files'

function openFixture() {
  const root = mkdtempSync(join(tmpdir(), 'chatsupi-config-files-'))
  const native = new DatabaseSync(':memory:')
  native.exec('CREATE TABLE config_publications (id INTEGER PRIMARY KEY, path TEXT NOT NULL, content TEXT, previous_hash TEXT);')
  const db = Object.assign(native, { inTransaction: true }) as unknown as Database.Database
  const files = new ConfigFiles(root, db)
  return { root, native, files }
}

const entityId = '11111111-1111-4111-8111-111111111111'
const baseEntity = { id: entityId, name: '初始名字', revision: 1, instances: [] }

describe('配置发布队列冲突检测与恢复', () => {
  let root: string
  let native: DatabaseSync
  let files: ConfigFiles

  beforeEach(() => {
    ({ root, native, files } = openFixture())
    mkdirSync(join(root, 'entities'), { recursive: true })
    writeFileSync(join(root, 'entities', `${entityId}.json`), JSON.stringify(baseEntity, null, 2) + '\n', 'utf8')
  })

  afterEach(() => {
    native.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('磁盘文件被外部有效修改时抛出 ConfigConflictError，并允许保留磁盘修改解除锁死', () => {
    files.saveEntity({ ...baseEntity, name: '应用挂起修改', revision: 2 })
    const external = { ...baseEntity, name: '用户手工修改', revision: 3 }
    writeFileSync(join(root, 'entities', `${entityId}.json`), JSON.stringify(external, null, 2) + '\n', 'utf8')

    let caught: unknown
    try { files.flush() } catch (error) { caught = error }
    expect(caught).toBeInstanceOf(ConfigConflictError)
    const conflict = (caught as ConfigConflictError).conflict
    expect(conflict).toMatchObject({ path: `entities/${entityId}.json`, kind: 'update', diskExists: true, diskValid: true })
    expect(files.pendingConflicts()).toEqual([conflict])

    expect(files.resolveConflict(conflict.jobId, 'keep-disk')).toEqual({})
    expect(files.pendingConflicts()).toEqual([])
    expect(() => files.flush()).not.toThrow()
    expect(files.entity(entityId).name).toBe('用户手工修改')
  })

  it('磁盘文件损坏时拒绝 keep-disk，选择 use-pending 先备份再覆盖并解除锁死', () => {
    files.saveEntity({ ...baseEntity, name: '应用挂起修改', revision: 2 })
    const filePath = join(root, 'entities', `${entityId}.json`)
    writeFileSync(filePath, '{ broken json', 'utf8')

    const [conflict] = files.pendingConflicts()
    expect(conflict).toMatchObject({ path: `entities/${entityId}.json`, diskExists: true, diskValid: false })
    expect(() => files.resolveConflict(conflict.jobId, 'keep-disk')).toThrow('不是有效的 JSON')

    const { backupPath } = files.resolveConflict(conflict.jobId, 'use-pending')
    expect(backupPath).toBeTruthy()
    expect(readFileSync(backupPath!, 'utf8')).toBe('{ broken json')
    expect(files.pendingConflicts()).toEqual([])
    expect(() => files.flush()).not.toThrow()
    expect(files.entity(entityId).name).toBe('应用挂起修改')
  })
})
