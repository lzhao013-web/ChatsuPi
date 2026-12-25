import { createHash, webcrypto } from 'node:crypto'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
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

// SQLite 保留绑定值的存储类型。按字段独立压缩，旧记录和小字段仍是 TEXT。
function packJson(json: string, threshold: number): string | Buffer {
  if (json.length < threshold) return json
  const bytes = Buffer.from(json)
  const compressed = zstdCompressSync(bytes, { params: {
    [constants.ZSTD_c_compressionLevel]: 1,
    [constants.ZSTD_c_checksumFlag]: 1,
  } })
  return compressed.length < bytes.length ? compressed : json
}

export function packInput(json: string) { return packJson(json, 64 * 1024) }

export function unpackJson(value: string | Uint8Array): string {
  return typeof value === 'string' ? value : zstdDecompressSync(value).toString('utf8')
}

type ImageRef = [offset: number, digest: string]
export interface PackedSnapshot { payload: string; refs: ImageRef[]; images: Map<string, string> }
type ImagePart = { offset: number; data: string }

// 在已序列化的请求上记录切片位置，避免重新序列化改变空白、转义或原文中的占位符。
function imageParts(payload: string) {
  const parts: ImagePart[] = []
  let start = 0, compact = ''
  // OpenAI 的 data URL，以及 Anthropic / Gemini 的独立 data 字段。
  const prefix = /"data:image\/[\w.+-]+;base64,|"data"\s*:\s*"/g
  while (prefix.exec(payload)) {
    const from = prefix.lastIndex
    const end = payload.indexOf('"', from)
    if (end - from < 4096) continue
    const data = payload.slice(from, end)
    if (/[^A-Za-z0-9+/=]/.test(data)) continue
    prefix.lastIndex = end
    compact += payload.slice(start, from)
    parts.push({ offset: compact.length, data })
    start = end
  }
  return { payload: compact + payload.slice(start), parts }
}

function indexed({ payload, parts }: ReturnType<typeof imageParts>, digests: string[]): PackedSnapshot {
  const refs: ImageRef[] = parts.map(({ offset }, i) => [offset, digests[i]])
  const images = new Map(parts.map(({ data }, i) => [digests[i], data]))
  return { payload, refs, images }
}

function splitImages(json: string) {
  const input = imageParts(json)
  return indexed(input, input.parts.map(({ data }) => createHash('sha256').update(data).digest('hex')))
}

// 一轮工具循环只保留上一请求的图片索引。新图交给原生线程池，重复图片按完整内容复用摘要。
export function createSnapshotPacker() {
  let previous = new Map<string, Promise<string>>()
  return async (json: string): Promise<PackedSnapshot> => {
    const input = imageParts(json)
    const current = new Map<string, Promise<string>>()
    const pending = input.parts.map(({ data }) => {
      const digest = current.get(data) ?? previous.get(data) ?? webcrypto.subtle.digest('SHA-256', Buffer.from(data, 'ascii'))
        .then(bytes => Buffer.from(bytes).toString('hex'))
      current.set(data, digest)
      return digest
    })
    previous = current
    return indexed(input, await Promise.all(pending))
  }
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

export function saveSnapshot(db: Database.Database, runId: string, sequence: number, snapshot: string | PackedSnapshot, sources: RequestSource[]) {
  const { payload, refs, images } = typeof snapshot === 'string' ? splitImages(snapshot) : snapshot
  const insert = db.prepare('INSERT INTO request_snapshots (run_id, sequence, payload_json, sources_json, image_refs_json) VALUES (?, ?, ?, ?, ?)')
  const body = packJson(payload, 4096)
  const sourceJson = packJson(JSON.stringify(sources), 4096)
  if (!refs.length) {
    insert.run(runId, sequence, body, sourceJson, null)
    return
  }
  db.transaction(() => {
    const { sessionId } = db.prepare('SELECT session_id AS sessionId FROM chat_runs WHERE id=?').get(runId) as { sessionId: string }
    saveImages(db, sessionId, images)
    insert.run(runId, sequence, body, sourceJson, JSON.stringify(refs))
  })()
}

interface SnapshotRow { sequence: number; payload: string | Uint8Array; sources: string | Uint8Array | null; refs: string | null; sessionId: string }

export function readSnapshots(db: Database.Database, runId: string, sequence?: number): RequestSnapshot[] {
  const rows = db.prepare(`SELECT sequence, payload_json AS payload, sources_json AS sources, image_refs_json AS refs, session_id AS sessionId
    FROM request_snapshots JOIN chat_runs ON id=run_id WHERE run_id=? ${sequence === undefined ? '' : 'AND sequence=?'} ORDER BY sequence`)
    .all(runId, ...sequence === undefined ? [] : [sequence]) as SnapshotRow[]
  const images = new Map<string, string>()
  return rows.map(({ sequence, payload: body, refs, sources, sessionId }) => {
    const payload = unpackJson(body)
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
    return { sequence, payloadJson: prefix + payload.slice(start), sources: sources === null ? null : JSON.parse(unpackJson(sources)) }
  })
}
