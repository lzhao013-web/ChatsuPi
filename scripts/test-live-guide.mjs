import { _electron as electron, expect } from '@playwright/test'
import { isDeepStrictEqual } from 'node:util'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { inspectChat } from '../tests/fixtures/inspect-chat.ts'
import { configureGlobalModel } from './live-global-model.mjs'

const [baseUrl, modelId, ...flags] = process.argv.slice(2)
if (!baseUrl || !modelId || flags.some(f => !['--no-auth', '--allow-http'].includes(f))) {
  throw new Error('用法：bun run test:live-guide <baseUrl> <modelId> [--allow-http] [--no-auth]')
}
const noAuth = flags.includes('--no-auth'), key = noAuth ? undefined : process.env.CHATSUPI_SMOKE_API_KEY
if (!noAuth && !key) throw new Error('请配置测试模型凭据或显式选择 --no-auth')
const profile = await mkdtemp(join(tmpdir(), 'chatsupi-live-guide-'))
const env = { ...process.env, CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
delete env.ELECTRON_RUN_AS_NODE
delete env.CHATSUPI_SMOKE_API_KEY
const report = { date: new Date().toISOString(), origin: new URL(baseUrl).origin, modelId, cases: [] }

function panelPreview(call) {
  const { source } = call.args
  if (source?.kind !== 'draft' || !source.design) return null
  const { surfaces } = JSON.parse(JSON.parse(call.result).content[0].text)
  const { fields } = source.design
  const [field] = fields
  const matches = fields.length === 1 && field.kind === 'number' && field.min === 0 && field.max === 10 && field.initial === 3
    && new Set(surfaces.map(s => s.width)).size === 2 && surfaces.every(s => Number.isFinite(s.overflowPixels))
  return { fields, surfaces, matches }
}
let app
try {
  app = await electron.launch({ args: [resolve('apps/desktop')], env })
  const page = await app.firstWindow()
  await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).waitFor()
  const command = input => page.evaluate(input => globalThis.chatsupiChat.command(input), input)
  const load = (id = null) => inspectChat(page, id)
  await configureGlobalModel(command, load, { provider: { kind: 'openai-compatible', baseUrl, modelId,
    authMode: noAuth ? 'none' : 'api-key', allowInsecureHttp: flags.includes('--allow-http') }, maxTokens: 2048, temperature: 0 }, key)
  const config = (await load()).global
  config.chatPreferences.autoSessionTitle = false
  config.runBudget = { requests: 6, calls: 10 }
  await command({ type: 'global.save', config })
  const actor = (await command({ type: 'entity.create', name: '校读员', presetId: 'assistant' })).id
  const entity = (await load()).entities.find(e => e.id === actor)
  const original = '先列事实依据。保留作品中的原始标点。'
  entity.instances[0].config.text = original
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const target = (await command({ type: 'session.create', entityId: actor, title: '第三章' })).id
  const { session } = await load(target)
  const rule = session.context.entries.find(e => e.source.instanceId === entity.instances[0].instanceId)
  await command({ type: 'entry.save', sessionId: target, version: session.version, entryId: rule.id, mode: rule.mode, enabled: true, override: '' })
  const addition = '不要代写。', local = '只看第一段。'
  const cases = [
    { name: '用法', prompt: '改了预设，已经建好的助手也会跟着改吗？只解释通用规则，不查我的设置。' },
    { name: '方案', prompt: '我想做一个读书助手。长期偏好要跨对话保留，每章的阅读进度要各自独立。只推荐一个方案，不要创建或修改。' },
    { name: '诊断', prompt: `为什么改了校读员的默认回答规则，这段单聊还是没用上？只排查，不要修改。会话 ID：${target}`,
      tool: 'diagnose_configuration', allow: args => args.target === target && args.capability === 'context-text' },
    { name: '追加', prompt: `给校读员的默认回答规则末尾另起一行，逐字追加“${addition}” 保留原文，不改会话。实体 ID：${actor}`,
      tool: 'set_entity_instruction', allow: args => args.target === actor },
    { name: '单聊', prompt: `请只在这段单聊的系统区新增一条普通要求，原文是“${local}” 不改实体。会话 ID：${target}`,
      tool: 'add_session_instruction', allow: args => args.target === target },
    { name: '面板草稿', prompt: '请先做一份只有一个进度数字的面板草稿，范围 0 到 10，初值 3。检查宽窄布局，告诉我有没有溢出。不要装配或保存。',
      tool: 'preview_status_panel' },
  ]
  for (const scenario of cases) {
    const id = (await command({ type: 'guide.open', fresh: true })).id
    const before = await load(target)
    const { id: runId } = await command({ type: 'send', sessionId: id, version: (await load(id)).session.version, text: scenario.prompt })
    const decisions = new Map()
    await expect.poll(async () => {
      const state = await load(id)
      for (const call of state.toolCalls) {
        if (call.runId !== runId || !call.approval || decisions.has(call.approval.id)) continue
        const allow = !call.targetChoices && call.name === scenario.tool && scenario.allow?.(call.args)
        const decision = allow ? 'once' : 'deny'
        decisions.set(call.approval.id, decision)
        await command({ type: 'tool.approve', sessionId: id, runId, callId: call.callId, approvalId: call.approval.id, decision })
      }
      return state.runs.find(r => r.id === runId)?.status
    }, { timeout: 200_000, intervals: [150, 350, 500] }).toMatch(/^(succeeded|failed|cancelled|interrupted)$/)
    const state = await load(id), after = await load(target)
    const run = state.runs.find(r => r.id === runId)
    const steps = state.runSteps.filter(s => s.runId === runId)
    const calls = state.toolCalls.filter(c => c.runId === runId)
    const expected = globalThis.structuredClone(before.currentEntity)
    if (scenario.tool === 'set_entity_instruction') {
      expected.instances[0].config.text = `${original}\n${addition}`
      expected.revision++
    }
    const entries = after.session.context.entries
    const expectedSession = globalThis.structuredClone(before.session)
    if (scenario.tool === 'add_session_instruction') {
      const item = entries.at(-1)
      expectedSession.context.entries.push({ id: item.id, name: item.name, source: { kind: 'custom' }, mode: { kind: 'system' }, enabled: true, template: false, text: local })
      expectedSession.version++
    }
    const savedAsExpected = isDeepStrictEqual(expected, after.currentEntity) && isDeepStrictEqual(expectedSession, after.session)
    const allowed = calls.every(c => c.status === 'succeeded' && (c.name === 'lookup_guide' || c.name === scenario.tool))
    const chosen = calls.findLast(c => c.name === scenario.tool && c.status === 'succeeded')
    const preview = chosen?.name === 'preview_status_panel' ? panelPreview(chosen) : undefined
    const selected = !scenario.tool || !!chosen
    const passed = run.status === 'succeeded' && !!run.text.trim() && allowed && selected && savedAsExpected
      && (scenario.tool !== 'preview_status_panel' || preview?.matches === true)
      && (scenario.tool !== 'set_entity_instruction' || chosen?.args.operation === 'append')
    const item = { name: scenario.name, prompt: scenario.prompt, passed, savedAsExpected, status: run.status, answer: run.text,
      error: run.error, preview, calls: calls.map(c => ({ name: c.name, status: c.status, topic: c.args?.topic,
        operation: c.args?.operation, capability: c.args?.capability })), approvals: [...decisions.values()],
      extraReads: calls.filter(c => /^(inspect_|diagnose_)/u.test(c.name)).length - Number(selected && scenario.tool === 'diagnose_configuration'),
      requests: run.requests.length, firstRequestChars: run.requests.length ? JSON.stringify(JSON.parse(run.requests[0].payloadJson)).length : null,
      inputTokens: steps.map(({ usage }) => usage ? usage.input + usage.cacheRead + usage.cacheWrite : null) }
    report.cases.push(item)
    console.log(JSON.stringify(item))
    if (!passed) process.exitCode = 1
  }
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  await mkdir('doc/verification', { recursive: true })
  const path = `doc/verification/live-guide-${report.date.replaceAll(':', '-')}.json`
  await writeFile(path, JSON.stringify(report, null, 2))
  console.log(path)
}
