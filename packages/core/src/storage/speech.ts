import type { ReplyResource } from '../contracts/entity-content'
import type Database from 'better-sqlite3'
import type { SpeechClip, SpeechDirectionDiagnostic } from '../contracts/speech'

export const speechTables = `CREATE TABLE speech_references (id TEXT PRIMARY KEY, wav BLOB NOT NULL);
CREATE TABLE speech_clips (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL, version_key TEXT NOT NULL, source_text TEXT NOT NULL, spoken_text TEXT NOT NULL,
  wav BLOB NOT NULL, UNIQUE (session_id, message_id, version_key)
);`

export class SpeechStore {
  constructor(private readonly db: Database.Database) {}
  saveReference(id: string, wav: Buffer): void {
    this.db.prepare('INSERT INTO speech_references(id, wav) VALUES (?, ?)').run(id, wav)
  }
  findReference(wav: Buffer): string | undefined {
    return this.db.prepare('SELECT id FROM speech_references WHERE wav = ? LIMIT 1').pluck().get(wav) as string | undefined
  }
  hasReference(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM speech_references WHERE id = ?').get(id) !== undefined
  }
  pruneReferences(retained: ReadonlySet<string>): void {
    const rows = this.db.prepare('SELECT id FROM speech_references').all() as { id: string }[]
    const remove = this.db.prepare('DELETE FROM speech_references WHERE id = ?')
    this.db.transaction(() => {
      for (const { id } of rows) if (!retained.has(id)) remove.run(id)
    })()
  }
  reference(id: string): Buffer | undefined {
    return this.db.prepare('SELECT wav FROM speech_references WHERE id = ?').pluck().get(id) as Buffer | undefined
  }
  resources(sessionId: string): ReplyResource[] {
    const rows = this.db.prepare('SELECT id,message_id AS messageId,version_key AS versionKey,owner_json AS owner FROM speech_clips WHERE session_id=? ORDER BY rowid').all(sessionId) as { id: string; messageId: string; versionKey: string; owner: string | null }[]
    return rows.map(({ owner, ...r }) => ({ ...r, owner: owner && JSON.parse(owner), label: '播放角色语音', content: { kind: 'audio', value: r.id } }))
  }
  list(sessionId: string): SpeechClip[] {
    const rows = this.db.prepare(`SELECT id, message_id AS messageId, version_key AS versionKey, source_text AS sourceText,
      spoken_text AS spokenText, direction_fallback AS fallback, direction_failure_json AS failureJson, owner_json AS ownerJson
      FROM speech_clips WHERE session_id = ?`).all(sessionId) as (SpeechClip & { fallback: number; failureJson: string | null; ownerJson: string | null })[]
    return rows.map(({ fallback, failureJson, ownerJson, ...clip }) => ({ ...clip, ...(ownerJson && { owner: JSON.parse(ownerJson) }),
      ...(fallback ? { directionFallback: true } : {}), ...(failureJson === null ? {} : { directionFailure: JSON.parse(failureJson) as SpeechDirectionDiagnostic }),
    }))
  }
  save(sessionId: string, clip: SpeechClip, wav: Buffer): boolean {
    return this.db.prepare(`INSERT INTO speech_clips(id, session_id, message_id, version_key, source_text, spoken_text, wav, direction_fallback, direction_failure_json, owner_json)
      SELECT ?, id, ?, ?, ?, ?, ?, ?, ?, ? FROM sessions WHERE id = ? AND EXISTS (
        SELECT 1 FROM json_each(sessions.messages_json) WHERE json_extract(value, '$.id') = ?
      ) ON CONFLICT(session_id, message_id, version_key) DO UPDATE SET
        id = excluded.id, source_text = excluded.source_text, spoken_text = excluded.spoken_text, wav = excluded.wav, direction_fallback = excluded.direction_fallback,
        direction_failure_json = excluded.direction_failure_json, owner_json = excluded.owner_json`)
      .run(clip.id, clip.messageId, clip.versionKey, clip.sourceText, clip.spokenText, wav, Number(clip.directionFallback === true),
        clip.directionFailure ? JSON.stringify(clip.directionFailure) : null, clip.owner ? JSON.stringify(clip.owner) : null, sessionId, clip.messageId).changes > 0
  }
  clipAudio(sessionId: string, id: string): Buffer | undefined {
    return this.db.prepare('SELECT wav FROM speech_clips WHERE session_id = ? AND id = ?').pluck().get(sessionId, id) as Buffer | undefined
  }
  remove(sessionId: string, id: string): void {
    this.db.prepare('DELETE FROM speech_clips WHERE session_id = ? AND id = ?').run(sessionId, id)
  }
  removeMessages(sessionId: string, messageIds: string[]): void {
    this.db.prepare('DELETE FROM speech_clips WHERE session_id = ? AND message_id IN (SELECT value FROM json_each(?))')
      .run(sessionId, JSON.stringify(messageIds))
  }
  audio(kind: 'reference' | 'clip' | 'asset', id: string): Buffer | undefined {
    if (kind === 'asset') return this.db.prepare(`SELECT wav FROM speech_clips WHERE id=? UNION ALL
      SELECT wav FROM speech_references WHERE id=? UNION ALL SELECT wav FROM reply_resource_audio WHERE id=? LIMIT 1`).pluck().get(id, id, id) as Buffer | undefined
    return kind === 'reference' ? this.reference(id)
      : this.db.prepare('SELECT wav FROM speech_clips WHERE id = ?').pluck().get(id) as Buffer | undefined
  }
}
