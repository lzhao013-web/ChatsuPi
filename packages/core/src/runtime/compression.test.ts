import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createHarness } from '../../test-fixtures/chat-service'
import { assistant, responseStream } from '../../test-fixtures/pi'
import { chatCommandSchema, contextBudget, defaultCompression, type CompressionSettings } from '../contracts/chat'

const old = '早期线索：日落前去城堡见面。'.repeat(50)
async function conversation() {
  const h = await createHarness()
  const { sessionId, service } = h
  const load = async () => (await service.load(sessionId)).session!
  const target = async () => ({ sessionId, version: (await load()).version })
  const insert = async (...messages: string[]) => {
    for (const text of messages) await service.command({ type: 'message.insert', ...await target(), role: 'user', text })
  }
  const configure = async (mode: CompressionSettings['mode'], protectedIds: string[] = [], extra?: Partial<CompressionSettings>) => {
    await service.command(chatCommandSchema.parse({ type: 'compression.configure', ...await target(), settings: { ...defaultCompression, mode, keep: 1, ...extra }, protectedIds }))
  }
  const compress = async (archiveId?: string) => {
    const jobId = randomUUID(), at = await target()
    const result = await service.command({ type: 'compression.generate', ...at, jobId, archiveId })
    if (result.kind !== 'compression') throw new Error('未返回压缩预览')
    return { ...result, apply: (text = result.archive.text) => service.command({ type: 'compression.apply', ...at, jobId, text }) }
  }
  const preview = async (speakerId?: string) => {
    const result = await service.previewInput({ type: 'generate', ...await target(), speakerId })
    if (!result.ok) throw new Error(result.error)
    return JSON.stringify(result.messages)
  }
  const send = async (text: string) => {
    const run = await service.command({ type: 'send', ...await target(), text })
    if (run.kind !== 'run') throw new Error('未启动运行')
    return h.waitRun(run.id)
  }
  return { ...h, load, target, insert, configure, compress, preview, send }
}

it('预留按协议计算，未知窗口不显示伪余量，输入未到 90% 也能提示不足', () => {
  const model = { provider: { kind: 'anthropic' as const, modelId: 'claude' }, maxTokens: 32768, temperature: null }
  expect(contextBudget(model, null, 1000, true)).toBeNull()
  expect(contextBudget(model, 32000, null, true)).toBeNull()
  expect(contextBudget(model, 32000, 25600, false)).toMatchObject({ level: 'notice' })
  expect(contextBudget(model, 32000, 27200, true)).toEqual({ level: 'high', output: 4000, overhead: 960, remaining: -160 })
  expect(contextBudget({ ...model, maxTokens: 500 }, 32000, 27200, true)?.output).toBe(500)
  expect(contextBudget({ ...model, provider: { kind: 'google-gemini', modelId: 'gemini' } }, 32000, 32000, true)).toMatchObject({ output: 0, level: 'full' })
})

it('手动预览只发送可见旧文本，支持编辑、增量压缩、逐段恢复和失效保护', async () => {
  const { load, insert, configure, compress, preview, capturedInputs, target, service, setStream } = await conversation()
  await insert(old, '必须始终保留', '刚才的对话')
  const original = (await load()).messages
  await configure('manual', [original[1].id])
  setStream(() => responseStream(assistant('去城堡')))
  const draft = await compress()
  expect(draft.after).toBeLessThan(draft.before)
  expect(capturedInputs).toHaveLength(1)
  expect(capturedInputs[0]).toContain('早期线索')
  expect(capturedInputs[0]).not.toMatch(/始终保留|刚才的对话|初始偏好/)
  expect(await preview()).toContain(old)
  await draft.apply('改为日落去城堡')
  const input = await preview()
  expect(input).not.toContain(old)
  for (const text of ['改为日落去城堡', '必须始终保留', '刚才的对话', '初始偏好']) expect(input).toContain(text)
  expect((await load()).messages).toEqual(original)
  await insert('最后一条')
  const more = await compress()
  expect(capturedInputs[1]).toContain('刚才的对话')
  expect(capturedInputs[1]).not.toMatch(/城堡|早期线索|始终保留|最后一条/)
  await more.apply('新摘要')
  expect((await load()).context.compression?.archives).toHaveLength(2)
  await service.command({ type: 'compression.edit', ...await target(), archiveId: draft.archive.id, text: '编辑后的摘要' })
  expect(await preview()).toContain('编辑后的摘要')
  await service.command({ type: 'message.save', ...await target(), messageId: original[0].id, role: 'user', text: '修订过的原文', enabled: true })
  const changed = await preview()
  expect(changed).not.toContain('编辑后的摘要')
  expect(changed).toContain('修订过的原文')
  expect(changed).toContain('新摘要')
  await service.command({ type: 'compression.edit', ...await target(), archiveId: more.archive.id, text: null })
  expect(await preview()).toContain('刚才的对话')
})

it('重新生成摘要不提前覆盖旧版，保护原文后暂停整段，删除消息清理相应记录', async () => {
  const { load, insert, configure, compress, preview, target, service, capturedInputs } = await conversation()
  await insert(old, '保留原文'); await configure('manual')
  const original = await compress()
  await original.apply('旧版摘要')
  const redo = await compress(original.archive.id)
  expect(capturedInputs[1]).toContain(old)
  expect(await preview()).toContain('旧版摘要')
  await redo.apply('新版摘要')
  expect(await preview()).not.toContain('旧版摘要')
  const messageId = (await load()).messages[0].id
  await configure('manual', [], { keep: 2 })
  expect(await preview()).toContain(old)
  await configure('manual', [messageId])
  expect(await preview()).toContain(old)
  expect(await preview()).not.toContain('新版摘要')
  await expect(compress(redo.archive.id)).rejects.toThrow('保护')
  await service.command({ type: 'message.delete', ...await target(), messageId })
  expect((await load()).context.compression).toMatchObject({ protectedIds: [], archives: [] })
})

it('自动压缩只在已知窗口触发，预览不请求，主模型收到摘要和完整本次输入', async () => {
  const { service, load, insert, configure, capturedInputs, send, target, sessionId, setStream } = await conversation()
  await insert(old, '最近保留')
  await configure('auto')
  await send('未知窗口')
  expect(capturedInputs).toHaveLength(1)
  const config = (await service.load(null)).global
  config.models[0].capabilities = { contextWindow: 2048 }
  await service.command({ type: 'global.save', config })
  const text = '本次输入绝不压缩。'.repeat(250)
  const previewDraft = await service.query.previewDraft({ type: 'send', ...await target(), text })
  expect(previewDraft.budget?.level).toBe('full')
  const view = await service.previewInput({ type: 'send', ...await target(), text })
  expect(view).toMatchObject({ ok: true, automatic: true })
  expect(capturedInputs).toHaveLength(1)
  setStream(() => responseStream(assistant(capturedInputs.length === 2 ? '去城堡的约定' : '主模型回复')))
  const after = await send(text)
  expect(after.executions.at(-1)).toMatchObject({ status: 'succeeded', text: '主模型回复', processing: { inputChanged: true } })
  expect(capturedInputs).toHaveLength(3)
  expect(capturedInputs[1]).not.toContain('本次输入绝不压缩')
  expect(capturedInputs[2]).toContain(text)
  expect(capturedInputs[2]).toContain('去城堡的约定')
  expect(capturedInputs[2]).not.toContain('早期线索')
  const saved = await load()
  expect(saved.messages[0].text).toBe(old)
  expect(saved.context.compression?.archives[0]).toMatchObject({ automatic: true, text: '去城堡的约定' })
  const snapshot = service.query.historyInput(sessionId, after.executions.at(-1)!.id)
  await service.command({ type: 'compression.edit', ...await target(), archiveId: saved.context.compression!.archives[0].id, text: null })
  expect(service.query.historyInput(sessionId, after.executions.at(-1)!.id)).toBe(snapshot)
})

it('仅提醒和手动模式不额外请求，自动压缩不会用掉仅有的一次主模型预算', async () => {
  const { service, insert, configure, send, capturedInputs } = await conversation()
  const config = (await service.load(null)).global
  config.models[0].capabilities = { contextWindow: 512 }
  config.runBudget = { requests: 1 }
  await service.command({ type: 'global.save', config })
  await insert(old, '最近')
  for (const mode of ['notify', 'manual'] as const) {
    await configure(mode)
    const result = await send('按原文发送')
    expect(result.executions.at(-1)?.status).toBe('succeeded')
    expect(capturedInputs.at(-1)).toContain(old)
  }
  await configure('auto')
  const result = await send('尝试压缩')
  expect(result.executions.at(-1)?.error).toContain('运行预算只有一次模型请求')
  expect(capturedInputs).toHaveLength(2)
})

it('自动摘要失败不覆盖原文、不请求主模型，也不会自动重试', async () => {
  const { service, insert, configure, capturedInputs, send, setStream } = await conversation()
  await insert(old, '最近')
  const config = (await service.load(null)).global
  config.models[0].capabilities = { contextWindow: 512 }
  await service.command({ type: 'global.save', config })
  await configure('auto')
  setStream(() => responseStream({ ...assistant(''), stopReason: 'error', errorMessage: 'context_length_exceeded' }))
  const result = await send('继续')
  expect(capturedInputs).toHaveLength(1)
  expect(result.executions.at(-1)).toMatchObject({ status: 'failed', error: expect.stringContaining('历史压缩失败') })
  expect(result.session!.context.compression?.archives).toEqual([])
  expect(result.session!.messages.map(m => m.text)).toEqual([old, '最近', '继续'])
})

it('草稿不能跨版本应用，取消压缩不修改会话', async () => {
  const { insert, configure, compress, load, service, setStream, target } = await conversation()
  await insert(old, '最近'); await configure('manual')
  const proposal = await compress()
  await insert('又一条')
  expect(() => proposal.apply()).toThrow('会话已更新')
  const jobId = randomUUID(), before = await load()
  let start!: () => void, finish!: () => void
  const started = new Promise<void>(resolve => { start = resolve }), gate = new Promise<void>(resolve => { finish = resolve })
  setStream(async () => { start(); await gate; return responseStream(assistant('迟到的结果')) })
  const pending = service.command({ type: 'compression.generate', ...await target(), jobId })
  await started
  await service.command({ type: 'compression.cancel', jobId })
  finish()
  await expect(pending).rejects.toThrow('停止')
  expect(await load()).toEqual(before)
})

it('新成员只压缩在场时的有效历史，摘要不跨成员共享', async () => {
  const { service, target, load, sessionId, insert, configure, capturedInputs, preview, compress } = await conversation()
  await insert('不可见的旧秘密')
  const owner = (await load()).entityId
  const member = await service.command({ type: 'entity.create', name: '新成员', presetId: null })
  if (member.kind !== 'entity') throw new Error('未创建成员')
  await service.command({ type: 'session.members', ...await target(), memberIds: [owner, member.id], history: 'present' })
  await service.command({ type: 'session.speaker', ...await target(), speakerId: member.id })
  await insert(old, '共同话题')
  await configure('manual')
  const draft = await compress()
  expect(capturedInputs[0]).not.toContain('不可见的旧秘密')
  await draft.apply('新成员私有摘要')
  expect(await preview(member.id)).toContain('新成员私有摘要')
  expect(await preview(owner)).not.toContain('新成员私有摘要')
  expect((await service.load(sessionId)).session!.messages).toHaveLength(3)
})

it('可选的工具归档以完整批次为单位，恢复后重新参与，原始结果不发给摘要模型', async () => {
  const { sharedId, insert, send, configure, compress, preview, capturedInputs, service, target, planToolThenAnswer } = await conversation()
  planToolThenAnswer([{ id: 'note-read', args: { operation: 'read', book: sharedId, key: 'pref' } }], '已记住')
  await send('读取偏好'); await insert('最新消息')
  await configure('manual', [], { archiveTools: true })
  expect(await preview()).toContain('note-read')
  const draft = await compress()
  expect(draft.archive.tools).toHaveLength(1)
  expect(capturedInputs.at(-1)).not.toContain('note-read')
  await draft.apply()
  expect(await preview()).not.toContain('note-read')
  await service.command({ type: 'compression.edit', ...await target(), archiveId: draft.archive.id, text: null })
  expect(await preview()).toContain('note-read')
})
