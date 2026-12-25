import type { ToolCall } from '@earendil-works/pi-ai'
import { expect, it } from 'vitest'
import { createHarness } from '../../test-fixtures/chat-service'

async function setup() {
  const harness = await createHarness()
  const { service, sessionId, planToolThenAnswer, waitRun } = harness
  async function run(...args: ToolCall['arguments'][]) {
    planToolThenAnswer(args.map((args, index) => ({ id: `memory-${index}`, args })), '已核对')
    const { session } = await service.load(sessionId)
    const started = await service.command({ type: 'send', sessionId, version: session!.version, text: '核对记忆' })
    if (started.kind !== 'run') throw new Error('未启动')
    const state = await waitRun(started.id, sessionId, 'resource')
    return { ...state, calls: state.toolCalls.filter(call => call.runId === started.id) }
  }
  return { ...harness, run }
}

it('空本明确告知无需猜 key。只读目录可看到同轮新增的启用条目，但不返回正文', async () => {
  const { service, sessionId, localId: book, run } = await setup()
  const state = await service.load(sessionId)
  await service.command({ type: 'memory.save', sessionId, version: state.session!.version, instanceId: book, revision: 1, create: true,
    entry: { key: 'hidden', title: '已封存', summary: '不展示', content: '旧档案', mode: 'pinned', enabled: false } })
  const start = await service.load(sessionId)
  expect(start.tools.find(tool => tool.name === 'memory')?.description).toContain('本轮开始时为空')
  const directory = { operation: 'read', book }
  const { calls } = await run(directory,
    { operation: 'upsert', book, key: '复核约定', title: '复核约定', content: '账本原文', summary: '改期归档', mode: 'on-demand' },
    { operation: 'upsert', book, key: 'now', content: '当前余额' }, directory,
    { operation: 'read', book, key: '复核约定' }, { operation: 'read', key: 'pref' })
  expect(calls[0]).toMatchObject({ status: 'succeeded', result: expect.stringContaining('暂无启用条目') })
  expect(calls[3].authorization?.source).toBe('reused')
  expect(calls[4].authorization?.source).toBe('granted')
  const directoryText = JSON.parse(calls[3].result).content[0].text
  expect(directoryText).toContain('"key":"复核约定"')
  expect(directoryText).toContain('"summary":"改期归档"')
  expect(calls[3].result).toContain('常驻')
  expect(calls[3].result).toContain('按需')
  expect(calls[3].result).not.toMatch(/hidden|已封存|不展示|账本原文|当前余额/)
  expect(calls[4].result).toContain('账本原文')
  expect(calls[5].result).toContain('初始偏好')
})

it('会话关闭记忆工具或本次禁用工具时，按需目录保留摘要但不提示调用工具', async () => {
  const { service, sessionId, localId, waitRun } = await createHarness()
  const { session } = await service.load(sessionId)
  await service.command({ type: 'memory.save', sessionId, version: session!.version, instanceId: localId, revision: 1, create: true,
    entry: { key: 'station', title: '车站', content: '十点集合', summary: '集合时间', mode: 'on-demand', enabled: true } })
  const started = await service.command({ type: 'send', sessionId, version: (await service.load(sessionId)).session!.version, text: '确认约定' })
  if (started.kind !== 'run') throw new Error('未启动')
  const state = await waitRun(started.id)
  const query = { type: 'regenerate' as const, sessionId, messageId: state.session!.messages.at(-1)!.id, version: state.session!.version }
  const once = await service.previewInput({ ...query, allowTools: false })
  await service.command({ type: 'tool.state', sessionId, version: query.version, key: state.tools.find(t => t.name === 'memory')!.key, enabled: false })
  const disabled = await service.previewInput({ ...query, version: (await service.load(sessionId)).session!.version })
  for (const preview of [once, disabled]) {
    if (!preview.ok) throw new Error(preview.error)
    const text = preview.messages.map(m => m.content).join('\n')
    expect(text).toContain('集合时间')
    expect(text).not.toMatch(/十点集合|memory/)
    expect(preview.sources.some(s => s.toolDefinition)).toBe(false)
  }
})

it('单独排除记忆注入后，工具不再声称常驻正文已提供，仍能按 key 读取', async () => {
  const { service, sessionId, sharedId, run } = await setup()
  const { session } = await service.load(sessionId)
  const entry = session!.context.entries.find(e => e.source.kind === 'module' && e.source.instanceId === sharedId)!
  await service.command({ type: 'entry.state', sessionId, version: session!.version, entryId: entry.id, enabled: false })
  const preview = await service.previewInput({ type: 'send', sessionId, version: (await service.load(sessionId)).session!.version, text: '核对偏好' })
  if (!preview.ok) throw new Error(preview.error)
  expect(preview.messages.map(m => m.content).join('\n')).not.toContain('初始偏好')
  const definition = preview.sources.find(s => s.toolDefinition)!.content
  expect(definition).toContain('实体记忆本')
  expect(definition).not.toContain('常驻笔记已含正文')
  const { calls } = await run({ operation: 'read', book: sharedId, key: 'pref' })
  expect(calls[0].result).toContain('初始偏好')
})

it('实体本可常驻，追加和精确替换保留其余正文。仅改为按需后新会话只见摘要，删除回复可还原', async () => {
  const { service, sessionId, sharedId: book, run } = await setup()
  const write = { operation: 'upsert', book, key: 'ledger' }
  const first = await run({ ...write, title: '私账', mode: 'pinned', content: '余额：0 EP', summary: '初始余额' })
  const saved = first.memoryBooks.find(b => b.instanceId === book)!.entries.at(-1)!
  expect(saved).toMatchObject({ mode: 'pinned', content: '余额：0 EP' })
  const other = await service.command({ type: 'session.create', entityId: first.session!.entityId })
  if (other.kind !== 'session') throw new Error('未创建会话')
  const preview = async () => {
    const next = await service.previewInput({ type: 'generate', sessionId: other.id, version: (await service.load(other.id)).session!.version })
    if (!next.ok) throw new Error(next.error)
    return JSON.stringify(next.messages)
  }
  expect(await preview()).toContain('余额：0 EP')
  const updated = await run({ ...write, append: '\n保留这行' }, { ...write, oldText: '0 EP', newText: '10 EP', summary: '更新余额' }, { ...write, mode: 'on-demand' })
  expect(updated.memoryBooks.find(b => b.instanceId === book)!.entries.at(-1)).toEqual({ ...saved, content: '余额：10 EP\n保留这行', mode: 'on-demand', summary: '更新余额' })
  const directory = await preview()
  expect(directory).toContain('更新余额')
  expect(directory).not.toContain('保留这行')
  await service.command({ type: 'message.delete', sessionId, version: updated.session!.version, messageId: updated.session!.messages.at(-1)!.id })
  expect((await service.load(sessionId)).memoryBooks.find(b => b.instanceId === book)!.entries.at(-1)).toEqual(saved)
})

it('局部修改不猜测目标，不截断超长正文，失败不改变条目、摘要和修订号', async () => {
  const { localId: book, run } = await setup()
  const write = { operation: 'upsert', book, key: 'log' }
  const first = await run({ ...write, content: '三个aaa' })
  const updated = await run({ ...write, append: 'x', key: 'missing' }, { ...write, mode: 'pinned', key: 'missing' },
    { ...write, oldText: 'aa', newText: 'b', summary: '不应写入' }, { ...write, oldText: 'zzz', newText: 'y' },
    { ...write, append: 'x'.repeat(65536) }, { ...write, content: '覆盖', append: '冲突' }, { ...write, oldText: '三个' })
  expect(updated.calls.map(call => call.status)).toEqual(['failed', 'failed', 'failed', 'failed', 'failed', 'denied', 'denied'])
  expect(updated.memoryBooks).toEqual(first.memoryBooks)
})

it('关闭按需读取后，不能查目录、匹配私藏正文或将其转为常驻。会话只读也禁止追加', async () => {
  const { service, sessionId, sharedId: book, run } = await setup()
  const write = { operation: 'upsert', book, key: 'log' }
  const first = await run({ ...write, content: '不公开的明细' })
  const entity = first.currentEntity!
  const instances = entity.instances.map(i => i.instanceId === book ? { ...i, config: { ...i.config, read: false } } : i)
  await service.command({ type: 'entity.save', ...entity, instances, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const blocked = await run({ operation: 'read', book }, { ...write, mode: 'pinned' }, { ...write, oldText: '明细', newText: '账目' })
  expect(blocked.calls.map(c => c.status)).toEqual(['denied', 'failed', 'failed'])
  expect(blocked.memoryBooks).toEqual(first.memoryBooks)
  await service.command({ type: 'memory.read-only', sessionId, version: blocked.session!.version, instanceId: book, readOnly: true })
  const readOnly = await run({ ...write, append: '不得追加' })
  expect(readOnly.calls[0].status).toBe('denied')
  expect(readOnly.memoryBooks).toEqual(first.memoryBooks)
})
