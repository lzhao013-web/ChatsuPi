import { inspectChat } from '../tests/fixtures/inspect-chat.ts'
import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { configureGlobalModel } from './live-global-model.mjs'

const [baseUrl, modelId, ...flags] = process.argv.slice(2)
if (!baseUrl || !modelId) throw new Error('用法：node scripts/test-live-chat.mjs <baseUrl> <modelId> [--allow-http] [--no-auth]')
const noAuth = flags.includes('--no-auth')
const key = process.env.CHATSUPI_SMOKE_API_KEY
if (!noAuth && !key) throw new Error('请显式选择 --no-auth 或配置 CHATSUPI_SMOKE_API_KEY')
const profile = await mkdtemp(join(tmpdir(), 'chatsupi-live-chat-'))
const launch = () => electron.launch({ args: [resolve('apps/desktop')], env: { ...process.env, CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: process.env.CHATSUPI_TEST_BACKGROUND ?? '1' } })
let app = await launch()
try {
  let page = await app.firstWindow()
  await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).waitFor()
  const command = (command) => page.evaluate((command) => globalThis.chatsupiChat.command(command), command)
  const load = (id = null) => inspectChat(page, id)
  await configureGlobalModel(command, load, {
    provider: { kind: 'openai-compatible', baseUrl, modelId, authMode: noAuth ? 'none' : 'api-key', allowInsecureHttp: flags.includes('--allow-http') },
    maxTokens: 512, temperature: null,
  }, noAuth ? undefined : key)
  const entityId = (await command({ type: 'entity.create', presetId: 'assistant', name: '真实接入验收助手' })).id
  const entity = (await load()).entities.find((item) => item.id === entityId)
  entity.instances[0].config.text = '你是验收助手，只用简短中文回答，不调用工具。'
  entity.instances[1].config.text = '资料 A：项目名是青禾。'
  entity.instances.push({ instanceId: randomUUID(), moduleId: 'text-reference', name: '代号资料', configVersion: 1, enabled: true, config: { text: '资料 B：代号是杉木。' } })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const id = (await command({ type: 'session.create', entityId, title: '真实多模块验收' })).id
  const send = async (text) => {
    const session = (await load(id)).session
    const result = await command({ type: 'send', sessionId: id, version: session.version, text })
    await expect.poll(async () => (await load(id)).runs.find((run) => run.id === result.id)?.status, { timeout: 90_000, intervals: [100, 250, 500] }).not.toBe('running')
    const run = (await load(id)).runs.find((run) => run.id === result.id)
    assert.equal(run.status, 'succeeded')
    console.log(JSON.stringify({ stage: text, status: run.status, text: run.text }))
    return run
  }
  const first = await send('资料中的项目名和代号各是什么？')
  let current = (await load(id)).session
  const reply = current.messages.find((message) => message.author === 'model')
  await command({ type: 'message.save', sessionId: id, version: current.version, messageId: reply.id, text: '已人工改写：后续按最新资料回答。', role: 'assistant', enabled: true })
  current = (await load(id)).session
  const reference = current.context.entries.find((entry) => entry.source.kind === 'module' && entry.source.instanceId === entity.instances[1].instanceId)
  await command({ type: 'entry.save', sessionId: id, version: current.version, entryId: reference.id, override: '资料 A：项目名是夏川。', enabled: true, mode: reference.mode })
  current = (await load(id)).session
  await command({ type: 'module.state', sessionId: id, version: current.version, instanceId: entity.instances[0].instanceId, state: 'disabled' })
  current = (await load(id)).session
  await command({ type: 'message.save', sessionId: id, version: current.version, messageId: current.messages[0].id, text: current.messages[0].text, role: 'user', enabled: false })
  const second = await send('根据最新资料，项目名和代号各是什么？')
  const firstWire = first.requests[0].payloadJson, secondWire = second.requests[0].payloadJson
  assert(firstWire.includes('青禾') && firstWire.includes('杉木') && firstWire.includes('你是验收助手'))
  assert(secondWire.includes('夏川') && secondWire.includes('杉木') && secondWire.includes('已人工改写'))
  assert(!secondWire.includes('青禾') && !secondWire.includes('你是验收助手'))
  assert.equal((secondWire.match(/根据最新资料/g) ?? []).length, 1)
  assert.deepEqual((await load(id)).runs.find((run) => run.id === first.id), first)
  await app.close(); app = await launch(); page = await app.firstWindow()
  await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).waitFor()
  const restored = await load(id)
  assert.deepEqual(restored.runs.find((run) => run.id === first.id), first)
  assert.equal(restored.session.context.entries.find((entry) => entry.id === reference.id).override, '资料 A：项目名是夏川。')
  await mkdir('doc/verification', { recursive: true })
  await writeFile('doc/verification/live-assistant.json', JSON.stringify({ date: new Date().toISOString(), baseUrl, modelId, noAuth,
    assertions: ['一份指令与两份资料共同发送', '独立覆盖只修改资料 A', '关闭指令不补回', '人工编辑的助手正文进入下一次请求', '排除的历史不发送', '新用户输入只有一份', '旧请求不随编辑改变', '重启保留覆盖与快照'],
    runs: [first, second].map((run) => ({ status: run.status, text: run.text, actualRequest: JSON.parse(run.requests[0].payloadJson), logicalSources: JSON.parse(run.inputJson).compiled.items })),
  }, null, 2))
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
