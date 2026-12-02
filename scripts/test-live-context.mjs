import { inspectChat } from '../tests/fixtures/inspect-chat.ts'
import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { configureGlobalModel } from './live-global-model.mjs'

const [baseUrl, modelId, ...flags] = process.argv.slice(2)
if (!baseUrl || !modelId) throw new Error('用法：node scripts/test-live-context.mjs <baseUrl> <modelId> [--allow-http] [--no-auth]')
const noAuth = flags.includes('--no-auth'), key = process.env.CHATSUPI_SMOKE_API_KEY
if (!noAuth && !key) throw new Error('请显式选择 --no-auth 或配置 CHATSUPI_SMOKE_API_KEY')
const profile = await mkdtemp(join(tmpdir(), 'chatsupi-live-context-'))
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
  const entityId = (await command({ type: 'entity.create', presetId: 'assistant', name: '上下文位置真实验收' })).id
  const entity = (await load()).entities.find((item) => item.id === entityId)
  entity.instances[0].config.text = '根据最新作者注释中的代号简短回答，不调用工具。'
  entity.instances[1].config.text = '本次测试内容为合成验收资料。'
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const id = (await command({ type: 'session.create', entityId, title: '锚点与深度验收' })).id
  const edit = async (input) => command({ ...input, sessionId: id, version: (await load(id)).session.version })
  for (const [role, text] of [['user', '第一条：我们正在进行位置验收。'], ['assistant', '第二条：已知悉验收安排。'], ['user', '第三条：请参考后面的作者注释。'], ['assistant', '第四条：我会按最新注释回答。']]) {
    await edit({ type: 'message.insert', role, text })
  }
  const initial = (await load(id)).session
  await edit({ type: 'custom.create', name: '会话表达规则', text: '只回答代号，不加解释。', enabled: true, mode: { kind: 'system' } })
  const ownSystem = (await load(id)).session.context.entries.find((entry) => entry.source.kind === 'custom')
  await edit({ type: 'entry.move', entryId: ownSystem.id, direction: 'up' })
  await edit({ type: 'custom.create', name: '作者注释', text: '本次验收代号是溪桥。', enabled: true, mode: { kind: 'history', position: { kind: 'anchor', messageId: initial.messages[3].id, side: 'before' }, role: 'user' } })
  const annotation = (await load(id)).session.context.entries.find((entry) => entry.source.kind === 'custom' && entry.name === '作者注释')
  await edit({ type: 'custom.create', name: '深度提醒', text: '按照最新作者注释回答。', enabled: true, mode: { kind: 'history', position: { kind: 'depth', depth: 1 }, role: 'user' } })
  const depth = (await load(id)).session.context.entries.find((entry) => entry.source.kind === 'custom' && entry.name === '深度提醒')
  const run = async (intent) => {
    const result = await edit(intent)
    await expect.poll(async () => (await load(id)).runs.find((run) => run.id === result.id)?.status, { timeout: 90_000, intervals: [100, 250, 500] }).toBe('succeeded')
    const record = (await load(id)).runs.find((run) => run.id === result.id)
    assert.equal(record.requests.length, 1)
    console.log(JSON.stringify({ trigger: record.trigger, status: record.status, text: record.text }))
    return record
  }
  const first = await run({ type: 'send', text: '请回答本次验收代号。' })
  const firstWire = JSON.parse(first.requests[0].payloadJson).messages
  assert.equal(firstWire[0].content, '只回答代号，不加解释。\n\n根据最新作者注释中的代号简短回答，不调用工具。')
  const index = firstWire.findIndex((message) => message.content.includes('本次验收代号是溪桥'))
  assert.equal(firstWire[index - 1].content, initial.messages[2].text)
  assert.equal(firstWire[index + 1].content, initial.messages[3].text)
  assert.equal(firstWire[index].role, 'user')
  assert(!firstWire[0].content.includes('溪桥'))
  assert(firstWire.at(-2).content.includes('[历史内注入：深度提醒]'))
  const target = (await load(id)).session.messages.at(-1)
  await edit({ type: 'message.save', messageId: initial.messages[3].id, text: initial.messages[3].text, role: 'assistant', enabled: false })
  await edit({ type: 'custom.save', entryId: annotation.id, name: annotation.name, text: '本次验收代号是江榆。', enabled: true, mode: annotation.mode })
  await edit({ type: 'custom.create', name: '目标之后', text: '这是固定目标之后的位置标记。', enabled: true, mode: { kind: 'history', position: { kind: 'anchor', messageId: target.id, side: 'after' }, role: 'user' } })
  const replaced = await run({ type: 'regenerate', messageId: target.id })
  const replacedWire = JSON.parse(replaced.requests[0].payloadJson).messages
  assert(!JSON.stringify(replacedWire).includes(initial.messages[3].text))
  assert(!JSON.stringify(replacedWire).includes('溪桥'))
  assert(replacedWire.at(-1).content.includes('固定目标之后的位置标记'))
  const compiled = JSON.parse(replaced.inputJson).compiled
  assert.equal(compiled.items.find((item) => item.entryId === depth.id).position.effectiveCount, 4)
  assert.equal(compiled.items.find((item) => item.entryId === annotation.id).position.boundary, 3)
  assert.equal((await load(id)).session.messages.at(-1).id, target.id)
  await edit({ type: 'custom.save', entryId: annotation.id, name: annotation.name, text: '本次验收代号是江榆。', enabled: true, mode: { kind: 'system' } })
  const moved = await run({ type: 'generate' })
  const movedWire = JSON.parse(moved.requests[0].payloadJson).messages
  assert(movedWire[0].content.includes('本次验收代号是江榆。'))
  assert(!JSON.stringify(movedWire.slice(1)).includes('[历史内注入：作者注释]'))
  const current = (await load(id)).session
  const records = [first, replaced, moved]
  await app.close(); app = await launch(); page = await app.firstWindow()
  await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).waitFor()
  assert.deepEqual((await load(id)).session, current)
  for (const record of records) assert.deepEqual((await load(id)).runs.find((item) => item.id === record.id), record)
  await mkdir('doc/verification', { recursive: true })
  await writeFile('doc/verification/live-context.json', JSON.stringify({ date: new Date().toISOString(), baseUrl, modelId, noAuth,
    assertions: ['自定义与模块系统指令按指定顺序合并一次', '作者注释放在第三与第四条普通消息之间', '历史内注入不进入系统字段', '深度计入新发送消息并排除替换目标', '排除锚点正文不丢相对定位', '替换后目标身份与其固定锚点保留', '显式切换系统用途才移入系统区', '重启恢复条目与历史快照'],
    runs: records.map((record) => ({ trigger: record.trigger, status: record.status, text: record.text, result: record.result,
      actualRequest: JSON.parse(record.requests[0].payloadJson), compiled: JSON.parse(record.inputJson).compiled })),
  }, null, 2))
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
