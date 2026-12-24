import { expect, it } from 'vitest'
import { createHarness } from '../../test-fixtures/chat-service'
import { memoizeTextCounts } from '../context/token-count'
import { defaultCompression } from '../contracts/chat'

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

it('工作区先返回聊天，正式预览等待同一批计数，后续读取直接带上用量', async () => {
  const ready = gate()
  let batches = 0
  const countTexts = memoizeTextCounts(async texts => {
    batches++
    await ready.promise
    return texts.map(text => text.length)
  })
  const { service, sessionId, events } = await createHarness(() => ({ countTexts }))
  const first = await service.query.workspace(sessionId, true)
  const pendingId = first.contextUsage?.pendingId
  expect(pendingId).toBeTruthy()
  expect(first.contextUsage?.estimatedInputTokens).toBeNull()
  const preview = service.previewInput({ sessionId, type: 'generate', version: first.session!.version })
  ready.resolve()
  const result = await preview
  if (!result.ok) throw new Error(result.error)
  const next = await service.query.workspace(sessionId, true)
  expect(next.contextUsage?.pendingId).toBeUndefined()
  expect(next.contextUsage?.estimatedInputTokens).toBe(result.total)
  expect(events).toContainEqual({ type: 'context.usage', sessionId, pendingId, estimate: { total: result.total, tokensBySource: next.contextUsage!.tokensBySource } })
  expect(batches).toBe(1)
})

it('正式预览在后台计数期间切换模型，不返回旧模型的预算', async () => {
  const started = gate(), ready = gate()
  const { service, sessionId } = await createHarness(() => ({ countTexts: async texts => {
    if (texts.includes('草稿')) { started.resolve(); await ready.promise }
    return texts.map(text => text.length)
  } }))
  const before = await service.load(sessionId)
  const preview = service.previewInput({ type: 'send', sessionId, version: before.session!.version, text: '草稿' })
  await started.promise
  before.global.models[0].modelId = 'updated'
  await service.command({ type: 'global.save', config: before.global })
  ready.resolve()
  expect(await preview).toMatchObject({ ok: false, error: expect.stringContaining('已更新') })
})

it('自动压缩等待分词期间仍占用会话，设置变更后不发送旧输入', async () => {
  const started = gate(), resume = gate()
  const { service, sessionId, capturedInputs } = await createHarness(() => ({ countTexts: async texts => {
    if (texts.includes('待发送')) { started.resolve(); await resume.promise }
    return texts.map(text => text.length)
  } }))
  const state = await service.load(sessionId)
  state.global.models[0].capabilities = { contextWindow: 4096 }
  await service.command({ type: 'global.save', config: state.global })
  await service.command({ type: 'compression.configure', sessionId, version: state.session!.version,
    settings: { ...defaultCompression, mode: 'auto' }, protectedIds: [] })
  const before = await service.load(sessionId)
  const target = { sessionId, version: before.session!.version }
  const running = service.command({ type: 'send', ...target, text: '待发送' })
  await started.promise
  try {
    await expect(async () => service.command({ type: 'generate', ...target })).rejects.toThrow('本会话已有活动发言')
    before.global.models[0].modelId = 'updated'
    await service.command({ type: 'global.save', config: before.global })
  } finally { resume.resolve() }
  await expect(running).rejects.toThrow('会话或设置已更新')
  expect(capturedInputs).toEqual([])
  expect((await service.load(sessionId)).session!.messages).toEqual([])
})
