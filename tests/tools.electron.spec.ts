import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import type { ChatCommand, ChatState, Entity } from '@chatsupi/core/chat-contracts'

let profile: string, directory: string, app: ElectronApplication, page: Page, endpoint: string
let server: ReturnType<typeof createServer>, failure = false
let requests: { tools?: unknown[]; messages: { role: string; content: unknown }[] }[]
const packet = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: 'tools', object: 'chat.completion.chunk', created: 1, model: 'test-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }; delete env.ELECTRON_RUN_AS_NODE; delete env.CHATSUPI_ENABLE_PROBE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow(); await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
const load = (id: string | null = null): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), id)
async function edit(id: string, input: Record<string, unknown>) {
  const version = (await load(id)).session!.version
  return page.evaluate((input) => window.chatsupiChat.command(input as ChatCommand), { ...input, sessionId: id, version })
}
async function setup(presetId = 'assistant') {
  await command({ type: 'model.save', sessionId: null, version: null, settings: { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null } })
  const created = await command({ type: 'entity.create', presetId, name: '工具验收实体' }); if (created.kind !== 'entity') throw new Error('实体创建失败')
  const entity = (await load()).entities.find((item) => item.id === created.id)!
  entity.instances.push({ instanceId: randomUUID(), moduleId: 'file-tools', name: '测试文件工具', configVersion: 1, enabled: true, config: { directory, read: true, list: true, search: true } })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const session = await command({ type: 'session.create', entityId: entity.id, title: '工具验收会话' }); if (session.kind !== 'session') throw new Error('会话创建失败')
  return { id: session.id, entity }
}
async function waiting(id: string) {
  await expect.poll(async () => (await load(id)).toolCalls.find((call) => call.status === 'awaiting' && call.scope)?.callId).toBeTruthy()
  return (await load(id)).toolCalls.find((call) => call.status === 'awaiting' && call.scope)!
}
async function finish(id: string, runId: string) {
  await expect.poll(async () => (await load(id)).runs.find((run) => run.id === runId)?.status).not.toBe('running')
  return load(id)
}
async function runWithApproval(id: string, remember = false) {
  const result = await edit(id, { type: 'send', text: '读取 note.txt' }); if (result.kind !== 'run') throw new Error('运行创建失败')
  const call = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: call.runId, callId: call.callId, allow: true, remember })
  return finish(id, result.id)
}
test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-tool-e2e-')); directory = join(profile, 'authorized'); await mkdir(directory)
  await writeFile(join(directory, 'note.txt'), '合成工具资料 TOKEN_E2E_42')
  requests = []; failure = false
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString()); requests.push(body)
    const hasResult = body.messages.some((message: { role: string }) => message.role === 'tool')
    if (failure && hasResult) { response.writeHead(503, { 'content-type': 'application/json' }); response.end('{"error":{"message":"synthetic error"}}'); return }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (!hasResult && body.tools?.length) response.end(packet({ role: 'assistant', tool_calls: [{ index: 0, id: `call-${requests.length}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'note.txt' }) } }] }, 'tool_calls') + 'data: [DONE]\n\n')
    else response.end(packet({ role: 'assistant', content: '已根据工具结果回答 TOKEN_E2E_42' }, 'stop') + 'data: [DONE]\n\n')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('地址不可用')
  endpoint = `http://127.0.0.1:${address.port}/v1`; await launch()
})
test.afterEach(async () => {
  await app.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
test('正式入口隔离验证台，默认聊天不展开侧栏', async () => {
  expect(await page.evaluate(() => window.chatsupi.available)).toBe(false)
  await expect(page.getByRole('button', { name: '技术验证台', exact: true })).toHaveCount(0)
  await page.evaluate(() => { location.hash = '#probe' }); await page.reload()
  await expect(page.getByRole('heading', { name: '技术验证台' })).toHaveCount(0)
  const rejected = await page.evaluate(async () => { try { await window.chatsupi.load(); return false } catch { return true } }); expect(rejected).toBe(true)
  await page.getByRole('button', { name: '创建第一个助手' }).click(); await page.getByRole('button', { name: '创建助手', exact: true }).click()
  await expect(page.getByRole('complementary', { name: '会话上下文' })).toHaveCount(0)
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => ({ visible: window.isVisible(), focused: window.isFocused() })))
  expect(windows.every((window) => !window.visible && !window.focused)).toBe(true)
})
for (const preset of ['assistant', 'rp']) test(`${preset} 复用文件工具、授权后执行、原生结果回填与重生成`, async () => {
  const { id } = await setup(preset)
  const initial = await load(id)
  expect(initial.tools).toHaveLength(3)
  expect(initial.session!.context.entries.filter((entry) => entry.source.kind === 'module')).toHaveLength(preset === 'rp' ? 4 : 2)
  const state = await runWithApproval(id, true)
  expect(state.runs[0].status).toBe('succeeded'); expect(state.runs[0].requests).toHaveLength(2)
  expect(state.toolCalls[0].status).toBe('succeeded'); expect(state.toolCalls[0].result).toContain('TOKEN_E2E_42')
  expect(state.toolGrants).toHaveLength(1); expect(state.toolGroups).toHaveLength(1)
  const target = state.session!.messages.at(-1)!
  const regen = await edit(id, { type: 'regenerate', messageId: target.id }); if (regen.kind !== 'run') throw new Error('运行创建失败')
  const updated = await finish(id, regen.id)
  expect(updated.runs[0].status).toBe('succeeded'); expect(updated.toolCalls).toHaveLength(1)
  expect(requests.at(-1)?.tools ?? []).toHaveLength(0)
  expect(requests.at(-1)?.messages.some((message) => message.role === 'tool')).toBe(true)
  expect(updated.session!.messages.at(-1)!.id).toBe(target.id)
  await app.close(); await launch()
  const recovered = await load(id)
  expect(recovered.toolCalls).toEqual(updated.toolCalls); expect(recovered.toolGroups).toEqual(updated.toolGroups)
  expect(recovered.toolGrants).toHaveLength(1)
})
test('聊天授权卡片可操作，拒绝不会执行文件工具', async () => {
  const { id } = await setup()
  await page.reload(); await page.getByRole('button', { name: '工具验收会话', exact: true }).click()
  await page.getByLabel('输入消息').fill('读取 note.txt'); await page.getByRole('button', { name: '发送', exact: true }).click()
  const call = await waiting(id)
  expect(call.result).toBe('')
  await expect(page.getByRole('button', { name: '允许这次调用', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '拒绝调用', exact: true }).click()
  const result = await finish(id, call.runId)
  expect(result.toolCalls[0].status).toBe('denied')
  expect(result.toolCalls[0].result).not.toContain('合成工具资料')
  expect(JSON.stringify(requests[1])).toContain('用户未批准执行')
})
test('取消授权等待释放运行锁，撤销授权不影响其他会话', async () => {
  const { id, entity } = await setup()
  await edit(id, { type: 'send', text: '读取 note.txt' }); const call = await waiting(id)
  await command({ type: 'tool.revoke', sessionId: id })
  const result = await finish(id, call.runId)
  expect(result.runs[0].status).toBe('cancelled'); expect(result.active).toHaveLength(0)
  expect(result.toolCalls[0].status).toBe('cancelled'); expect(requests).toHaveLength(1)
  const other = await command({ type: 'session.create', entityId: entity.id, title: '其他会话' }); if (other.kind !== 'session') throw new Error('缺少会话')
  expect((await load(other.id)).toolGrants).toHaveLength(0)
  await expect(command({ type: 'tool.approve', sessionId: other.id, runId: call.runId, callId: call.callId, allow: true, remember: true })).rejects.toThrow()
})
test('最终模型失败不丢工具结果，连续重试不重新执行', async () => {
  const { id } = await setup(); failure = true
  let result = await runWithApproval(id)
  expect(result.runs[0].status).toBe('failed'); expect(result.toolCalls[0].status).toBe('succeeded')
  const group = result.toolGroups[0]
  await edit(id, { type: 'tool.group', groupId: group.id, enabled: true, beforeMessageId: null })
  for (let index = 0; index < 2; index++) {
    const run = await edit(id, { type: 'retry', runId: result.runs[0].id }); if (run.kind !== 'run') throw new Error('无运行')
    result = await finish(id, run.id)
    expect(result.runs[0].status).toBe('failed'); expect(result.toolCalls).toHaveLength(1)
    expect(requests.at(-1)?.tools ?? []).toHaveLength(0)
  }
  failure = false
  const run = await edit(id, { type: 'retry', runId: result.runs[0].id }); if (run.kind !== 'run') throw new Error('无运行')
  expect((await finish(id, run.id)).runs[0].status).toBe('succeeded')
})
test('纯工具实例独立纳入、逐项停用、移除后保留记录但撤销授权', async () => {
  const { id } = await setup(); let state = await runWithApproval(id, true)
  for (const tool of state.tools) await edit(id, { type: 'tool.state', key: tool.key, enabled: false })
  state = await load(id); expect(state.tools.every((tool) => !tool.enabled)).toBe(true)
  const run = await edit(id, { type: 'generate' }); if (run.kind !== 'run') throw new Error('无运行')
  state = await finish(id, run.id); expect(requests.at(-1)?.tools ?? []).toHaveLength(0)
  const entity = state.entities.find((entity) => entity.id === state.session!.entityId)!
  const removed = entity.instances.find((instance) => instance.moduleId === 'file-tools')!
  await command({ type: 'entity.save', ...entity, instances: entity.instances.filter((instance) => instance !== removed), confirmedRemovedIds: [removed.instanceId], confirmedSessionIds: [id] })
  state = await load(id); expect(state.tools).toHaveLength(0); expect(state.toolGrants).toHaveLength(0); expect(state.toolCalls).toHaveLength(1)
  const current: Entity = state.entities.find((entity) => entity.id === state.session!.entityId)!
  const added = { ...removed, instanceId: randomUUID() }
  await command({ type: 'entity.save', ...current, instances: [...current.instances, added], confirmedRemovedIds: [], confirmedSessionIds: [] })
  expect((await load(id)).tools).toHaveLength(0)
  await edit(id, { type: 'module.include', instanceId: added.instanceId })
  expect((await load(id)).tools).toHaveLength(3); expect((await load(id)).toolGrants).toHaveLength(0)
})
test('界面装配两个工具模块、独立纳入、逐项开关及批准调用', async () => {
  await command({ type: 'model.save', sessionId: null, version: null, settings: { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null } })
  await page.reload()
  await page.getByRole('button', { name: '创建第一个助手' }).click(); await page.getByRole('button', { name: '创建助手', exact: true }).click()
  await page.getByRole('button', { name: '配置模块', exact: true }).click()
  await page.getByRole('button', { name: '添加文件工具', exact: true }).click()
  await page.getByLabel('授权工作目录', { exact: true }).fill(directory)
  await page.getByRole('button', { name: '添加Web 工具', exact: true }).click()
  await page.getByRole('combobox', { name: '搜索后端', exact: true }).selectOption('exa')
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await page.getByRole('button', { name: '工具 · 0', exact: true }).click()
  await page.getByRole('button', { name: '纳入当前会话', exact: true }).first().click()
  await expect(page.getByRole('button', { name: '纳入当前会话', exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: '纳入当前会话', exact: true }).click()
  await expect(page.getByRole('button', { name: '纳入当前会话', exact: true })).toHaveCount(0)
  const searchToggle = page.getByRole('dialog').getByRole('checkbox', { name: /^网页搜索/ })
  await searchToggle.click()
  await expect(searchToggle).not.toBeChecked()
  await expect(page.getByRole('dialog').getByText('有效工具：读取文本文件、列出目录、搜索目录内文本、读取网页', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '关闭编辑器', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByLabel('输入消息').fill('读取 note.txt'); await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByLabel('记住本会话相同工具、配置与范围的授权', { exact: true }).check()
  await page.getByRole('button', { name: '允许这次调用', exact: true }).click()
  await expect(page.getByTestId('chat-message').last()).toContainText('TOKEN_E2E_42')
  const id = (await load()).sessions[0].id
  const state = await load(id)
  expect(state.toolGrants).toHaveLength(1)
  expect(state.toolCalls[0].status).toBe('succeeded')
  expect(state.tools.find((tool) => tool.name === 'web_search')?.enabled).toBe(false)
})

test('搜索服务双凭据加密保存与清除，不回传明文', async () => {
  for (const provider of ['tavily', 'exa'] as const) await command({ type: 'search.key', provider, key: `synthetic-${provider}-private-key` })
  const state = await load()
  expect(state.searchCredentials).toEqual({ tavily: true, exa: true })
  expect(JSON.stringify(state)).not.toContain('private-key')
  await page.reload()
  await page.getByRole('button', { name: '搜索服务', exact: true }).click()
  await expect(page.getByText('已加密保存，不回传明文', { exact: true })).toBeVisible()
  await command({ type: 'search.key', provider: 'tavily', key: '' })
  expect((await load()).searchCredentials).toEqual({ tavily: false, exa: true })
})
test('v5 迁移保留旧数据，执行中断记录标为未知且不自动重放', async () => {
  const { id } = await setup(); const state = await runWithApproval(id)
  const mutate = (mode: string, runId = '') => {
    const executable = createRequire(import.meta.url)('electron') as string
    const result = spawnSync(executable, [resolve('tests/fixtures/mutate-tool-profile.mjs'), profile, mode, runId], { encoding: 'utf8', windowsHide: true, timeout: 30_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
    expect(result.status, result.stderr).toBe(0)
  }
  await app.close(); mutate('unknown', state.runs[0].id); await launch()
  expect((await load(id)).toolCalls[0].status).toBe('unknown'); expect(requests).toHaveLength(2)
  expect((await load(id)).runs[0].status).toBe('interrupted')
  await app.close(); mutate('v5'); await launch()
  const migrated = await load(id)
  expect(migrated.session!.messages).toEqual(state.session!.messages)
  expect(migrated.tools).toHaveLength(0)
  expect(migrated.session!.context.includedInstances).toHaveLength(2)
  expect(migrated.toolGrants).toHaveLength(0); expect(requests).toHaveLength(2)
})
