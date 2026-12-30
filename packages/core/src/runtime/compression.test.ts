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
  const compress = async (archiveId?: string, throughMessageId?: string) => {
    const jobId = randomUUID(), at = await target()
    const result = await service.command(chatCommandSchema.parse({ type: 'compression.generate', ...at, jobId, archiveId, throughMessageId }))
    if (result.kind !== 'compression') throw new Error('未返回压缩预览')
    return { ...result, archive: result.archives[0], apply: (...texts: string[]) => service.command({ type: 'compression.apply', ...at, jobId, texts: texts.length ? texts : result.archives.map(a => a.text) }) }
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

it('无需先配置，低于目标时只整理最早一轮，预览不落盘', async () => {
  const { service, load, insert, target, compress, preview, capturedInputs } = await conversation()
  const config = (await service.load(null)).global
  config.models[0].capabilities = { contextWindow: 32000 }
  await service.command({ type: 'global.save', config })
  await insert('第一问')
  await service.command({ type: 'message.insert', ...await target(), role: 'assistant', text: old })
  await insert('第二问', ...Array.from({ length: 12 }, (_, i) => `最近 ${i}`))
  const draft = await compress()
  expect(capturedInputs[0]).toContain('第一问')
  expect(capturedInputs[0]).toContain('早期线索')
  expect(capturedInputs[0]).not.toContain('第二问')
  expect((await load()).context.compression).toBeUndefined()
  await draft.apply('约在城堡见面')
  expect(await preview()).toContain('第二问')
  expect((await load()).context.compression?.settings.mode).not.toBe('auto')
})

it('压缩到指定轮末，遇到受保护消息分开摘要并按原顺序一起应用', async () => {
  const { load, insert, configure, compress, preview, capturedInputs, service, target } = await conversation()
  await insert('起点', '原样保留', '后来')
  await service.command({ type: 'message.insert', ...await target(), role: 'assistant', text: '到这里' })
  await insert('下一轮', '最近')
  const messages = (await load()).messages
  await configure('notify', [messages[1].id])
  await expect(compress(undefined, messages[2].id)).rejects.toThrow('轮次末尾')
  const draft = await compress(undefined, messages[3].id)
  expect(capturedInputs).toHaveLength(2)
  expect(capturedInputs[0]).toContain('起点')
  expect(capturedInputs[0]).not.toMatch(/原样保留|后来/)
  expect(capturedInputs[1]).toContain('到这里')
  expect(capturedInputs[1]).toContain('后来')
  expect(capturedInputs[1]).not.toMatch(/起点|原样保留|下一轮|最近/)
  expect(() => draft.apply('前段', ' ')).toThrow('摘要不能为空')
  expect((await load()).context.compression?.archives).toHaveLength(0)
  await draft.apply('前段', '后段')
  expect(await preview()).toMatch(/前段.*原样保留.*后段.*下一轮/)
  await service.command({ type: 'compression.edit', ...await target(), archiveId: draft.archive.id, text: null })
  expect(await preview()).toMatch(/起点.*原样保留.*后段/)
})

it('保留范围落在回答中间时，问题也留在原文中', async () => {
  const { insert, service, target, configure, compress, capturedInputs } = await conversation()
  await insert(old, '新问题')
  await service.command({ type: 'message.insert', ...await target(), role: 'assistant', text: '新回答' })
  await configure('manual')
  await compress()
  expect(capturedInputs[0]).not.toMatch(/新问题|新回答/)
})

it('摘要模型放不下完整的一轮时，不提交超窗材料', async () => {
  const { insert, service, configure, compress, capturedInputs } = await conversation()
  const config = (await service.load(null)).global
  config.models[0].capabilities = { contextWindow: 512 }
  await service.command({ type: 'global.save', config })
  await insert(old, '最近')
  await configure('manual')
  await expect(compress()).rejects.toThrow('摘要模型窗口')
  expect(capturedInputs).toHaveLength(0)
})

it('跨段压缩先核对所有材料和请求预算，不会先花掉第一段的请求', async () => {
  const { service, load, insert, configure, compress, capturedInputs } = await conversation()
  await insert('第一段', '保留', old, '最近')
  const messages = (await load()).messages
  await configure('notify', [messages[1].id])
  const config = (await service.load(null)).global
  config.runBudget = { requests: 1 }
  await service.command({ type: 'global.save', config })
  await expect(compress(undefined, messages[2].id)).rejects.toThrow('超过运行预算')
  const updated = (await service.load(null)).global
  updated.runBudget = { requests: 2 }
  updated.models[0].capabilities = { contextWindow: 512 }
  await service.command({ type: 'global.save', config: updated })
  await expect(compress(undefined, messages[2].id)).rejects.toThrow('摘要模型窗口')
  expect(capturedInputs).toHaveLength(0)
})

it('推荐范围在摘要窗口内按整轮缩短，明确指定的范围不会被截断', async () => {
  const { service, load, insert, configure, compress, capturedInputs } = await conversation()
  await insert(old, '中段', old.repeat(2), '最近')
  const config = (await service.load(null)).global
  config.models[0].capabilities = { contextWindow: 1536 }
  await service.command({ type: 'global.save', config })
  await configure('manual')
  const messages = (await load()).messages
  await expect(compress(undefined, messages[2].id)).rejects.toThrow('摘要模型窗口')
  const draft = await compress()
  expect(draft.archive.messageIds).toEqual([messages[0].id, messages[1].id])
  expect(capturedInputs).toHaveLength(1)
})

it('自动压缩跳过孤立短消息，释放量够用就停在轮末', async () => {
  const { service, load, insert, configure, send, capturedInputs, setStream } = await conversation()
  await insert('好', '保留', old, '不用摘要的下一轮', '最近')
  const config = (await service.load(null)).global
  config.models[0].capabilities = { contextWindow: 2048 }
  await service.command({ type: 'global.save', config })
  const messages = (await load()).messages
  await configure('auto', [messages[1].id], { trigger: 65, target: 60 })
  setStream(() => responseStream(assistant('日落前见面')))
  await send('继续')
  expect(capturedInputs).toHaveLength(2)
  expect(capturedInputs[0]).toContain('早期线索')
  expect(capturedInputs[0]).not.toContain('不用摘要的下一轮')
  expect(capturedInputs[1]).toMatch(/好.*保留.*日落前见面.*不用摘要的下一轮.*最近.*继续/)
  expect((await load()).context.compression?.archives[0].messageIds).toEqual([messages[2].id])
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

it('自动摘要失败不覆盖原文、不请求主模型，支持一次性跳过本次压缩继续生成且不改动自动压缩设置', async () => {
  const { service, insert, configure, capturedInputs, send, setStream, target, waitRun, load } = await conversation()
  await insert(old, '最近')
  const config = (await service.load(null)).global
  config.models[0].capabilities = { contextWindow: 2048 }
  await service.command({ type: 'global.save', config })
  await configure('auto', [], { trigger: 50, target: 30 })
  setStream(() => responseStream({ ...assistant(''), stopReason: 'error', errorMessage: 'context_length_exceeded' }))
  const result = await send('继续')
  const failedRun = result.executions.at(-1)!
  expect(capturedInputs).toHaveLength(1)
  expect(failedRun).toMatchObject({ status: 'failed', error: expect.stringContaining('历史压缩失败'), processing: { recovery: 'compression' } })
  expect(result.generation.retry).toMatchObject({ runId: failedRun.id, compressionFailed: true })
  expect(result.session!.context.compression?.archives).toEqual([])
  expect(result.session!.messages.map(m => m.text)).toEqual([old, '最近', '继续'])

  // 预览跳过本次压缩时提示 automatic: false，重试跳过压缩后直达主模型且保持自动压缩开启。
  const skipPreview = await service.previewInput({ type: 'retry', ...await target(), runId: failedRun.id, skipAutoCompression: true })
  expect(skipPreview).toMatchObject({ ok: true, automatic: false })
  setStream(() => responseStream(assistant('跳过压缩后的回复')))
  const retryResult = await service.command({ type: 'retry', ...await target(), runId: failedRun.id, skipAutoCompression: true })
  if (retryResult.kind !== 'run') throw new Error('未启动跳过压缩的重试运行')
  const recovered = await waitRun(retryResult.id)
  expect(recovered.executions.at(-1)).toMatchObject({ status: 'succeeded', text: '跳过压缩后的回复' })
  expect(capturedInputs).toHaveLength(2)
  expect(capturedInputs[1]).toContain(old)
  expect((await load()).context.compression?.settings.mode).toBe('auto')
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

it('短会话也可独立清理当前输入的完整工具批次，重新打开后能恢复，参与开关和执行记录不变', async () => {
  const { sharedId, send, preview, capturedInputs, service, target, planToolThenAnswer, sessionId } = await conversation()
  for (const id of ['excluded', 'included']) {
    planToolThenAnswer([{ id, args: { operation: 'read', book: sharedId, key: 'pref' } }], '已记住')
    await send('读取偏好')
  }
  const [first, last] = (await service.load(sessionId)).toolGroups
  await service.command({ type: 'context.participation', ...await target(), groupIds: [first.id], messageIds: [], enabled: false })
  await service.command({ type: 'tool.group', ...await target(), groupId: last.id, beforeMessageId: null, enabled: true })
  const before = await service.load(sessionId), requests = capturedInputs.length
  expect(before.contextUsage!.toolGroupIds).toEqual([last.id])
  await service.command(chatCommandSchema.parse({ type: 'compression.cleanTools', ...await target(), groupIds: [last.id] }))
  const after = await service.load(sessionId)
  expect(after.contextUsage!.toolGroupIds).toEqual([])
  expect(after.contextUsage!.estimatedInputTokens).toBe(before.contextUsage!.estimatedInputTokens! - before.contextUsage!.tokensBySource[last.id])
  expect(after.toolGroups).toEqual(before.toolGroups)
  expect(after.toolCalls).toEqual(before.toolCalls)
  expect(after.session!.messages).toEqual(before.session!.messages)
  expect(await preview()).not.toContain('included')
  const archive = after.session!.context.compression!.archives[0]
  expect(archive).toMatchObject({ model: null, messageIds: [], tools: [{ id: last.id, anchor: null }] })
  await service.command({ type: 'compression.edit', ...await target(), archiveId: archive.id, text: null })
  expect(await preview()).toContain('included')
  expect((await service.load(sessionId)).contextUsage).toEqual(before.contextUsage)
  expect(capturedInputs).toHaveLength(requests)
})

it('自动优先清理能达到目标时不请求摘要模型，手动压缩只替换对话原文', async () => {
  const { sharedId, send, insert, configure, compress, preview, capturedInputs, service, planToolThenAnswer, sessionId, load } = await conversation()
  planToolThenAnswer([{ id: 'note-read', args: { operation: 'read', book: sharedId, key: 'pref' } }], '已记住')
  await send('读取偏好'); await insert('最新消息')
  await configure('auto', [], { archiveTools: true, trigger: 100, target: 99 })
  const draft = await compress()
  expect(draft.archive.tools).toEqual([])
  expect(capturedInputs.at(-1)).not.toContain('note-read')
  await draft.apply('已读取')
  expect(await preview()).toContain('note-read')
  const before = await service.load(sessionId), requests = capturedInputs.length
  const config = before.global
  config.models[0].capabilities = { contextWindow: before.contextUsage!.estimatedInputTokens! }
  config.runBudget = { requests: 1 }
  await service.command({ type: 'global.save', config })
  await send('继续')
  expect(capturedInputs).toHaveLength(requests + 1)
  expect(capturedInputs.at(-1)).not.toContain('note-read')
  expect(capturedInputs.at(-1)).toContain('已读取')
  expect((await load()).context.compression!.archives.at(-1)).toMatchObject({ automatic: true, model: null, messageIds: [] })
})

it.each([true, false])('自动清理开关为 %s，仍需摘要时按设置发送工具记录，清理和摘要可独立恢复', async archiveTools => {
  const { service, sharedId, planToolThenAnswer, send, insert, configure, load, capturedInputs, preview, target, setStream } = await conversation()
  planToolThenAnswer([{ id: 'retain-call', args: { operation: 'read', book: sharedId, key: 'pref' } }], '记住了')
  await send('读取偏好')
  await insert(old, '最近')
  const config = (await service.load(null)).global
  config.models[0].capabilities = { contextWindow: 2048 }
  await service.command({ type: 'global.save', config })
  await configure('auto', [], { archiveTools, trigger: 50, target: 20 })
  setStream(() => responseStream(assistant('去城堡')))
  await send('继续')
  const archives = (await load()).context.compression!.archives
  expect(archives).toHaveLength(archiveTools ? 2 : 1)
  expect(capturedInputs.at(-2)).not.toContain('retain-call')
  expect(capturedInputs.at(-1)?.includes('retain-call')).toBe(!archiveTools)
  expect((await preview()).includes('retain-call')).toBe(!archiveTools)
  expect(await preview()).not.toContain('早期线索')
  if (archiveTools) {
    await service.command({ type: 'compression.edit', ...await target(), archiveId: archives.find(a => !a.model)!.id, text: null })
    expect(await preview()).toContain('retain-call')
    expect(await preview()).not.toContain('早期线索')
  }
})

it('多段手动压缩时记录全部段数的消息统计与变更明细', async () => {
  const { service, insert, configure, load, setStream } = await conversation()
  await insert('第一段旧消息', '受保护的中间消息', '第二段旧消息', '最新保留消息')
  const session = await load()
  const protectedId = session.messages[1].id
  const throughMessageId = session.messages[2].id
  await configure('manual', [protectedId], { keep: 1 })
  let calls = 0
  setStream(() => responseStream(assistant(++calls === 1 ? '第一段摘要' : '第二段摘要')))
  const { planCompression } = await import('./compression')
  const { prepareRunInput } = await import('./run-input')
  const refreshed = await load()
  const loaded = await service.load(refreshed.id)
  const store = (service as unknown as { store: Parameters<typeof prepareRunInput>[0] }).store
  const registry = (service as unknown as { dependencies: { registry: Parameters<typeof prepareRunInput>[1]; prepare: Parameters<NonNullable<Awaited<ReturnType<typeof planCompression>>>['run']>[0]['prepare'] } }).dependencies
  const input = prepareRunInput(store, registry.registry, loaded.currentEntity!, refreshed, { type: 'generate' }, null)
  const compiled = await input.compile()
  if (!compiled.ok) throw new Error(compiled.error)
  const plan = await planCompression(refreshed, loaded.currentEntity!, input, compiled.value, { automatic: false, throughMessageId, verify: () => {} })
  expect(plan?.attempts).toHaveLength(2)
  const out = await plan!.run({
    prepare: registry.prepare, signal: new AbortController().signal, sessionId: refreshed.id,
    startedAt: performance.now(), usage: { requests: 0, calls: 0, milliseconds: 0 }, changed: () => {},
  })
  expect(out.archives).toHaveLength(2)
  expect(plan!.attempt.note).toBe(`分 2 段压缩 2 条消息，输入约 ${out.before} → ${out.after} Token`)
  expect(plan!.attempt.changes.map(c => ({ label: c.label, after: c.after }))).toEqual([
    { label: '历史压缩（第 1/2 段）', after: '第一段摘要' },
    { label: '历史压缩（第 2/2 段）', after: '第二段摘要' },
  ])
  expect(plan!.attempts[1].state).toBe('done')
  expect(plan!.attempts[1].note).toContain('第 2/2 段')
})
