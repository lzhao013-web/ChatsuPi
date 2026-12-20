import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { runToolCall, type AgentToolCall } from '@earendil-works/pi-agent-core'
import { ModuleRegistry } from '@chatsupi/core/modules'
import { isEnabledMainTool } from '../../core/src/context/tools'
import { turnParameters } from '../../core/src/pi/tool-turn'
import { RunTools } from '../../core/src/runtime/tools'
import type { ToolStore } from '../../core/src/storage/tool-store'
import { createHarness } from '../../core/test-fixtures/chat-service'
import { assistant } from '../../core/test-fixtures/pi'
import { configurationTools, type ConfigurationActions } from './configuration-tools'

const read = 'read_session_messages', search = 'search_session_messages', inspect = 'inspect_session_run'
async function fixture() {
  const harness = await createHarness()
  const { service, sessionId: target } = harness
  const historyReader = vi.fn(service.query.historyReader.bind(service.query))
  const settings = { readMember: () => undefined, targets: (_scope: string, id: string) => [{ id, label: '主会话' }] }
  const registry = new ModuleRegistry({ sessionId: 'guide', modelProfileId: 'model', workspaceDirectory: null, userPersona: null })
  registry.register(configurationTools({ historyReader, settings } as unknown as ConfigurationActions))
  const entries = registry.tools({ instanceId: 'config', moduleId: 'configuration-tools', name: '配置', enabled: true, configVersion: 1, config: {} })
    .filter(isEnabledMainTool)
  const query = async (name: string, args: Record<string, unknown> = {}) => {
    const { tool } = entries.find(e => e.tool.name === name)!
    if (!('execute' in tool)) throw new Error('预期只读工具')
    const part = (await tool.execute('id', { target, ...args }, new AbortController().signal)).content[0]
    if (part.type !== 'text') throw new Error('预期文本结果')
    return JSON.parse(part.text)
  }
  const session = () => service.query.settingsSession(target)
  const insert = (text: string) => service.command({ type: 'message.insert', sessionId: target, version: session().version, text, role: 'user' })
  return { ...harness, query, insert, session, target, entries, historyReader, settings }
}

it('读取当前版本，跳过已排除正文，按原序号翻页，长消息可无损续读且会话更新后旧续页失效', async () => {
  const { target, query, insert, service, session } = await fixture()
  const long = 'a' + '🌙'.repeat(15000) + '尾'
  await insert('第一条')
  await insert('不发送')
  await insert(long)
  await insert('第四条')
  await service.command({ type: 'context.participation', sessionId: target, version: session().version, enabled: false, messageIds: [session().messages[1].id], groupIds: [] })
  const last = await query(read, { limit: 1 })
  expect(last.messages).toMatchObject([{ number: 4, text: '第四条', role: 'user', author: 'manual' }])
  const first = await query(read, last.previous)
  const continued = await query(read, first.next)
  expect(first.messages[0].text.endsWith('🌙')).toBe(true)
  expect(first.messages[0].text + continued.messages[0].text).toBe(long)
  expect((await query(read, first.previous)).messages).toMatchObject([{ number: 1, text: '第一条' }])
  expect((await query(read, { start: 1, limit: 2 })).messages).toMatchObject([{ number: 1, text: '第一条' }])
  await insert('新消息')
  await expect(query(read, first.next)).rejects.toMatchObject({ code: 'version_conflict' })
})

it('按字面关键词从新到旧搜索，每条只返回一次命中及指定的相邻片段', async () => {
  const { query, insert } = await fixture()
  await insert('A+B 和 a+b')
  await insert('aaab')
  await insert('很长的消息'.repeat(500) + 'a+b')
  await insert('尾声')
  const page = await query(search, { query: 'A+B', context: 1, limit: 1 })
  expect(page.matches).toMatchObject([{ number: 3, text: expect.stringContaining('a+b'), truncated: true, before: [{ text: 'aaab' }], after: [{ text: '尾声' }] }])
  expect(await query(search, page.next)).toMatchObject({ matches: [{ number: 1, text: 'A+B 和 a+b' }], next: null })
})

it('消息、搜索、配置和生成记录各自授权，拒绝或更换目标不复用正文授权，未批准不读取', async () => {
  const { entries, historyReader, target, insert, settings } = await fixture()
  await insert('仅批准后读取')
  const store = { saveCall: vi.fn(), findGrant: vi.fn() } as unknown as ToolStore
  const approvals: string[] = []
  const run = new RunTools(store, 'guide', 'run', entries, vi.fn(), (callId, pending, approvalId) => {
    if (!pending) return
    approvals.push(callId)
    run.permissions.approve({ callId, approvalId, decision: callId === 'yes' ? { duration: 'run', range: 'resource' } : 'deny' })
  }, { actor: '向导', actorId: 'guide', direct: true, autoApproveAllTools: false, connection: '测试', connectionKey: 'test' })
  const tools = run.tools().map(t => ({ ...t, parameters: turnParameters(t.parameters) }))
  async function call(id: string, name: string, args: AgentToolCall['arguments']) {
    await run.event({ type: 'tool_execution_start', toolName: name, toolCallId: id, args })
    const { result } = await runToolCall({ type: 'toolCall', id, name, arguments: args },
      { tools, context: { messages: [] }, assistantMessage: assistant(), beforeToolCall: run.beforeToolCall, signal: new AbortController().signal })
    return JSON.stringify(result.content)
  }
  expect(await call('deny', read, { target })).not.toContain('仅批准后读取')
  expect(historyReader).not.toHaveBeenCalled()
  settings.targets = (_scope, id) => [{ id: id === '主会话' ? target : id, label: '主会话' }]
  expect(await call('yes', read, { target: '主会话' })).toContain('仅批准后读取')
  expect(await call('same', read, { target, limit: 1 })).toContain('仅批准后读取')
  await call('another', read, { target: randomUUID() })
  await call('member', read, { target, memberId: randomUUID() })
  await call('search', search, { target, query: '批准' })
  await call('list', inspect, { target, mode: 'list' })
  await call('settings', 'inspect_app_settings', { target, scope: 'session', path: ['context'], mode: 'list' })
  expect(approvals).toEqual(['deny', 'yes', 'another', 'member', 'search', 'list', 'settings'])
  expect(historyReader).toHaveBeenCalledTimes(2)
})

it('历史请求按来源切片，不返回图片、相邻内容或未映射的原始请求。只查命中时不读出正文', async () => {
  const { db, target, query, service, session, waitRun } = await fixture()
  const run = await service.command({ type: 'send', sessionId: target, version: session().version, text: '发出的原文' })
  if (run.kind !== 'run') throw new Error('未启动运行')
  await waitRun(run.id)
  const now = session()
  await service.command({ type: 'message.save', sessionId: target, version: now.version, messageId: now.messages[0].id, role: 'user', text: '新正文', enabled: true })
  const payload = JSON.stringify({ messages: [{ role: 'user', content: '不返回发出的原文' }], image: '图片数据' })
  const sources = [{ kind: 'history', title: '问题', origin: '会话', locations: [{ path: ['messages', 0, 'content'], range: { start: 3, end: 8 } }, { path: ['image'] }] },
    { kind: 'system', title: '世界书 · 灯', origin: '默认', activation: '世界书 · 第 1 条消息命中「灯」', locations: [] }]
  const snapshot = db.prepare('INSERT INTO request_snapshots (run_id, sequence, payload_json, sources_json) VALUES (?, ?, ?, ?)')
  snapshot.run(run.id, 1, payload, JSON.stringify(sources))
  snapshot.run(run.id, 2, payload, null)
  expect((await query(read)).messages[0].text).toBe('新正文')
  const index = await query(inspect, { mode: 'list' })
  expect(index.runs).toMatchObject([{ runId: run.id, sequences: [1, 2] }])
  expect(JSON.stringify(index)).not.toContain('默认回答')
  const args = { mode: 'request', runId: run.id, sequence: 1 }
  const request = await query(inspect, args)
  expect(request.sources[0]).toMatchObject({ text: '发出的原文', role: 'user', located: true })
  expect(JSON.stringify(request)).not.toMatch(/不返回|图片数据|新正文/)
  const hits = await query(inspect, { ...args, mode: 'worldBooks' })
  expect(hits.sources).toMatchObject([{ activation: sources[1].activation, located: false }])
  expect(JSON.stringify(hits)).not.toContain('发出的原文')
  expect(await query(inspect, { ...args, sequence: 2 })).toMatchObject({ available: false })
  await expect(query(inspect, { ...args, mode: 'list' })).rejects.toMatchObject({ code: 'invalid_arguments' })
  const other = await service.command({ type: 'session.create', entityId: now.entityId })
  if (other.kind !== 'session') throw new Error('未创建会话')
  await expect(query(inspect, { ...args, target: other.id })).rejects.toMatchObject({ code: 'unavailable' })
})

it('多人消息、搜索及工具调用限定成员，在本场不能换视角。列调用不带结果，查询详情不执行工具', async () => {
  const { target, query, service, sharedId, session, planToolThenAnswer, waitRun } = await fixture()
  const owner = session().entityId
  planToolThenAnswer([{ id: 'notes', args: { operation: 'read', book: sharedId, key: 'pref' } }], '已读取')
  const run = await service.command({ type: 'send', sessionId: target, version: session().version, text: '读偏好' })
  if (run.kind !== 'run') throw new Error('未启动运行')
  await waitRun(run.id)
  const peer = await service.command({ type: 'entity.create', name: '新成员', presetId: null })
  if (peer.kind !== 'entity') throw new Error('未创建成员')
  await service.command({ type: 'session.members', sessionId: target, version: session().version, memberIds: [owner, peer.id], history: 'present' })
  await expect(query(read)).rejects.toThrow('memberId')
  expect((await query(read, { memberId: peer.id })).messages).toEqual([])
  expect((await query(search, { memberId: peer.id, query: '偏好' })).matches).toEqual([])
  expect((await query(inspect, { memberId: peer.id, mode: 'list' })).runs).toEqual([])
  expect(session().entityId).toBe(peer.id)
  expect(() => service.query.historyReader(target, target, owner)).toThrow('发言者')
  const args = { mode: 'tools', runId: run.id, memberId: owner }
  const calls = await query(inspect, args)
  expect(calls.calls).toMatchObject([{ callId: 'notes', name: 'memory', status: 'succeeded' }])
  expect(JSON.stringify(calls)).not.toContain('初始偏好')
  expect(await query(inspect, { ...args, callId: 'notes' })).toMatchObject({ args: { key: 'pref' }, result: expect.stringContaining('初始偏好') })
  await expect(query(inspect, { ...args, memberId: peer.id, callId: 'notes' })).rejects.toMatchObject({ code: 'target_not_found' })
})
