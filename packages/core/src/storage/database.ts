import { statfsSync } from 'node:fs'
import Database from 'better-sqlite3'
import { migrateTemplates } from './migrate-templates'
import { entityToolGrantsTable, migrateTools, structuredToolGrants } from './migrate-tools'
import { migrateExecutions } from './migrate-executions'
import { migrateEntityPinning } from './migrate-entity-pinning'

import { guideTable } from './chat-store'
import { initialSessionTable } from './initial-sessions'
import { migrateSnapshotImages, runSnapshotTables } from './run-snapshots'
import { entityLibraryTable } from './entity-library'
import { migrateReplyResources, replyAudioTable } from './reply-resources'
import { drawingJobTable, illustrationTables } from './illustrations'
import { speechTables } from './speech'
import { migrateMemory } from './memory-store'
import { sceneTables, sessionSituationColumn } from './scenes'
import { processingTables, ProcessingStore } from './processing-store'
import { statusTables } from './status-store'

const migrations = [
  `CREATE TABLE probe_config (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
   CREATE TABLE credentials (id TEXT PRIMARY KEY, encrypted BLOB NOT NULL);
   CREATE TABLE probe_runs (
     id TEXT PRIMARY KEY,
     status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
     text TEXT NOT NULL DEFAULT '', error TEXT, inputJson TEXT NOT NULL, payloadJson TEXT, createdAt TEXT NOT NULL
   );`,
  `CREATE TABLE entities (id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL, instances_json TEXT NOT NULL);
   CREATE TABLE sessions (
     id TEXT PRIMARY KEY, entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
     title TEXT NOT NULL, version INTEGER NOT NULL, model_json TEXT NOT NULL, context_json TEXT NOT NULL, messages_json TEXT NOT NULL
   );
   CREATE INDEX sessions_entity ON sessions(entity_id);
   CREATE TABLE app_settings (id INTEGER PRIMARY KEY CHECK (id = 1), model_json TEXT NOT NULL);
   CREATE TABLE chat_runs (
     id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
     status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
     trigger TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', error TEXT, input_json TEXT NOT NULL, created_at TEXT NOT NULL
   );
   CREATE INDEX chat_runs_session ON chat_runs(session_id);
   CREATE TABLE request_snapshots (
     run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
     sequence INTEGER NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY (run_id, sequence)
   );`,
  `ALTER TABLE chat_runs ADD COLUMN result_json TEXT NOT NULL DEFAULT '{"kind":"append"}';
   ALTER TABLE chat_runs ADD COLUMN retried_run_id TEXT;`,
  // v4 扩展 context_json 为自定义条目、锚点和深度，旧数据无须重写。版本门禁阻止旧程序误读新格式。
  '',
  migrateTemplates,
  migrateTools,
  `CREATE TABLE config_publications (id INTEGER PRIMARY KEY, path TEXT NOT NULL, content TEXT, previous_hash TEXT);`,
  `CREATE TABLE configuration_initializations (name TEXT PRIMARY KEY);`,
  migrateExecutions,
  `ALTER TABLE sessions ADD COLUMN needs_title INTEGER NOT NULL DEFAULT 0;`,
  migrateEntityPinning,
  // v12 的工具开关迁移需要已发布的实体配置，在 migrateConfiguration 中执行。
  '',
  `ALTER TABLE request_snapshots ADD COLUMN sources_json TEXT;`,
  migrateMemory,
  illustrationTables,
  speechTables,
  `ALTER TABLE speech_clips ADD COLUMN direction_fallback INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE speech_clips ADD COLUMN direction_failure_json TEXT;`,
  statusTables,
  // v20 的状态面板库归属迁移需要已发布的实体和预设配置。
  '',
  sceneTables,
  sessionSituationColumn,
  `CREATE TABLE dismissed_execution_cards (run_id TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE);`,
  processingTables,
  guideTable,
  migrateReplyResources,
  entityToolGrantsTable,
  replyAudioTable,
  structuredToolGrants,
  // v30 只处理升级前已移除的卡片，之后用户仍可逐组恢复工具历史。
  `UPDATE tool_groups SET json = json_set(json, '$.enabled', json('false'))
    WHERE (session_id, json_extract(json, '$.runId')) IN (
      SELECT r.session_id, d.run_id FROM dismissed_execution_cards d JOIN chat_runs r ON r.id = d.run_id
    ) AND json_extract(json, '$.enabled') = 1;`,
  `CREATE TABLE session_visits (
     session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
     opened_at INTEGER NOT NULL
   );`,
  (db: Database.Database) => {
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
  },
  entityLibraryTable,
  runSnapshotTables,
  migrateSnapshotImages,
  initialSessionTable,
  `ALTER TABLE status_turns RENAME TO single_status_turns;
   CREATE TABLE status_turns (
     run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
     instance_id TEXT NOT NULL, data_json TEXT NOT NULL, PRIMARY KEY(run_id, instance_id)
   );
   INSERT INTO status_turns SELECT run_id, json_extract(data_json, '$.instanceId'), data_json FROM single_status_turns;
   DROP TABLE single_status_turns;`,
  `ALTER TABLE scenes ADD COLUMN pinned_at INTEGER;`,
  drawingJobTable,
  // 40 和 41 只升级格式版本，防止旧版把压缩字段当作 JSON 文本读取。不重写历史记录。
  '', // 运行输入
  '', // 请求正文和来源
]

function reclaimSnapshotSpace(db: Database.Database) {
  if (db.memory) return
  const pageSize = db.pragma('page_size', { simple: true }) as number
  const unused = db.pragma('freelist_count', { simple: true }) as number
  const pages = db.pragma('page_count', { simple: true }) as number
  // 仅在本次升级释放大量空间时压实。空间不足时保留空闲页，后续写入仍可复用。
  if (unused * pageSize < 64 * 1024 * 1024 || unused < pages / 8) return
  db.pragma('wal_checkpoint(TRUNCATE)')
  const { bavail, bsize } = statfsSync(db.name)
  if (bavail * bsize < 2 * pages * pageSize) return
  db.exec('VACUUM')
  db.pragma('wal_checkpoint(TRUNCATE)')
}

export function openDatabase(filename: string): Database.Database {
  const db = new Database(filename)
  const version = db.pragma('user_version', { simple: true }) as number
  if (version > migrations.length) { db.close(); throw new Error('数据库版本高于此应用，已停止写入') }
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  try {
    for (let index = version; index < migrations.length; index++) {
      db.transaction(() => {
        const migration = migrations[index]
        if (typeof migration === 'string') db.exec(migration)
        else migration(db)
        db.pragma(`user_version = ${index + 1}`)
      })()
      if (migrations[index] === migrateSnapshotImages) reclaimSnapshotSpace(db)
    }
    db.transaction(() => {
      const calls = db.prepare('SELECT run_id, call_id, json FROM tool_calls').all() as { run_id: string; call_id: string; json: string }[]
      for (const row of calls) {
        const call = JSON.parse(row.json)
        if (call.status === 'preparing' || call.status === 'awaiting' || call.status === 'executing') {
          delete call.approval
          call.status = call.status === 'executing' ? 'unknown' : 'cancelled'
          call.result = '上次运行异常中断，未自动重放工具。执行中断的结果需要核实。'
          db.prepare('UPDATE tool_calls SET json = ? WHERE run_id = ? AND call_id = ?').run(JSON.stringify(call), row.run_id, row.call_id)
        }
      }
      if (db.prepare("SELECT name FROM sqlite_master WHERE name='probe_runs'").get()) db.prepare("UPDATE probe_runs SET status = 'interrupted', error = '上次运行异常中断，未自动重试' WHERE status = 'running'").run()
      new ProcessingStore(db).interrupt()
      db.prepare("UPDATE chat_runs SET status = 'interrupted', error = '上次运行异常中断，未自动重试' WHERE status = 'running'").run()
    })()
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
