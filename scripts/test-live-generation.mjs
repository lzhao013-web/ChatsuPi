import { inspectChat } from '../tests/fixtures/inspect-chat.ts'
import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { configureGlobalModel } from './live-global-model.mjs'

const [baseUrl, modelId, ...flags] = process.argv.slice(2)
if (!baseUrl || !modelId) throw new Error('用法：node scripts/test-live-generation.mjs <baseUrl> <modelId> [--allow-http] [--no-auth]。此用例要求模型拒绝只有系统指令的请求。')
const noAuth = flags.includes('--no-auth'), key = process.env.CHATSUPI_SMOKE_API_KEY
if (!noAuth && !key) throw new Error('请显式选择 --no-auth 或配置 CHATSUPI_SMOKE_API_KEY')
const profile = await mkdtemp(join(tmpdir(), 'chatsupi-live-generation-'))
const env = { ...process.env, CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: process.env.CHATSUPI_TEST_BACKGROUND ?? '1' }; delete env.ELECTRON_RUN_AS_NODE
const launch = () => electron.launch({ args: [resolve('apps/desktop')], env })
let app = await launch()
try {
  let page = await app.firstWindow()
  await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).waitFor()
  const command = (command) => page.evaluate((command) => globalThis.chatsupiChat.command(command), command)
  const load = (id = null) => inspectChat(page, id)
  await configureGlobalModel(command, load, {
    provider: { kind: 'openai-compatible', baseUrl, modelId, authMode: noAuth ? 'none' : 'api-key', allowInsecureHttp: flags.includes('--allow-http') }, maxTokens: 256, temperature: null,
  }, noAuth ? undefined : key)
  const entityId = (await command({ type: 'entity.create', presetId: 'assistant', name: '四入口真实验收' })).id
  const entity = (await load()).entities.find((item) => item.id === entityId)
  entity.instances[0].config.text = '你是验收助手。只用一句简短中文回答最新资料中的项目名，不调用工具。'
  entity.instances[1].config.text = '项目名是青禾。'
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const id = (await command({ type: 'session.create', entityId, title: '四入口验收' })).id
  const run = async (intent, expected = 'succeeded') => {
    const session = (await load(id)).session
    const result = await command({ ...intent, sessionId: id, version: session.version })
    await expect.poll(async () => (await load(id)).runs.find((run) => run.id === result.id)?.status, { timeout: 90_000, intervals: [100, 250, 500] }).toBe(expected)
    const record = (await load(id)).runs.find((run) => run.id === result.id)
    assert.equal(record.requests.length, 1)
    console.log(JSON.stringify({ trigger: record.trigger, result: record.result, status: record.status, text: record.text }))
    return record
  }
  const editMessage = async (messageId, text, role, enabled) => {
    const session = (await load(id)).session
    await command({ type: 'message.save', sessionId: id, version: session.version, messageId, text, role, enabled })
  }
  const editReference = async (override, enabled) => {
    const session = (await load(id)).session
    const entry = session.context.entries.find((entry) => entry.source.kind === 'module' && entry.source.instanceId === entity.instances[1].instanceId)
    await command({ type: 'entry.save', sessionId: id, version: session.version, entryId: entry.id, override, enabled, mode: entry.mode })
  }
  const sent = await run({ type: 'send', text: '资料中的项目名是什么？' })
  const firstSession = (await load(id)).session, user = firstSession.messages[0], firstReply = firstSession.messages[1]
  await editMessage(firstReply.id, '人工改写：请采用下一次更新的资料。', 'assistant', true)
  await editReference('项目名是夏川。', true)
  const generated = await run({ type: 'generate' })
  let current = (await load(id)).session
  assert.equal(current.messages.length, 3)
  assert.equal(current.messages.filter((message) => message.author === 'user').length, 1)
  assert(generated.requests[0].payloadJson.includes('夏川'))
  assert(generated.requests[0].payloadJson.includes('人工改写'))
  assert(!generated.requests[0].payloadJson.includes('青禾'))
  const target = current.messages.at(-1)
  await editMessage(target.id, '验收专用旧目标文本，不应进入替换请求。', 'assistant', true)
  const regenerated = await run({ type: 'regenerate', messageId: target.id })
  assert(!regenerated.requests[0].payloadJson.includes('验收专用旧目标文本'))
  current = (await load(id)).session
  assert.equal(current.messages.length, 3)
  assert.equal(current.messages.at(-1).id, target.id)
  await editReference('项目名是夏川。', false)
  await editMessage(user.id, user.text, 'user', false)
  await editMessage(firstReply.id, firstReply.text, 'assistant', false)
  const beforeFailure = (await load(id)).session
  const failed = await run({ type: 'regenerate', messageId: target.id }, 'failed')
  assert.deepEqual(JSON.parse(failed.requests[0].payloadJson).messages.map((message) => message.role), ['system'])
  assert.deepEqual((await load(id)).session, beforeFailure)
  await editMessage(user.id, '请根据最新资料回答项目名。', 'user', true)
  await editReference('项目名是云杉。', true)
  const retried = await run({ type: 'retry', runId: failed.id })
  assert.deepEqual(retried.result, { kind: 'replace', messageId: target.id })
  assert.equal(retried.retriedRunId, failed.id)
  const wire = retried.requests[0].payloadJson
  assert(wire.includes('云杉') && wire.includes('请根据最新资料回答项目名'))
  assert(!wire.includes('夏川') && !wire.includes('人工改写'))
  current = (await load(id)).session
  assert.equal(current.messages.length, 3)
  assert.equal(current.messages.filter((message) => message.author === 'user').length, 1)
  assert.equal(current.messages.at(-1).id, target.id)
  const records = [sent, generated, regenerated, failed, retried]
  for (const record of records) assert.deepEqual((await load(id)).runs.find((item) => item.id === record.id), record)
  await app.close(); app = await launch(); page = await app.firstWindow()
  await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).waitFor()
  assert.deepEqual((await load(id)).session, current)
  for (const record of records) assert.deepEqual((await load(id)).runs.find((item) => item.id === record.id), record)
  await mkdir('doc/verification', { recursive: true })
  await writeFile('doc/verification/live-generation.json', JSON.stringify({ date: new Date().toISOString(), baseUrl, modelId, noAuth,
    assertions: ['发送只增加一个用户消息', 'assistant 结尾直接生成采用最新资料和编辑历史', '重新生成排除目标正文并保留消息身份', '真实失败保留旧回复和上下文', '重试使用最新保存输入并继续替换同一目标', '旧运行和快照不变', '重启恢复结果及运行元数据'],
    runs: records.map((record) => ({ trigger: record.trigger, result: record.result, retriedRunId: record.retriedRunId, status: record.status, text: record.text,
      actualRequest: JSON.parse(record.requests[0].payloadJson), logicalSources: JSON.parse(record.inputJson).compiled.items })),
  }, null, 2))
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
