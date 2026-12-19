import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { openDatabase } from '@chatsupi/core/storage'
import { ConfigConflictError, ConfigFiles, type ConfigConflictResolution, type ConfigPublicationConflict } from '@chatsupi/core/config-files'
import { migrateConfiguration } from '@chatsupi/core/migrate-configuration'
import type { StoragePaths } from '@chatsupi/core/paths'
import type { ModelSettings } from '@chatsupi/core/model'
import { migrateContextText } from '@chatsupi/modules'
import { Credentials } from './credentials'

export async function openStorage(
  paths: StoragePaths,
  initial: ModelSettings,
  resolveStartupConflict?: (conflict: ConfigPublicationConflict) => Promise<ConfigConflictResolution | 'abort'>,
) {
  for (const root of [paths.config, paths.data, paths.state, paths.cache, join(paths.data, 'credentials')]) mkdirSync(root, { recursive: true, mode: 0o700 })
  const filename = join(paths.data, 'conversations.sqlite')
  if (!existsSync(filename) && existsSync(paths.legacy)) {
    if (existsSync(join(paths.config, 'global', 'config.json'))) throw new Error('目标配置已存在而聊天数据库缺失，不能自动用旧数据覆盖。请一起迁移配置和数据目录。')
    const source = new Database(paths.legacy, { readonly: true, fileMustExist: true })
    try { await source.backup(`${filename}.migration`); renameSync(`${filename}.migration`, filename) } finally { source.close() }
  }
  const db = openDatabase(filename)
  const vault = new Database(join(paths.data, 'credentials', 'vault.sqlite'))
  try {
    vault.pragma('journal_mode = WAL')
    vault.exec('CREATE TABLE IF NOT EXISTS credentials (id TEXT PRIMARY KEY, encrypted BLOB NOT NULL)')
    archiveLegacyProbe(db, join(paths.state, 'development-probe.sqlite'))
    const configs = new ConfigFiles(paths.config, db, migrateContextText)
    let voiceLibraryComplete = true
    for (;;) {
      try {
        ({ voiceLibraryComplete } = migrateConfiguration(db, configs, initial))
        break
      } catch (error) {
        if (!(error instanceof ConfigConflictError) || !resolveStartupConflict) throw error
        const choice = await resolveStartupConflict(error.conflict)
        if (choice === 'abort') throw error
        configs.resolveConflict(error.conflict.jobId, choice)
      }
    }
    const credentials = new Credentials(vault)
    credentials.importLegacy(db, configs.global().connections)
    return { db, configs, credentials, voiceLibraryComplete, close: () => { db.close(); vault.close() } }
  } catch (error) { db.close(); vault.close(); throw error }
}

// 只用于分层迁移：旧表将从聊天库移除，原配置与快照按原格式归档。
function archiveLegacyProbe(db: Database.Database, filename: string): void {
  if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='probe_config'").get()) return
  const config = db.prepare('SELECT json FROM probe_config WHERE id=1').get() as { json: string } | undefined
  const runs = db.prepare('SELECT id, status, text, error, inputJson, payloadJson, createdAt FROM probe_runs').all() as {
    id: string; status: string; text: string; error: string | null; inputJson: string; payloadJson: string | null; createdAt: string
  }[]
  if (!config && !runs.length) return
  const archive = new Database(filename)
  try {
    archive.transaction(() => {
      archive.exec(`CREATE TABLE IF NOT EXISTS probe_config (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS probe_runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', error TEXT, inputJson TEXT NOT NULL, payloadJson TEXT, createdAt TEXT NOT NULL);`)
      if (config) archive.prepare('INSERT OR IGNORE INTO probe_config VALUES (1, ?)').run(config.json)
      const insert = archive.prepare('INSERT OR IGNORE INTO probe_runs VALUES (?, ?, ?, ?, ?, ?, ?)')
      for (const { id, status, text, error, inputJson, payloadJson, createdAt } of runs) insert.run(id, status, text, error, inputJson, payloadJson, createdAt)
    })()
  } finally { archive.close() }
}
