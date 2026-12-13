import { DatabaseSync } from 'node:sqlite'
import type Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { structuredToolGrants, entityToolGrantsTable } from './migrate-tools'
import type { ToolGrant, ToolGroup } from '../contracts/tools'
import { assistant } from '../../test-fixtures/pi'
import { ToolStore } from './tool-store'

function fixture(legacy = false) {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE entity_refs (id TEXT PRIMARY KEY);
    CREATE TABLE sessions (id TEXT PRIMARY KEY);
    INSERT INTO entity_refs VALUES ('entity');
    INSERT INTO sessions VALUES ('session'), ('other');
    CREATE TABLE chat_runs (id TEXT PRIMARY KEY, session_id TEXT, reply_id TEXT, retried_run_id TEXT);
    CREATE TABLE tool_groups (id TEXT PRIMARY KEY, session_id TEXT, json TEXT);
    CREATE TABLE tool_calls (run_id TEXT, call_id TEXT, json TEXT, PRIMARY KEY(run_id, call_id));
    CREATE TABLE tool_grants (session_id TEXT, key TEXT, scope TEXT, instance_id TEXT, PRIMARY KEY(session_id, key, scope));`)
  db.exec(entityToolGrantsTable)
  if (!legacy) db.exec(structuredToolGrants)
  const store = new ToolStore(db as unknown as Database.Database)
  const add = (id: string, replyId: string | null, beforeMessageId: string | null, sessionId = 'session') => {
    db.prepare('INSERT INTO chat_runs VALUES (?, ?, ?, NULL)').run(id, sessionId, replyId)
    const message = assistant('先检查资料')
    message.content.push({ type: 'toolCall', id: `${id}-call`, name: 'read', arguments: { path: 'fixture.txt' } })
    const group: ToolGroup = { id, runId: id, enabled: true, beforeMessageId, messages: [message,
      { role: 'toolResult', toolCallId: `${id}-call`, toolName: 'read', content: [{ type: 'text', text: 'fixture' }], isError: false, timestamp: 1 }] }
    store.saveGroup(sessionId, group)
    store.saveCall({ runId: id, callId: `${id}-call`, step: 1, tool: null, name: 'read', args: {}, scope: 'fixture', status: 'unknown', result: '原始记录', createdAt: '2026-11-16' })
    return group
  }
  return { db, store, add }
}

describe('工具上下文历史的排除和删除', () => {
  it('排除被删除回复的全部尝试以及定位于该消息的历史，不影响其他回复和会话', () => {
    const { db, store, add } = fixture()
    try {
      const original = add('original', 'reply', 'moved-anchor')
      const replacement = add('replacement', 'reply', null)
      const anchored = add('anchored', 'other-reply', 'reply')
      const legacy = add('legacy', null, 'reply')
      const unrelated = add('unrelated', 'other-reply', 'other-reply')
      const otherSession = add('other-session', 'another-reply', 'another-reply', 'other')
      const calls = store.calls('session')
      store.excludeForMessages('session', ['reply'])
      expect(store.groups('session')).toEqual([...[original, replacement, anchored, legacy].map((group) => ({ ...group, enabled: false })), unrelated])
      expect(store.groups('other')).toEqual([otherSession])
      expect(store.calls('session')).toEqual(calls)
    } finally { db.close() }
  })

  it('排除定位在用户消息之前的历史，不依赖该消息是否拥有运行', () => {
    const { db, store, add } = fixture()
    try {
      const group = add('run', 'reply', 'user')
      store.excludeForMessages('session', ['user'])
      expect(store.groups('session')).toEqual([{ ...group, enabled: false }])
    } finally { db.close() }
  })

  it('删除单条完整历史，不删除其他组或原始执行记录', () => {
    const { db, store, add } = fixture()
    try {
      add('first', 'reply', 'reply')
      const other = add('second', 'reply', 'reply')
      const calls = store.calls('session')
      store.deleteGroup('session', 'first')
      expect(store.groups('session')).toEqual([other])
      store.deleteGroup('session', 'second')
      expect(store.groups('session')).toEqual([])
      expect(store.calls('session')).toEqual(calls)
      expect(store.calls('session').every((call) => call.status === 'unknown')).toBe(true)
    } finally { db.close() }
  })

  it('失效位置的历史也能单独删除，不需要先重新定位', () => {
    const { db, store, add } = fixture()
    try {
      add('orphan', 'deleted-reply', 'deleted-reply')
      store.deleteGroup('session', 'orphan')
      expect(store.groups('session')).toEqual([])
      expect(store.calls('session')).toHaveLength(1)
    } finally { db.close() }
  })

  it('跨会话、重复和不存在的删除明确拒绝，不影响原记录', () => {
    const { db, store, add } = fixture()
    try {
      const group = add('history', 'reply', 'reply')
      expect(() => store.deleteGroup('other', group.id)).toThrow('工具历史不属于此会话或已删除')
      expect(() => store.deleteGroup('session', 'missing')).toThrow('工具历史不属于此会话或已删除')
      expect(store.groups('session')).toEqual([group])
      store.deleteGroup('session', group.id)
      expect(() => store.deleteGroup('session', group.id)).toThrow('工具历史不属于此会话或已删除')
    } finally { db.close() }
  })

  it('升级后旧会话授权和跨会话授权失效，原始调用与上下文历史保留', () => {
    const { db, store, add } = fixture(true)
    try {
      const history = add('run', 'reply', null)
      db.exec(`INSERT INTO tool_grants VALUES ('session', 'old', '目录', 'file');
        INSERT INTO entity_tool_grants VALUES ('entity', 'old', '读取', 'inspect');`)
      db.exec(structuredToolGrants)
      expect(store.grants('session', 'entity')).toEqual([])
      expect(store.groups('session')).toEqual([history])
      expect(store.calls('session')).toMatchObject([{ runId: 'run', status: 'unknown', result: '原始记录' }])
    } finally { db.close() }
  })

  it('单条撤销只移除指定会话、工具与范围的授权，不影响同会话其他授权或别的会话', () => {
    const { db, store } = fixture()
    try {
      const create = (key: string, instanceId: string, scope: string): ToolGrant => ({
        key, scope, instanceId, id: crypto.randomUUID(), actorId: 'entity', toolId: 'read', toolLabel: '读取文件', toolKey: instanceId,
        connectionKey: 'test', connection: '服务', duration: 'session', effect: 'allow', range: 'resource', createdAt: new Date().toISOString(),
      })
      const a = create('one', 'inst-1', 'D:/work'), b = create('two', 'inst-1', 'D:/other'), c = create('three', 'inst-2', 'D:/work')
      const other = create('one', 'inst-1', 'D:/work')
      for (const grant of [a, b, c]) store.grant('session', grant)
      store.grant('other', other)
      expect(() => store.grant('session', { ...a, duration: 'run' })).toThrow('不能持久保存')
      expect(store.findGrant('session', a.key)).toEqual(a)
      expect(store.findGrant('other', a.key)).toEqual(other)
      expect(store.revokeGrant('session', other.id)).toBe(false)
      expect(store.revokeGrant('session', a.id)).toBe(true)
      expect(store.grants('session')).toEqual([b, c])
      expect(store.grants('other')).toEqual([other])
      store.revoke('session')
      expect(store.grants('session')).toEqual([])
      expect(store.grants('other')).toHaveLength(1)
    } finally { db.close() }
  })
})
