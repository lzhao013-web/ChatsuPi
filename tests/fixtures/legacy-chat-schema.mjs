import { zstdDecompressSync } from 'node:zlib'

// 仅用于将隔离测试库还原为指定版本，供正式迁移入口读取。
export function restoreLegacySchema(db, version) {
  if (![7, 8, 11].includes(version)) throw new Error('不支持的测试库版本')
  const restore = db.prepare('UPDATE run_inputs SET input_json=? WHERE run_id=?')
  for (const row of db.prepare("SELECT run_id, input_json FROM run_inputs WHERE typeof(input_json)='blob'").all()) {
    restore.run(zstdDecompressSync(row.input_json).toString('utf8'), row.run_id)
  }
  const restorePayload = db.prepare('UPDATE request_snapshots SET payload_json=? WHERE rowid=?')
  for (const row of db.prepare("SELECT rowid, payload_json FROM request_snapshots WHERE typeof(payload_json)='blob'").all()) {
    restorePayload.run(zstdDecompressSync(row.payload_json).toString('utf8'), row.rowid)
  }
  db.exec(`ALTER TABLE chat_runs ADD COLUMN input_json TEXT NOT NULL DEFAULT '{}';
    UPDATE chat_runs SET input_json = (SELECT input_json FROM run_inputs WHERE run_id=chat_runs.id);
    DROP TABLE data_changes; DROP TABLE data_rows; DROP TABLE data_tables;
    DROP TABLE run_inputs;
    DROP TABLE drawing_jobs;
    DROP TRIGGER detach_initial;
    DROP TRIGGER remove_initial_source;
    DROP TABLE initial_sessions;
    DROP TABLE request_images;
    ALTER TABLE request_snapshots DROP COLUMN image_refs_json;
    DROP TABLE entity_library;
    DROP TABLE scene_status;
    DROP TABLE session_visits;
    DROP TABLE tool_grants;
    CREATE TABLE tool_grants (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, key TEXT NOT NULL, scope TEXT NOT NULL, instance_id TEXT NOT NULL, PRIMARY KEY(session_id, key, scope));
    DROP TABLE builtin_guide; DROP TABLE processing_runs; DROP TABLE dismissed_execution_cards; ALTER TABLE sessions DROP COLUMN situation; DROP TABLE member_contexts; DROP INDEX sessions_scene; ALTER TABLE sessions DROP COLUMN scene_id; ALTER TABLE sessions DROP COLUMN members_json; ALTER TABLE chat_runs DROP COLUMN speaker_id; DROP TABLE scenes;`)
  db.exec(`DROP TABLE status_turns; DROP TABLE speech_clips; DROP TABLE speech_references; DROP TABLE reply_resources; DROP TABLE reply_resource_audio;
    DROP TABLE memory_entries; DROP TABLE memory_books; ALTER TABLE request_snapshots DROP COLUMN sources_json;
    DELETE FROM configuration_initializations WHERE name IN ('tool-preferences', 'voice-library-v1')`)
  if (version < 9) db.exec(`ALTER TABLE entity_refs DROP COLUMN pinned_at;
    ALTER TABLE sessions DROP COLUMN needs_title;
    DROP TABLE run_steps;
    ALTER TABLE chat_runs DROP COLUMN reply_id;
    ALTER TABLE chat_runs DROP COLUMN output_message_id;
    ALTER TABLE chat_runs DROP COLUMN after_message_id;
    UPDATE tool_calls SET json = json_remove(json, '$.step')`)
  if (version === 7) db.exec('DROP TABLE configuration_initializations')
  db.pragma(`user_version = ${version}`)
}
