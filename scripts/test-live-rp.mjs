import { inspectChat } from '../tests/fixtures/inspect-chat.ts'
import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { configureGlobalModel } from './live-global-model.mjs'

const [baseUrl, modelId, ...flags] = process.argv.slice(2)
if (!baseUrl || !modelId) throw new Error('用法：node scripts/test-live-rp.mjs <baseUrl> <modelId> [--allow-http] [--no-auth]')
const noAuth = flags.includes('--no-auth'), key = process.env.CHATSUPI_SMOKE_API_KEY
if (!noAuth && !key) throw new Error('请显式选择 --no-auth 或配置 CHATSUPI_SMOKE_API_KEY')
const profile = await mkdtemp(join(tmpdir(), 'chatsupi-live-rp-'))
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
  const { global } = await load()
  const persona = { id: randomUUID(), name: '测试用户', description: '' }
  await command({ type: 'global.save', config: { ...global, personas: [persona], defaultUserPersonaId: persona.id } })
  const entityId = (await command({ type: 'entity.create', presetId: 'rp', name: '测试角色' })).id
  const entity = (await load()).entities.find((item) => item.id === entityId)
  Object.assign(entity.instances[0].config, { name: '测试角色', opening: '{{char}}：你好，{{user}}。' })
  entity.instances[2].config.text = '以 {{char}} 的身份与 {{user}} 对话。每次只用一句简短中文，包含对方称呼和资料中的集合地点，不调用工具。'
  entity.instances[3].config.text = '资料 A：集合地点是青石桥。'
  entity.instances.push({ instanceId: randomUUID(), moduleId: 'text-reference', name: '补充资料', configVersion: 1, enabled: true, config: { text: '资料 B：出发时记得带灯。此处的 {{char}} 是字面示例，不是需要替换的内容。' } })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const id = (await command({ type: 'session.create', entityId, title: '真实 RP 会话' })).id
  const edit = async (input) => command({ ...input, sessionId: id, version: (await load(id)).session.version })
  const initialized = await load(id), opening = initialized.session.messages[0]
  assert.equal(initialized.runs.length, 0)
  assert.equal(initialized.session.messages.length, 1)
  assert.equal(opening.author, 'initial'); assert.equal(opening.runId, null)
  assert.equal(opening.text, '测试角色：你好，测试用户。')
  await edit({ type: 'custom.create', name: '作者注释', text: '{{char}} 正在等待 {{user}}，请保持简短。', enabled: true, template: true,
    mode: { kind: 'history', position: { kind: 'anchor', messageId: opening.id, side: 'after' }, role: 'user' } })
  const run = async (intent) => {
    const result = await edit(intent)
    await expect.poll(async () => (await load(id)).runs.find((run) => run.id === result.id)?.status, { timeout: 90_000, intervals: [100, 250, 500] }).toBe('succeeded')
    const record = (await load(id)).runs.find((run) => run.id === result.id)
    assert.equal(record.requests.length, 1)
    console.log(JSON.stringify({ trigger: record.trigger, status: record.status, text: record.text }))
    return record
  }
  const first = await run({ type: 'generate' })
  const firstWire = JSON.parse(first.requests[0].payloadJson).messages
  assert(firstWire[0].content.includes('角色名称：测试角色') && firstWire[0].content.includes('用户称呼：测试用户'))
  assert(firstWire[0].content.includes('以 测试角色 的身份与 测试用户'))
  assert(firstWire.some((message) => message.content.includes('资料 A')) && firstWire.some((message) => message.content.includes('资料 B')))
  assert(firstWire.some((message) => message.content.includes('{{char}} 是字面示例')))
  assert.equal(firstWire.filter((message) => message.content === opening.text).length, 1)
  const firstCompiled = JSON.parse(first.inputJson).compiled
  assert.equal(firstCompiled.items.filter((item) => item.source.kind === 'module' && item.excluded === null).length, 5)
  const target = (await load(id)).session.messages.at(-1)
  await edit({ type: 'variable.save', instanceId: entity.instances[0].instanceId, name: 'char', value: '岚' })
  await edit({ type: 'variable.save', instanceId: entity.instances[1].instanceId, name: 'user', value: '小舟' })
  const personaEntry = (await load(id)).session.context.entries.find((entry) => entry.source.kind === 'module' && entry.source.instanceId === entity.instances[1].instanceId)
  await edit({ type: 'entry.save', entryId: personaEntry.id, enabled: true, override: '会话人设覆盖：{{user}} 是 {{char}} 的旅伴。', mode: personaEntry.mode })
  await edit({ type: 'message.save', messageId: target.id, text: 'PREVIOUS_MODEL_REPLY_MUST_NOT_SEND', role: 'assistant', enabled: false })
  const replaced = await run({ type: 'regenerate', messageId: target.id })
  const secondWire = JSON.parse(replaced.requests[0].payloadJson).messages
  assert(secondWire[0].content.includes('角色名称：岚') && secondWire[0].content.includes('会话人设覆盖：小舟 是 岚'))
  assert(secondWire.some((message) => message.content.includes('岚 正在等待 小舟')))
  assert(!JSON.stringify(secondWire).includes('PREVIOUS_MODEL_REPLY_MUST_NOT_SEND'))
  assert.deepEqual((await load(id)).session.messages[0], opening)
  assert.equal((await load(id)).session.messages.at(-1).id, target.id)
  assert.equal((await load(id)).session.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === target.id).enabled, false)
  const otherId = (await command({ type: 'session.create', entityId, title: '独立会话' })).id
  const other = await load(otherId)
  assert.equal(other.session.messages[0].text, opening.text)
  assert.equal(other.runs.length, 0)
  assert(other.preview.value.bindings.every((binding) => !binding.overridden))
  await edit({ type: 'entry.reset', entryId: personaEntry.id, field: 'content' })
  const sent = await run({ type: 'send', text: '请再确认在哪里见面。' })
  const thirdWire = JSON.parse(sent.requests[0].payloadJson).messages
  assert(thirdWire[0].content.includes('用户称呼：小舟'))
  assert(!thirdWire[0].content.includes('会话人设覆盖'))
  assert.equal((await load(id)).session.messages.filter((message) => message.author === 'user').length, 1)
  const current = (await load(id)).session, records = [first, replaced, sent]
  await app.close(); app = await launch(); page = await app.firstWindow()
  await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).waitFor()
  assert.deepEqual((await load(id)).session, current)
  for (const record of records) assert.deepEqual((await load(id)).runs.find((item) => item.id === record.id), record)
  await mkdir('doc/verification', { recursive: true })
  await writeFile('doc/verification/live-rp.json', JSON.stringify({ date: new Date().toISOString(), baseUrl, modelId, noAuth,
    assertions: ['开场白初始化没有模型运行并只写入一次', '四类模块及两份资料实际共同进入请求', '资料默认按字面使用', '会话名称和人设覆盖先于模板展开', '历史开场白不随改名重写', '带模板的固定位置注释保留位置', '重新生成排除目标并保留身份和参与状态', '其他会话不继承名称覆盖', '恢复正文不清名称绑定', '重启恢复消息与不可变快照'],
    opening, runs: records.map((record) => ({ trigger: record.trigger, status: record.status, text: record.text, result: record.result,
      actualRequest: JSON.parse(record.requests[0].payloadJson), compiled: JSON.parse(record.inputJson).compiled })),
  }, null, 2))
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
