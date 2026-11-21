import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import corePackage from '../packages/core/package.json' with { type: 'json' }

const [baseUrl, modelId, ...flags] = process.argv.slice(2)
if (!baseUrl || !modelId) throw new Error('用法：node scripts/test-live.mjs <baseUrl> <modelId> [--allow-http] [--no-auth]')
const noAuth = flags.includes('--no-auth')
const key = process.env.CHATSUPI_SMOKE_API_KEY
if (!noAuth && !key) throw new Error('请显式选择 --no-auth 或配置 CHATSUPI_SMOKE_API_KEY')
const profile = await mkdtemp(join(tmpdir(), 'chatsupi-live-'))
const app = await electron.launch({ args: [resolve('apps/desktop')], env: { ...process.env, CHATSUPI_USER_DATA: profile, CHATSUPI_ENABLE_PROBE: '1', CHATSUPI_TEST_BACKGROUND: process.env.CHATSUPI_TEST_BACKGROUND ?? '1' } })
const records = []
try {
  const page = await app.firstWindow()
  await page.waitForFunction(() => Boolean(globalThis.chatsupi))
  const base = {
    provider: { kind: 'openai-compatible', baseUrl, modelId, allowInsecureHttp: flags.includes('--allow-http'), authMode: noAuth ? 'none' : 'api-key' },
    systemEnabled: true, system: '你是验收助手。请用中文简短回答，不调用工具。',
    history: 'user', user: '只回复“验收通过”。', assistant: '验收通过。', annotation: '', maxTokens: 512,
  }
  const cases = [
    { name: 'user-ending', changes: {} },
    { name: 'assistant-ending', changes: { history: 'assistant', user: '说一句问候。', assistant: '你好。' } },
    { name: 'system-only', changes: { history: 'empty', system: '请直接用中文说一句问候，不调用工具。' } },
    { name: 'edited-history-and-injection', changes: { systemEnabled: false, user: '用户已编辑：请读出参考资料中的代号。', annotation: '代号是春山。', assistant: '不应发送的旧回复目标' } },
    { name: 'empty-context', changes: { history: 'empty', systemEnabled: false } },
  ]
  for (const scenario of cases) {
    const started = Date.now()
    const runId = await page.evaluate(async ({ config, apiKey }) => {
      await globalThis.chatsupi.save({ config, ...(apiKey ? { apiKey } : {}) })
      return (await globalThis.chatsupi.start()).runId
    }, { config: { ...base, ...scenario.changes }, apiKey: key })
    await expect.poll(() => page.evaluate(async (id) => (await globalThis.chatsupi.load()).records.find((record) => record.id === id)?.status, runId), { timeout: 90_000, intervals: [100, 250, 500] }).not.toBe('running')
    const record = await page.evaluate(async (id) => (await globalThis.chatsupi.load()).records.find((item) => item.id === id), runId)
    const payload = record.payloadJson ? JSON.parse(record.payloadJson) : null
    if (scenario.name === 'user-ending') assert.equal(record.status, 'succeeded')
    if (scenario.name === 'edited-history-and-injection') {
      const wire = JSON.stringify(payload)
      assert(!wire.includes('你是验收助手'))
      assert(!wire.includes('不应发送的旧回复目标'))
      assert.equal((wire.match(/用户已编辑/g) ?? []).length, 1)
      assert(wire.includes('春山'))
    }
    records.push({ case: scenario.name, status: record.status, text: record.text, error: record.error, durationMs: Date.now() - started, actualRequest: payload })
    console.log(JSON.stringify({ case: scenario.name, status: record.status, text: record.text.slice(0, 180), durationMs: Date.now() - started }))
  }
  await mkdir('doc/verification', { recursive: true })
  await writeFile('doc/verification/live-probe.json', JSON.stringify({ date: new Date().toISOString(), baseUrl, modelId, noAuth, executor: `pi-agent-core ${corePackage.dependencies['@earendil-works/pi-agent-core']} / runAgentLoop / empty prompts`, records }, null, 2))
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
