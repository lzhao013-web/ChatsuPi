import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { RequestSnapshot, RequestSource } from '../contracts/chat'

// 大字段位于运行摘要列之前时，即使不选取该字段，SQLite 也要遍历溢出页才能找到后面的列。
export const runSnapshotTables = `
  CREATE TABLE run_inputs (run_id TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE, input_json TEXT NOT NULL);
  INSERT INTO run_inputs SELECT id, input_json FROM chat_runs;
  ALTER TABLE chat_runs DROP COLUMN input_json;
  CREATE TABLE request_images (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    digest TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(session_id, digest)
  );
  ALTER TABLE request_snapshots ADD COLUMN image_refs_json TEXT;`

type ImageRef = [offset: number, digest: string]

// 在已序列化的请求上记录切片位置，避免重新序列化改变空白、转义或原文中的占位符。
function splitImages(payload: string) {
  const refs: ImageRef[] = []
  const images = new Map<string, string>()
  let start = 0, compact = ''
  // OpenAI 的 data URL，以及 Anthropic / Gemini 的独立 data 字段。
  for (const match of payload.matchAll(/"data:image\/[\w.+-]+;base64,|"data"\s*:\s*"/g)) {
    const from = match.index + match[0].length
    const end = payload.indexOf('"', from)
    if (end - from < 4096) continue
    const data = payload.slice(from, end)
    if (/[^A-Za-z0-9+/=]/.test(data)) continue
    const digest = createHash('sha256').update(data).digest('hex')
    images.set(digest, data)
    compact += payload.slice(start, from)
    refs.push([compact.length, digest])
    start = end
  }
  return { payload: compact + payload.slice(start), refs, images }
}

function saveImages(db: Database.Database, sessionId: string, images: Map<string, string>) {
  const exists = db.prepare('SELECT 1 FROM request_images WHERE session_id=? AND digest=?')
  const save = db.prepare('INSERT INTO request_images (session_id, digest, data) VALUES (?, ?, ?)')
  for (const [digest, data] of images) if (!exists.get(sessionId, digest)) save.run(sessionId, digest, data)
}

// 只保留一条请求的正文，每次按 rowid 前进，避免更新时重复遍历或把整库读进内存。
export function migrateSnapshotImages(db: Database.Database) {
  const next = db.prepare(`SELECT s.rowid AS position, r.session_id AS sessionId, s.payload_json AS payload
    FROM request_snapshots s JOIN chat_runs r ON r.id=s.run_id
    WHERE s.rowid > ? AND octet_length(s.payload_json) >= 4096 AND s.image_refs_json IS NULL
    ORDER BY s.rowid LIMIT 1`)
  const update = db.prepare('UPDATE request_snapshots SET payload_json=?, image_refs_json=? WHERE rowid=?')
  let position = 0
  for (;;) {
    const row = next.get(position) as { position: number; sessionId: string; payload: string } | undefined
    if (!row) return
    position = row.position
    const { payload, refs, images } = splitImages(row.payload)
    if (!refs.length) continue
    saveImages(db, row.sessionId, images)
    update.run(payload, JSON.stringify(refs), position)
  }
}

export function saveSnapshot(db: Database.Database, runId: string, sequence: number, payloadJson: string, sources: RequestSource[]) {
  const { payload, refs, images } = splitImages(payloadJson)
  const insert = db.prepare('INSERT INTO request_snapshots (run_id, sequence, payload_json, sources_json, image_refs_json) VALUES (?, ?, ?, ?, ?)')
  const sourceJson = JSON.stringify(sources)
  if (!refs.length) {
    insert.run(runId, sequence, payload, sourceJson, null)
    return
  }
  db.transaction(() => {
    const { sessionId } = db.prepare('SELECT session_id AS sessionId FROM chat_runs WHERE id=?').get(runId) as { sessionId: string }
    saveImages(db, sessionId, images)
    insert.run(runId, sequence, payload, sourceJson, JSON.stringify(refs))
  })()
}

interface SnapshotRow { sequence: number; payload: string; sources: string | null; refs: string | null; sessionId: string }

export function readSnapshots(db: Database.Database, runId: string, sequence?: number): RequestSnapshot[] {
  const rows = db.prepare(`SELECT sequence, payload_json AS payload, sources_json AS sources, image_refs_json AS refs, session_id AS sessionId
    FROM request_snapshots JOIN chat_runs ON id=run_id WHERE run_id=? ${sequence === undefined ? '' : 'AND sequence=?'} ORDER BY sequence`)
    .all(runId, ...sequence === undefined ? [] : [sequence]) as SnapshotRow[]
  const images = new Map<string, string>()
  return rows.map(({ sequence, payload, refs, sources, sessionId }) => {
    let start = 0, prefix = ''
    if (refs) for (const [offset, digest] of JSON.parse(refs) as ImageRef[]) {
      let data = images.get(digest)
      if (data === undefined) {
        const image = db.prepare('SELECT data FROM request_images WHERE session_id=? AND digest=?').get(sessionId, digest) as { data: string } | undefined
        if (!image) throw new Error('历史请求缺少图片快照')
        data = image.data
        images.set(digest, data)
      }
      prefix += payload.slice(start, offset) + data
      start = offset
    }
    return { sequence, payloadJson: prefix + payload.slice(start), sources: sources === null ? null : JSON.parse(sources) }
  })
}
