import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { illustrationTables, IllustrationStore } from './illustrations'
import { migrateReplyResources, replyAudioTable, replyResourceTable, ReplyResourceStore } from './reply-resources'
import { speechTables } from './speech'

it('已投递音频在分叉中继续可用，只在最后一个会话引用删除后回收', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE sessions(id TEXT PRIMARY KEY);
      ${replyResourceTable}${replyAudioTable}
      INSERT INTO sessions VALUES ('original'), ('fork');`)
    const store = new ReplyResourceStore(db as unknown as Database.Database)
    const clipId = randomUUID(), resourceId = randomUUID(), wav = Buffer.from([1, 3, 5])
    const message = { id: 'reply', author: 'model' as const, runId: 'run' }
    store.publish('original', { id: resourceId, label: '语音', messageId: message.id, versionKey: message.runId,
      owner: { entityId: 'speaker', instanceId: 'speech' }, content: { kind: 'audio', value: clipId } }, undefined, wav)
    const placement = { instanceId: 'panel', slot: 'speech' }
    store.place('original', resourceId, placement)
    store.fork('original', 'fork', new Map([[message.id, message]]))
    db.exec("DELETE FROM sessions WHERE id='original'")
    expect(store.list('fork')[0]).toMatchObject({ placement, content: { kind: 'audio', value: clipId }, versionKey: 'manual' })
    const audio = db.prepare('SELECT wav FROM reply_resource_audio WHERE id=?')
    expect(audio.get(clipId)?.wav).toEqual(new Uint8Array(wav))
    db.exec("DELETE FROM sessions WHERE id='fork'")
    expect(audio.get(clipId)).toBeUndefined()
  } finally { db.close() }
})

it('旧插画保留素材和开场白版本，不补猜提供者，分叉只复制当前版本', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE sessions(id TEXT PRIMARY KEY,messages_json TEXT NOT NULL);' + illustrationTables + speechTables)
    const message = { id: 'm', author: 'initial' as const, runId: null, greetingIndex: 1 }
    db.prepare('INSERT INTO sessions VALUES(?,?)').run('s', JSON.stringify([message]))
    const records = [0, 1].map(greetingIndex => ({ id: randomUUID(), messageId: 'm', runId: null, greetingIndex, source: 'user', service: '本机', model: '画室', prompt: '雨', references: [] }))
    for (const r of records) db.prepare('INSERT INTO illustrations VALUES(?,?)').run('s', JSON.stringify(r))
    const handle = db as unknown as Database.Database
    migrateReplyResources(handle)
    const store = new ReplyResourceStore(handle)
    expect(store.list('s').map(r => [r.versionKey, r.owner, r.content.value])).toEqual(records.map(r => [`opening:${r.greetingIndex}`, null, r.id]))
    expect(new IllustrationStore(handle).list('s')).toEqual(records)
    db.prepare('INSERT INTO sessions VALUES(?,?)').run('fork', JSON.stringify([message]))
    store.fork('s', 'fork', new Map([[message.id, message]]))
    expect(new IllustrationStore(handle).list('fork')).toEqual([records[1]])
  } finally { db.close() }
})
