import { inspectChat } from './fixtures/inspect-chat'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openSession } from './fixtures/session-navigation'
import { goCatalogEntry } from '../packages/core/test-fixtures/opencode-go'

let app: ElectronApplication, page: Page, profile: string, endpoint: string, sessionId: string, otherSessionId: string
let primaryId: string, alternateId: string, backupId: string
let server: ReturnType<typeof createServer>, requests: { path: string; model: string; max_tokens: number; stream: boolean; headers: IncomingHttpHeaders }[]
let nonStreamingResponse: 'normal' | 'event-stream' | 'auth-error'
let lists: { path: string; headers: IncomingHttpHeaders }[], listMode: 'ok' | 'empty' | 'denied' | 'invalid' | 'redirect' | 'hold', hold: boolean, release: (() => void) | undefined
let listClosed = false, modelClosed = false
let lastPayload: { messages: { role: string; content: unknown }[]; tools?: unknown[] }
let finishReason: 'stop' | 'length'
const load = (id: string | null = sessionId) => inspectChat(page, id)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow(); await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
async function idle() { await expect.poll(async () => (await load()).active.length).toBe(0) }
async function openSettings(connection?: string) {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  if (connection) await page.getByRole('complementary', { name: '连接列表', exact: true }).getByRole('button').filter({ hasText: connection }).click()
}
async function chooseSessionModel(modelProfileId: string) {
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  await page.getByRole('tab', { name: '模型与人设', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '会话设置', exact: true })
  await settings.getByRole('combobox', { name: '使用模型', exact: true }).selectOption(modelProfileId)
  await settings.getByRole('button', { name: '保存会话设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-models-')); requests = []; lists = []; listMode = 'ok'; nonStreamingResponse = 'normal'; hold = false; release = undefined; finishReason = 'stop'
  server = createServer(async (request, response) => {
    if (request.method === 'GET') {
      lists.push({ path: request.url!, headers: request.headers })
      if (listMode === 'hold') { response.once('close', () => { listClosed = true }); return }
      if (listMode === 'redirect') { response.writeHead(302, { location: '/untrusted' }); response.end(); return }
      if (listMode === 'denied') { response.writeHead(401); response.end('synthetic-provider-private-key'); return }
      if (listMode === 'invalid') { response.end('synthetic-provider-private-key'); return }
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ data: listMode === 'empty' ? [] : [{ id: 'test-model', name: '现有模型', architecture: { input_modalities: ['text', 'image'] } }, { id: 'model-b', name: '推理模型' }, { id: 'model-c', name: '快速模型' }, { id: 'gpt-4o', name: '中转同名模型' }, { id: 'model-b' }] })); return
    }
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const input = JSON.parse(Buffer.concat(chunks).toString())
    lastPayload = input
    requests.push({ path: request.url!, model: input.model, max_tokens: input.max_tokens, stream: input.stream, headers: request.headers })
    if (hold) await new Promise<void>((done) => { release = done; response.once('close', () => { modelClosed = true; done() }) })
    if (response.destroyed) return
    if (input.stream === false && nonStreamingResponse === 'auth-error') {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end('{"error":{"message":"synthetic auth rejection"}}')
      return
    }
    if (input.stream === false && nonStreamingResponse === 'normal') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ id: 'models', object: 'chat.completion', model: input.model,
        choices: [{ index: 0, message: { role: 'assistant', content: `${input.model} 的回复` }, finish_reason: finishReason }] }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`data: ${JSON.stringify({ id: 'models', object: 'chat.completion.chunk', model: input.model, choices: [{ index: 0, delta: { role: 'assistant', content: `${input.model} 的回复` }, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('没有端口')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  await launch()
  const initial = (await load(null)).global
  expect(initial).toMatchObject({ connections: [], models: [], defaultModelProfileId: '' })
  primaryId = await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  const config = (await load(null)).global, primary = config.models.find((model) => model.id === primaryId)!
  primary.name = '日常模型'; config.connections.find((connection) => connection.id === primary.connectionId)!.name = '本地推理'
  alternateId = randomUUID(); backupId = randomUUID(); const connectionId = randomUUID()
  config.models.push({ ...primary, id: alternateId, modelId: 'test-model-b', name: '深度模型', maxTokens: 384 }, { ...primary, id: backupId, connectionId, name: '备用模型', maxTokens: 512 })
  config.connections.push({ id: connectionId, name: '备用网关', kind: 'openai-compatible', baseUrl: endpoint.replace('/v1', '/other/v1'), authMode: 'api-key' })
  await command({ type: 'global.save', config }); await command({ type: 'connection.key', connectionId, key: 'synthetic-provider-private-key' })
  const entity = await command({ type: 'entity.create', name: '模型切换助手', presetId: 'assistant' }); if (entity.kind !== 'entity') throw new Error('没有实体')
  const a = await command({ type: 'session.create', entityId: entity.id, title: '当前会话' }), b = await command({ type: 'session.create', entityId: entity.id, title: '其他会话' })
  if (a.kind !== 'session' || b.kind !== 'session') throw new Error('没有会话')
  sessionId = a.id; otherSessionId = b.id
  await page.reload(); await openSession(page, '当前会话')
})
test.afterEach(async () => {
  release?.(); await app.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('连接探测不带密钥，测试模型实际回复且不写会话，取消列表会断开请求', async () => {
  const before = await load()
  await openSettings('备用网关')
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const credentials = settings.getByRole('button', { name: '连接与凭据', exact: true })
  await expect(credentials).toHaveAttribute('aria-expanded', 'false')
  await captureWindow(app, test.info().outputPath('connection-collapsed.png'))
  await credentials.press('Space')
  await expect(credentials).toHaveAttribute('aria-expanded', 'true')
  listMode = 'denied'
  await settings.getByRole('button', { name: '测试连接', exact: true }).press('Enter')
  await expect(settings).toContainText('服务可达（HTTP 401）')
  expect(lists[0].headers.authorization).toBeUndefined()
  expect(requests).toHaveLength(0)
  listClosed = false; listMode = 'hold'
  await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  await expect.poll(() => lists.length).toBe(2)
  await expect(settings.getByRole('button', { name: '聊天', exact: true })).toBeEnabled()
  await settings.getByRole('button', { name: '取消获取' }).click()
  await expect.poll(() => listClosed).toBe(true)
  listClosed = false
  await settings.getByRole('button', { name: '测试连接', exact: true }).click()
  await expect.poll(() => lists.length).toBe(3)
  await settings.getByRole('button', { name: '取消测试', exact: true }).click()
  await expect.poll(() => listClosed).toBe(true)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 680))
  await page.setViewportSize({ width: 480, height: 680 })
  await credentials.scrollIntoViewIfNeeded()
  await expect(credentials).toBeInViewport({ ratio: 1 })
  await captureWindow(app, test.info().outputPath('connection-expanded-narrow.png'))
  await credentials.press('Enter')
  await expect(credentials).toHaveAttribute('aria-expanded', 'false')
  await expect(settings.getByRole('button', { name: '测试连接', exact: true })).toBeHidden()
  const model = settings.getByRole('region', { name: '模型配置 备用模型' })
  await model.getByRole('button', { expanded: false }).first().click()
  await model.getByRole('button', { name: '测试模型', exact: true }).click()
  await expect(model).toContainText('test-model 的回复')
  expect(requests).toHaveLength(1)
  expect(requests[0].headers.authorization).toBe('Bearer synthetic-provider-private-key')
  expect(requests[0].max_tokens).toBe(512)
  expect(lastPayload.messages.map(m => m.role)).toEqual(['user'])
  expect(JSON.stringify(lastPayload.messages)).toContain('请只回复 OK。')
  expect(lastPayload.tools ?? []).toEqual([])
  hold = true; modelClosed = false
  await model.getByRole('button', { name: '测试模型', exact: true }).press('Enter')
  await expect.poll(() => requests.length).toBe(2)
  await model.getByRole('button', { name: '取消测试' }).click()
  await expect(model).toContainText('已取消')
  await expect.poll(() => modelClosed).toBe(true)
  listClosed = false
  await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  await expect.poll(() => lists.length).toBe(4)
  await settings.getByLabel('选择连接', { exact: true }).selectOption({ label: '本地推理' })
  await expect.poll(() => listClosed).toBe(true)
  await expect(settings.getByRole('button', { name: '获取模型列表', exact: true })).toBeEnabled()
  await expect(settings).not.toContainText('已取消')
  const after = await load()
  expect(after.sessions).toEqual(before.sessions)
  expect(after.session!.messages).toEqual(before.session!.messages)
  expect(await settings.locator('.settings-content').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('地址草稿不带已存密钥，非流式测试模型使用保存配置且拒绝过期请求', async () => {
  const { global } = await load()
  const current = global.models.find(m => m.id === backupId)!
  const connection = global.connections.find(c => c.id === current.connectionId)!
  current.requestMode = 'non-streaming'
  await command({ type: 'global.save', config: global })
  const probe = await page.evaluate(c => window.chatsupiChat.testConnection(c, crypto.randomUUID()), { ...connection, baseUrl: endpoint.replace('/v1', '/unsaved/v1') })
  expect(probe).toBe(200)
  expect(lists[0].path).toBe('/unsaved/v1/models')
  expect(lists[0].headers.authorization).toBeUndefined()
  const testModel = (revision: number) => page.evaluate(({ id, revision }) => window.chatsupiChat.testModel(id, revision, crypto.randomUUID()), { id: backupId, revision })
  await expect(testModel(global.revision)).rejects.toThrow('配置已更新')
  expect(requests).toHaveLength(0)
  const revision = (await load()).global.revision
  expect(await testModel(revision)).toBe('test-model 的回复')
  expect(requests[0]).toMatchObject({ path: '/other/v1/chat/completions', stream: false, headers: { authorization: 'Bearer synthetic-provider-private-key' } })
  nonStreamingResponse = 'auth-error'
  await expect(testModel(revision)).rejects.toThrow(/模型请求失败（HTTP 401）.*认证失败/)
  const next = (await load()).global
  await command({ type: 'global.save', config: { ...next, operationTimeouts: { modelList: 500 }, runBudget: { requestMilliseconds: 500 } } })
  listMode = 'hold'; hold = true
  await expect(page.evaluate(c => window.chatsupiChat.testConnection(c, crypto.randomUUID()), connection)).rejects.toThrow('测试连接超时')
  await expect(testModel((await load()).global.revision)).rejects.toThrow('测试模型超时')
})

test('全局模型配置先显示连接列表，会话设置直达所选模型的连接', async () => {
  await openSettings()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await expect(settings.getByRole('heading', { name: '连接列表', exact: true })).toBeVisible()
  await settings.getByRole('button', { name: /本地推理/ }).click()
  await expect(settings.getByRole('heading', { name: '本地推理', exact: true })).toBeVisible()
  await settings.getByRole('button', { name: '取消', exact: true }).click()

  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  await page.getByRole('tab', { name: '模型与人设', exact: true }).click()
  await page.getByRole('combobox', { name: '使用模型', exact: true }).selectOption(backupId)
  await page.getByRole('button', { name: '管理模型配置', exact: true }).click()
  await expect(settings.getByRole('heading', { name: '备用网关', exact: true })).toBeVisible()
})

test('模型请求方式独立保存，非流式返回正文，接口忽略时不回退', async () => {
  await openSettings('本地推理')
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const primary = settings.getByRole('region', { name: '模型配置 日常模型', exact: true })
  await expect(primary.getByLabel('供应商模型 ID')).toBeHidden()
  await expect(primary.getByRole('button', { expanded: false })).toContainText('test-model')
  await primary.getByRole('button', { expanded: false }).click()
  await primary.getByText('生成参数', { exact: true }).click()
  const mode = primary.getByRole('combobox', { name: '请求方式', exact: true })
  await expect(mode).toHaveValue('streaming')
  await mode.selectOption('non-streaming'); await expect(mode).toHaveValue('non-streaming')
  await mode.scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('model-request-mode.png'))
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  const generate = page.getByRole('button', { name: '生成回复', exact: true })
  await generate.click(); await idle()
  await expect(page.getByText('test-model 的回复', { exact: true })).toBeVisible()
  const saved = await load()
  expect(saved.global.models.find(({ id }) => id === primaryId)?.requestMode).toBe('non-streaming')
  expect(JSON.parse(saved.runs[0].requests[0].payloadJson).stream).toBe(false)

  nonStreamingResponse = 'auth-error'
  await generate.click(); await idle()
  await expect(page.getByTestId('execution-message').getByText(/^模型请求失败（HTTP 401）.*认证失败/).filter({ visible: true })).toBeVisible()
  await expect(page.getByText(/切回「流式」/)).toHaveCount(0)

  nonStreamingResponse = 'event-stream'
  await generate.click(); await idle()
  await expect(page.getByTestId('execution-message').getByText(/^接口在非流式模式下仍返回了事件流/).filter({ visible: true })).toBeVisible()
  await chooseSessionModel(alternateId)
  await generate.click(); await idle()
  await expect(page.getByText('test-model-b 的回复', { exact: true })).toBeVisible()
  expect(requests.map(({ model, stream }) => [model, stream])).toEqual([
    ['test-model', false], ['test-model', false], ['test-model', false], ['test-model-b', true],
  ])
})

test('本地数据把生成的请求快照和步骤单列，不把聊天库总量算成会话正文', async () => {
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  const state = await load(), report = await page.evaluate(() => window.chatsupiChat.storageUsage())
  const run = state.runs.find((item) => item.requests.length > 0)!
  const records = report.groups.find((g) => g.id === 'records')!
  expect(records.items.find((i) => i.label === '历史请求快照')?.bytes).toBeGreaterThanOrEqual(Buffer.byteLength(run.requests[0].payloadJson))
  expect(records.items.find((i) => i.label === '生成步骤')?.bytes).toBeGreaterThan(0)
  expect(report.groups.find((g) => g.id === 'system')?.items.find((i) => i.label.includes('数据库索引'))?.bytes).toBeGreaterThan(0)
  expect(report.groups.every((g) => g.bytes === g.items.reduce((sum, item) => sum + item.bytes, 0))).toBe(true)
})

test('空配置接入模型后，重启保留已保存模型的独立参数', async () => {
  const before = (await load()).global.models
  expect(before.find((model) => model.id === primaryId)!.maxTokens).toBe(256)
  expect(before.find((model) => model.id === alternateId)!.maxTokens).toBe(384)
  expect(before.find((model) => model.id === backupId)!.maxTokens).toBe(512)
  await app.close(); await launch()
  expect((await load()).global.models).toEqual(before)
})

test('发送旁可直接切换本会话模型，保留草稿且不自动发送', async () => {
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  const before = await load(), other = (await load(otherSessionId)).session!
  const config = before.global
  const longModelId = 'provider/reasoning-model-with-a-long-deployment-name-2026'
  const longName = '长文推理与多步骤资料整理专用模型配置'
  Object.assign(config.models.find((model) => model.id === alternateId)!, { modelId: longModelId, name: longName })
  await command({ type: 'global.save', config })
  await page.reload(); await openSession(page, '当前会话')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  const input = page.getByLabel('输入消息', { exact: true })
  await input.fill('保留这份草稿')
  const trigger = page.getByRole('button', { name: '切换模型：日常模型', exact: true })
  await expect(trigger).toHaveText('日常模型')
  const picker = page.getByRole('group', { name: '选择会话模型', exact: true })
  await input.press('Tab')
  await expect(page.getByRole('button', { name: '添加图片', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('context-usage').getByRole('button').first()).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(trigger).toBeFocused()
  await trigger.press('Enter')
  const current = picker.getByRole('button', { name: '日常模型 本地推理 · test-model', exact: true })
  await expect(current).toBeFocused()
  await expect(current).toHaveAttribute('aria-current', 'true')
  await expect(picker.getByRole('button', { name: '备用模型 备用网关 · test-model', exact: true })).not.toHaveAttribute('aria-current', 'true')
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.press('Enter')
  const listBox = (await picker.boundingBox())!
  expect(listBox.x).toBeGreaterThanOrEqual(0)
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(480)
  expect(listBox.y + listBox.height).toBeLessThan((await trigger.boundingBox())!.y)
  await captureWindow(app, test.info().outputPath('composer-model-picker-480.png'))
  await expect(current).toBeFocused()
  await page.keyboard.press('ArrowDown')
  const choice = picker.getByRole('button', { name: `${longName} 本地推理 · ${longModelId}`, exact: true })
  await expect(choice).toBeFocused()
  await page.keyboard.press('Enter')

  const selected = page.getByRole('button', { name: `切换模型：${longName}`, exact: true })
  await expect(selected).toHaveText(longName)
  await expect(selected).toHaveAttribute('title', `当前模型：${longName}（${longModelId}）`)
  await expect(selected).toBeEnabled()
  await expect(picker).toBeVisible()
  await expect(choice).toHaveAttribute('aria-current', 'true')
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await expect(selected).toBeFocused()
  await expect(input).toHaveValue('保留这份草稿')
  await expect.poll(async () => (await load()).session!.settings.modelProfileId).toBe(alternateId)
  const after = await load()
  expect(after.session!.settings).toEqual({ ...before.session!.settings, modelProfileId: alternateId })
  expect(after.session!.messages).toEqual(before.session!.messages)
  expect(after.runs).toEqual(before.runs)
  expect((await load(otherSessionId)).session).toEqual(other)
  expect(requests).toHaveLength(1)
  const submit = page.getByRole('button', { name: '发送', exact: true })
  const [modelBox, submitBox] = await Promise.all([selected.boundingBox(), submit.boundingBox()])
  expect(modelBox!.x + modelBox!.width + 10).toBeCloseTo(submitBox!.x)
  expect(modelBox!.y + modelBox!.height / 2).toBeCloseTo(submitBox!.y + submitBox!.height / 2)
  await captureWindow(app, test.info().outputPath('composer-model-selected-480.png'))
  hold = true
  await submit.click()
  await expect.poll(() => requests.length).toBe(2)
  expect(requests[1]).toMatchObject({ model: longModelId, max_tokens: 384 })
  await expect(selected).toBeDisabled()
  await expect(page.getByRole('button', { name: '停止生成', exact: true })).toBeVisible()
  hold = false; release!(); await idle()
  await expect(selected).toBeEnabled()
  await page.reload()
  await page.getByRole('button', { name: '打开导航', exact: true }).click()
  await openSession(page, '当前会话')
  await expect(selected).toBeEnabled()
})

test('快捷列表跨连接排序并折叠模型，当前模型仍直接显示且设置重启保留', async () => {
  const before = await load()
  const other = (await load(otherSessionId)).session!
  const originalOrder = before.global.models.map(({ name }) => name)
  await openSettings()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const shortcut = settings.getByRole('button', { name: '快捷列表', exact: true })
  await settings.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const shortcutLeft = await shortcut.evaluate((button) => button.getBoundingClientRect().left)
  await shortcut.click()
  const editor = settings.getByRole('region', { name: '快捷列表', exact: true })
  await expect(editor).toBeVisible()
  expect(await shortcut.evaluate((button) => button.getBoundingClientRect().left)).toBeCloseTo(shortcutLeft, 0)
  const names = editor.locator('.model-shortcut-name strong')
  await expect(names).toHaveText(originalOrder)
  const move = editor.getByRole('button', { name: /^上移备用模型/ })
  for (let i = 0; i < originalOrder.length - 1; i++) await move.press('Enter')
  await expect(move).toBeFocused()
  await expect(move).toBeDisabled()
  await expect(names).toHaveText(['备用模型', ...originalOrder.slice(0, -1)])
  const showDaily = editor.getByRole('checkbox', { name: /^快捷显示：日常模型/ })
  await showDaily.press('Space')
  await expect(showDaily).toBeFocused()
  await expect(showDaily).not.toBeChecked()
  await editor.getByRole('checkbox', { name: /^快捷显示：深度模型/ }).uncheck()
  await expect(settings.getByText('有未保存的修改', { exact: true })).toBeVisible()
  await captureWindow(app, test.info().outputPath('model-shortcut-settings.png'))
  await settings.getByRole('button', { name: '连接与模型', exact: true }).click()
  await expect(settings.getByRole('combobox', { name: '新会话默认模型' })).toHaveValue(primaryId)
  await shortcut.click()
  await expect(showDaily).not.toBeChecked()
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(settings.getByText('全局设置已保存', { exact: true })).toBeVisible()
  await expect(settings.getByText('修改后保存生效', { exact: true })).toBeVisible()
  await settings.getByRole('button', { name: '取消', exact: true }).click()
  await expect(settings).toHaveCount(0)
  const saved = (await load()).global
  expect(saved.defaultModelProfileId).toBe(primaryId)
  expect(saved.models).toEqual(before.global.models)
  expect((await load()).session).toEqual(before.session)
  expect((await load(otherSessionId)).session).toEqual(other)

  await app.close(); await launch(); await openSession(page, '当前会话')
  const trigger = page.getByRole('button', { name: '切换模型：日常模型', exact: true })
  const picker = page.getByRole('group', { name: '选择会话模型', exact: true })
  const daily = picker.getByRole('button', { name: /^日常模型 / })
  const submenu = picker.getByRole('group', { name: '更多模型', exact: true })
  const deep = submenu.getByRole('button', { name: /^深度模型 / })
  const more = picker.getByRole('button', { name: '更多模型 1', exact: true })
  const shortcuts = picker.locator('.composer-model-list:not(.composer-model-submenu) .composer-model-option strong')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1920, 840))
  await page.setViewportSize({ width: 1920, height: 840 })
  await trigger.press('Enter')
  await expect(daily).toBeFocused()
  await expect(daily).toHaveAttribute('aria-current', 'true')
  await expect(shortcuts).toHaveText(['备用模型', ...originalOrder.filter((name) => name !== '备用模型' && name !== '深度模型')])
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('ArrowDown')
  await expect(more).toBeFocused()
  await picker.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const mainBox = (await picker.boundingBox())!
  await page.keyboard.press('ArrowRight')
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await expect(deep).toBeFocused()
  expect((await submenu.boundingBox())!.x).toBeGreaterThanOrEqual(mainBox.x + mainBox.width)
  expect(await picker.boundingBox()).toEqual(mainBox)
  await captureWindow(app, test.info().outputPath('model-shortcut-submenu-wide.png'))
  await page.keyboard.press('ArrowLeft')
  await expect(submenu).toBeHidden()
  await expect(more).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 840))
  await page.setViewportSize({ width: 1280, height: 840 })
  await trigger.press('Enter')
  await more.click()
  await expect(deep).toBeFocused()
  const flipped = (await submenu.boundingBox())!
  expect(flipped.x).toBeGreaterThanOrEqual(0)
  expect(flipped.x + flipped.width).toBeLessThanOrEqual((await picker.boundingBox())!.x)
  await page.keyboard.press('Escape')
  await expect(submenu).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await trigger.press('Enter')
  await more.click()
  await expect(deep).toBeFocused()
  const narrowBox = (await submenu.boundingBox())!
  expect(narrowBox.x).toBeGreaterThanOrEqual(0)
  expect(narrowBox.x + narrowBox.width).toBeLessThanOrEqual(480)
  expect(narrowBox.y).toBeGreaterThanOrEqual(0)
  expect(narrowBox.y + narrowBox.height).toBeLessThanOrEqual(640)
  await captureWindow(app, test.info().outputPath('model-shortcut-composer-480.png'))
  await page.keyboard.press('Escape')
  await expect(submenu).toBeHidden()
  await expect(picker).toBeVisible()
  await expect(more).toBeFocused()
  await more.press('Enter')
  await expect(deep).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(submenu).toBeHidden()
  const selected = picker.getByRole('button', { name: /^深度模型 / })
  await expect(selected).toBeFocused()
  await expect(selected).toHaveAttribute('aria-current', 'true')
  await expect.poll(async () => (await load()).session!.settings.modelProfileId).toBe(alternateId)
  await page.keyboard.press('Escape')
  const deepTrigger = page.getByRole('button', { name: '切换模型：深度模型', exact: true })
  await deepTrigger.press('Enter')
  await expect(daily).toHaveCount(0)
  await expect(selected).toBeFocused()
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  expect(requests).toHaveLength(0)
})

test('输入区提示合并显示，缺少模型凭据时可直接打开当前连接配置', async () => {
  const notice = page.getByRole('region', { name: '输入区提示', exact: true })
  const info = page.getByRole('button', { name: '输入区提示', exact: true })
  const blocked = page.getByRole('button', { name: '缺少模型凭据', exact: true })
  const usage = page.getByTestId('context-usage').getByRole('button', { name: /^上下文：/ })
  await expect(usage).toBeVisible()
  await expect(info).toHaveCount(0)
  await expect(blocked).toHaveCount(0)
  const before = await load()
  const backup = before.global.models.find((model) => model.id === backupId)!
  backup.name = '备用模型：用于长文阅读和复杂资料整理的备用模型配置'
  await command({ type: 'global.save', config: before.global })
  await command({ type: 'connection.key', connectionId: backup.connectionId, key: '' })
  const entity = before.entities.find((item) => item.id === before.session!.entityId)!
  const instanceId = randomUUID()
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [], instances: [
    ...entity.instances, { instanceId, moduleId: 'file-tools', name: '本地资料', configVersion: 2, enabled: true, config: { read: true, list: true, search: false } },
  ] })
  const session = (await load()).session!
  await command({ type: 'module.include', sessionId, version: session.version, instanceId })
  await page.reload(); await openSession(page, '当前会话')
  await chooseSessionModel(backupId)
  await expect(blocked).toBeVisible()
  await expect(usage).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  const usageBox = (await usage.boundingBox())!
  expect(usageBox.x + usageBox.width).toBeLessThanOrEqual((await blocked.boundingBox())!.x)
  const modelPicker = page.getByRole('button', { name: `切换模型：${backup.name}`, exact: true })
  expect((await blocked.boundingBox())!.x + (await blocked.boundingBox())!.width).toBeLessThan((await modelPicker.boundingBox())!.x)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(480)

  const draft = page.getByLabel('输入消息', { exact: true })
  await draft.fill('保留草稿')
  const submit = page.getByRole('button', { name: '发送', exact: true })
  await expect(submit).toBeDisabled()
  await expect(submit).toHaveAccessibleDescription('缺少模型凭据')
  await expect(blocked).toHaveCount(1)
  await expect(info).toHaveCount(0)
  await expect(notice).toBeHidden()
  await draft.press('Enter')
  expect(requests).toHaveLength(0)
  await captureWindow(app, test.info().outputPath('composer-notice-collapsed-480.png'))
  const buttonBox = (await submit.boundingBox())!
  await blocked.press('Enter')
  await expect(notice.getByRole('heading', { name: '输入区提示', exact: true })).toBeFocused()
  await expect(notice.getByText(/保存 API Key/)).toBeVisible()
  await expect(notice.getByRole('listitem')).toHaveText([/读取文本文件、列出目录/])
  await expect(notice.getByRole('button', { name: '切换到 日常模型 · 本地推理' })).toBeVisible()
  const box = (await notice.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(480)
  expect(box.y + box.height).toBeLessThan((await blocked.boundingBox())!.y)
  expect(await submit.boundingBox()).toEqual(buttonBox)
  await captureWindow(app, test.info().outputPath('composer-notice-expanded-480.png'))
  await page.keyboard.press('Escape')
  await expect(notice).toBeHidden()
  await expect(blocked).toBeFocused()

  await blocked.press('Enter')
  await notice.getByRole('button', { name: '配置模型连接', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await expect(settings.getByRole('heading', { name: '备用网关', exact: true })).toBeVisible()
  await settings.getByLabel('API Key', { exact: true }).fill('composer-notice-test-key')
  await settings.getByRole('button', { name: '保存凭据', exact: true }).click()
  await expect(settings.getByText('Key 已保存', { exact: true })).toBeVisible()
  await settings.getByRole('button', { name: '取消', exact: true }).click()
  await expect(blocked).toHaveCount(0)
  await expect(info).toHaveText('')
  await expect(usage).toBeVisible()
  await expect(submit).toBeEnabled()
  await expect(draft).toHaveValue('保留草稿')
  await info.click()
  await expect(notice.getByRole('heading', { name: '未配置的工具不会提供给模型', exact: true })).toBeVisible()
  await expect(notice.getByRole('listitem')).toHaveText([/读取文本文件、列出目录/])
  await expect(notice.getByText('读取文本文件、列出目录', { exact: true })).toBeVisible()
  await expect(notice.getByRole('button', { name: '配置模型连接', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await submit.click(); await idle()
  expect(requests).toHaveLength(1)
})

test('会话设置可统一保存模型、人设和目录，下一次请求使用已保存模型', async () => {
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  const before = await load(), other = (await load(otherSessionId)).session!
  await page.getByLabel('输入消息', { exact: true }).fill('保留这份草稿')
  const trigger = page.getByRole('button', { name: '会话设置', exact: true })
  await trigger.focus(); await trigger.press('Enter')
  const settings = page.getByRole('dialog', { name: '会话设置', exact: true })
  await page.getByRole('tab', { name: '模型与人设', exact: true }).click()
  await expect(settings.getByRole('combobox', { name: '使用模型', exact: true })).toHaveValue(primaryId)
  await expect(settings.locator('optgroup[label="本地推理"]')).toHaveCount(1)
  await expect(settings.locator('optgroup[label="备用网关"]')).toHaveCount(1)
  await settings.getByRole('combobox', { name: '使用模型', exact: true }).selectOption(alternateId)
  expect((await load()).session!.settings.modelProfileId).toBe(primaryId)
  await settings.getByRole('button', { name: '保存会话设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  const after = await load()
  expect(after.session!.settings).toEqual({ ...before.session!.settings, modelProfileId: alternateId })
  expect(after.session!.messages).toEqual(before.session!.messages); expect(after.session!.context).toEqual(before.session!.context)
  expect(after.runs).toEqual(before.runs); expect(after.global).toEqual(before.global)
  expect((await load(otherSessionId)).session).toEqual(other)
  await expect(page.getByLabel('输入消息', { exact: true })).toHaveValue('保留这份草稿')
  await page.getByRole('button', { name: '发送', exact: true }).click(); await idle()
  expect(requests[1]).toMatchObject({ path: '/v1/chat/completions', model: 'test-model-b', max_tokens: 384 })
  expect(requests[1].headers.authorization).toBeUndefined()
  await chooseSessionModel(backupId)
  hold = true
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect.poll(() => requests.length).toBe(3)
  await trigger.click()
  await page.getByRole('tab', { name: '模型与人设', exact: true }).click()
  await expect(settings.getByRole('combobox', { name: '使用模型', exact: true })).toBeDisabled()
  await expect(settings.getByRole('combobox', { name: '使用用户人设', exact: true })).toBeDisabled()
  await page.getByRole('tab', { name: '上下文与工具', exact: true }).click()
  await expect(settings.getByLabel('本会话工作目录', { exact: true })).toBeDisabled()
  await expect(settings.getByRole('button', { name: '保存会话设置', exact: true })).toBeDisabled()
  await expect(settings).toContainText('生成期间可修改对话显示')
  await settings.getByRole('button', { name: '关闭会话设置', exact: true }).click()
  const current = (await load()).session!
  await expect(command({ type: 'session.settings', sessionId, version: current.version, settings: { ...current.settings, modelProfileId: primaryId } })).rejects.toThrow('生成期间只能修改回复展示')
  expect(requests[2]).toMatchObject({ path: '/other/v1/chat/completions', model: 'test-model', max_tokens: 512 })
  expect(requests[2].headers.authorization).toBe('Bearer synthetic-provider-private-key')
  hold = false; release!(); await idle()
  await app.close(); await launch(); await openSession(page, '当前会话')
  expect((await load()).session!.settings.modelProfileId).toBe(backupId)
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  await page.getByRole('tab', { name: '模型与人设', exact: true }).click()
  const reopened = page.getByRole('dialog', { name: '会话设置', exact: true })
  await expect(reopened.getByRole('combobox', { name: '使用模型', exact: true })).toHaveValue(backupId)
  await expect(reopened.getByRole('combobox', { name: '使用用户人设', exact: true })).toBeEnabled()
  await page.getByRole('tab', { name: '上下文与工具', exact: true }).click()
  await expect(reopened.getByLabel('本会话工作目录', { exact: true })).toBeEnabled()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640)); await page.setViewportSize({ width: 480, height: 640 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('session-model-settings-480.png'))
  await reopened.getByRole('button', { name: '取消', exact: true }).click(); await expect(reopened).toHaveCount(0)
})

test('图片输入随连接目录刷新，重启后预览和发送一致，不覆盖配置或串到同名模型', async () => {
  const primary = (await load()).global.models.find(m => m.id === primaryId)!
  await openSettings('本地推理')
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const editor = settings.getByRole('region', { name: '模型配置 日常模型', exact: true })
  await editor.getByRole('button', { expanded: false }).click()
  await editor.getByText('模型能力与思考', { exact: true }).click()
  await editor.getByText('模型能力（可选）', { exact: true }).click()
  await expect(editor.getByText(/图片输入能力未知，按仅文本处理/)).toBeVisible()
  expect(lists).toHaveLength(0)
  await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  await expect(editor.getByText(/自动识别：支持图片（连接返回的模型列表）/)).toBeVisible()
  await expect(editor.getByRole('combobox', { name: '图片输入', exact: true })).toHaveValue('auto')
  const modelId = editor.getByLabel('供应商模型 ID', { exact: true })
  await modelId.fill('gpt-4o')
  await expect(editor.getByText(/自动识别：支持图片（Pi 目录 · 按模型 ID 匹配）/)).toBeVisible()
  await modelId.fill(primary.modelId)
  await expect(editor.getByText(/自动识别：支持图片（连接返回的模型列表）/)).toBeVisible()
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  await app.close(); await launch(); await openSession(page, '当前会话')
  expect((await load()).global.models.find(m => m.id === primaryId)).toEqual(primary)
  await page.getByLabel('选择本地图片').setInputFiles('apps/desktop/src/renderer/public/app-icon.png')
  await expect(page.getByAltText('待发送图片 1')).toBeVisible()
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByAltText('消息附图 1')).toBeVisible(); await idle()
  expect((await load()).runs[0].requests[0].payloadJson).toContain('image_url')
  const preview = () => page.evaluate(async (sessionId) => {
    const { session } = await window.chatsupiChat.load(sessionId)
    return window.chatsupiChat.previewInput({ type: 'generate', sessionId, version: session!.version })
  }, sessionId)
  expect((await preview()).ok).toBe(true)
  await chooseSessionModel(backupId)
  expect(await preview()).toMatchObject({ ok: false, error: expect.stringContaining('支持图片输入') })
  await chooseSessionModel(primaryId)
  expect(lists).toHaveLength(1)
  listMode = 'denied'
  const refresh = () => page.evaluate(id => window.chatsupiChat.connectionModels(id), primary.connectionId)
  await expect(refresh()).rejects.toThrow('HTTP 401')
  expect((await preview()).ok).toBe(true)
  listMode = 'empty'
  await refresh()
  expect(await preview()).toMatchObject({ ok: false, error: expect.stringContaining('支持图片输入') })
})

test('同一连接批量添加、手填和复制模型配置，生成参数可独立调整并持久化', async () => {
  await openSettings('本地推理')
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  const available = settings.getByRole('region', { name: '可用模型', exact: true })
  await expect(available.getByRole('checkbox', { name: /现有模型/ })).toBeDisabled()
  expect(lists).toHaveLength(1); expect(lists[0].path).toBe('/v1/models'); expect(lists[0].headers.authorization).toBeUndefined()
  const batch = available.getByRole('combobox', { name: '上限未知时的最大输出', exact: true })
  await expect(batch).toHaveCount(0)
  const selectAll = available.getByRole('button', { name: '全选筛选结果', exact: true })
  const addOne = available.getByRole('button', { name: '添加所选模型 (1)', exact: true })
  await available.getByRole('checkbox', { name: /推理模型/ }).check()
  await expect(batch).toHaveValue('32768')
  await addOne.scrollIntoViewIfNeeded()
  const [allBox, batchBox, addBox] = await Promise.all([selectAll.boundingBox(), batch.boundingBox(), addOne.boundingBox()])
  const centerY = (box: NonNullable<typeof allBox>) => box.y + box.height / 2
  expect(Math.abs(centerY(allBox!) - centerY(addBox!))).toBeLessThanOrEqual(1)
  expect(Math.abs(centerY(batchBox!) - centerY(addBox!))).toBeLessThanOrEqual(1)
  await captureWindow(app, test.info().outputPath('provider-models-available.png'))
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const size = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640)); await page.setViewportSize({ width: 480, height: 640 })
  await selectAll.press('Tab')
  await expect(batch).toBeFocused()
  await batch.press('Tab')
  await expect(addOne).toBeFocused()
  expect(await available.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('provider-models-available-480.png'))
  await addOne.press('Enter')
  await expect(batch).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setSize(width, height), size); await page.setViewportSize(viewport)
  await available.getByRole('checkbox', { name: /快速模型/ }).check()
  await available.getByRole('checkbox', { name: /中转同名模型/ }).check()
  await batch.selectOption('65536')
  await available.getByRole('button', { name: '添加所选模型 (2)', exact: true }).click()
  await expect(settings.getByRole('region', { name: /^模型配置 / })).toHaveCount(5)
  await expect(settings.getByLabel('供应商模型 ID')).toHaveCount(0)
  await expect(available.getByRole('checkbox', { name: /推理模型/ })).toBeDisabled()
  const original = settings.getByRole('region', { name: '模型配置 日常模型', exact: true })
  await expect(original.getByLabel('最大输出 Token', { exact: true })).not.toBeVisible()
  await original.getByRole('button', { expanded: false }).click()
  await original.getByText('生成参数', { exact: true }).click()
  await original.getByText('模型能力与思考', { exact: true }).click()
  await original.getByLabel('Temperature（留空使用供应商默认）', { exact: true }).fill('0.7')
  await original.getByText('模型能力（可选）', { exact: true }).click()
  await expect(original.getByRole('combobox', { name: '图片输入', exact: true })).toHaveValue('auto')
  await original.getByRole('combobox', { name: '图片输入', exact: true }).selectOption({ label: '支持图片' })
  await original.getByRole('button', { name: '复制配置', exact: true }).click()
  const copy = settings.getByRole('region', { name: '模型配置 日常模型 副本', exact: true })
  await copy.getByText('生成参数', { exact: true }).click()
  await copy.getByText('模型能力与思考', { exact: true }).click()
  await expect(copy.getByLabel('最大输出 Token', { exact: true })).toHaveValue('256')
  await expect(copy.getByLabel('Temperature（留空使用供应商默认）', { exact: true })).toHaveValue('0.7')
  await copy.getByLabel('最大输出 Token', { exact: true }).fill('640')
  await copy.getByText('模型能力（可选）', { exact: true }).click()
  await expect(copy.getByRole('combobox', { name: '图片输入', exact: true })).toHaveValue('yes')
  await copy.getByRole('combobox', { name: '图片输入', exact: true }).selectOption({ label: '仅文本' })
  await settings.getByRole('button', { name: '手动添加模型', exact: true }).click()
  await settings.getByLabel('模型配置名称', { exact: true }).last().fill('私有部署')
  await settings.getByLabel('供应商模型 ID', { exact: true }).last().fill('private/deployment')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(settings.getByText('全局设置已保存', { exact: true })).toBeVisible()
  const config = (await load()).global, primary = config.models.find((model) => model.id === primaryId)!
  const added = config.models.filter((model) => model.connectionId === primary.connectionId)
  expect(added.map((model) => model.modelId)).toEqual(['test-model', 'test-model-b', 'model-b', 'gpt-4o', 'model-c', 'test-model', 'private/deployment'])
  expect(added.find((model) => model.name === '日常模型 副本')).toMatchObject({ maxTokens: 640, capabilities: { imageInput: false } })
  expect(primary.capabilities?.imageInput).toBe(true)
  expect(added.filter((model) => ['model-b', 'gpt-4o', 'model-c', 'private/deployment'].includes(model.modelId)).map((model) => model.maxTokens)).toEqual([32768, 65536, 65536, 32768])
  expect(primary.maxTokens).toBe(256); expect(primary.temperature).toBe(0.7)
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click(); await expect(settings).toHaveCount(0)
  await chooseSessionModel(added.find((model) => model.modelId === 'private/deployment')!.id)
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  expect(requests[0]).toMatchObject({ model: 'private/deployment', max_tokens: 32768 })
  await openSettings('本地推理'); await captureWindow(app, test.info().outputPath('provider-models-desktop.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640)); await page.setViewportSize({ width: 480, height: 640 })
  expect(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('provider-models-480.png'))
  const connection = settings.getByRole('combobox', { name: '选择连接', exact: true })
  await connection.selectOption({ label: '备用网关' })
  await expect(settings.getByRole('region', { name: '模型配置 备用模型', exact: true })).toBeVisible()
  await connection.selectOption(primary.connectionId)
  await settings.getByRole('region', { name: '模型配置 日常模型', exact: true }).getByRole('button', { expanded: false }).click()
  await expect(settings.getByLabel('供应商模型 ID', { exact: true })).toBeVisible()
  await captureWindow(app, test.info().outputPath('provider-models-editor-480.png'))
  await settings.getByRole('button', { name: '取消', exact: true }).click()
  await app.close(); await launch()
  expect((await load()).global.models).toEqual(config.models)
})

test('批量添加仅在选中上限未知的模型时显示快选，混选不覆盖已知上限', async () => {
  const { global: config } = await load()
  const connectionId = randomUUID()
  config.connections.push({ id: connectionId, name: '目录匹配连接', kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', authMode: 'none' })
  await command({ type: 'global.save', config })
  await app.evaluate(() => {
    const fetch = globalThis.fetch
    globalThis.fetch = (input, init) => String(input) === 'https://api.openai.com/v1/models'
      ? Promise.resolve(Response.json({ data: [{ id: 'gpt-4o' }, { id: 'not-in-catalog' }] }))
      : fetch(input, init)
  })
  await page.reload(); await openSession(page, '当前会话'); await openSettings('目录匹配连接')
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  const list = settings.getByRole('region', { name: '可用模型', exact: true })
  const known = list.getByRole('checkbox', { name: 'gpt-4o', exact: true })
  const unknown = list.getByRole('checkbox', { name: 'not-in-catalog', exact: true })
  const batch = list.getByRole('combobox', { name: '上限未知时的最大输出', exact: true })
  await known.check()
  await expect(batch).toHaveCount(0)
  await unknown.check()
  await expect(batch).toHaveValue('32768')
  await unknown.uncheck()
  await expect(batch).toHaveCount(0)
  await unknown.check()
  await batch.selectOption('65536')
  await list.getByRole('button', { name: '添加所选模型 (2)', exact: true }).click()
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  const added = (await load()).global.models.filter((model) => model.connectionId === connectionId)
  expect(added.map(({ modelId, maxTokens }) => ({ modelId, maxTokens }))).toEqual([
    { modelId: 'gpt-4o', maxTokens: 16384 }, { modelId: 'not-in-catalog', maxTokens: 65536 },
  ])
})

test('Gemini 可从设置保存官方连接、获取模型，并在会话中原生流式生成', async () => {
  const modelId = 'gemini-3-flash-preview'
  await app.evaluate((_electron, modelId) => {
    const fetch = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.origin !== 'https://generativelanguage.googleapis.com') return fetch(input, init)
      if (new Headers(init?.headers).get('x-goog-api-key') !== 'synthetic-gemini-key') return new Response(null, { status: 401 })
      if (url.pathname === '/v1beta/models') return Response.json({ models: [
        { name: `models/${modelId}`, displayName: 'Gemini Flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embedding-only', supportedGenerationMethods: ['embedContent'] },
      ] })
      if (url.pathname !== `/v1beta/models/${modelId}:streamGenerateContent` || url.searchParams.get('alt') !== 'sse') return new Response(null, { status: 404 })
      const data = { candidates: [{ content: { role: 'model', parts: [{ text: 'Gemini 原生回复' }] }, finishReason: 'STOP' }] }
      return new Response(`data: ${JSON.stringify(data)}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }
  }, modelId)
  await openSettings()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '添加连接', exact: true }).click()
  await settings.getByRole('combobox', { name: '接入方式', exact: true }).selectOption('google-gemini')
  await expect(settings.getByLabel('接口地址', { exact: true })).toHaveCount(0)
  await settings.getByLabel('连接名称', { exact: true }).fill('Gemini 官方')
  await settings.getByLabel('API Key', { exact: true }).fill('synthetic-gemini-key')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  const list = settings.getByRole('region', { name: '可用模型', exact: true })
  await list.getByRole('checkbox', { name: /Gemini Flash/ }).check()
  await expect(list.getByText('embedding-only')).toHaveCount(0)
  await list.getByRole('button', { name: '添加所选模型 (1)', exact: true }).click()
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  const { global } = await load()
  const model = global.models.find((model) => model.modelId === modelId)!
  expect(model.maxTokens).toBe(65536)
  expect(global.connections.find((connection) => connection.id === model.connectionId)).toMatchObject({ kind: 'google-gemini' })
  expect(JSON.stringify(global)).not.toContain('synthetic-gemini-key')
  await chooseSessionModel(model.id)
  await page.getByLabel('输入消息', { exact: true }).fill('测试 Gemini')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByTestId('chat-message').filter({ hasText: 'Gemini 原生回复' })).toBeVisible()
  await idle()
  const run = (await load()).runs[0]
  expect(run.status).toBe('succeeded')
  expect(JSON.parse(run.requests[0].payloadJson)).toMatchObject({ contents: [{ role: 'user', parts: [{ text: '测试 Gemini' }] }] })
  expect(run.requests[0].payloadJson).not.toContain('synthetic-gemini-key')
})

test('OpenCode Go 从官网获取模型，用一份 Key 发送，并在重启后复用目录', async () => {
  const onlineId = 'fresh-go-catalog-model'
  const data = [goCatalogEntry('gemini-4-argon', { protocol: 'generate-content', output: 65_536 }), goCatalogEntry(onlineId, { output: 49_152 })]
  await app.evaluate((_electron, { id, data }) => {
    globalThis.fetch = async (input, init) => {
      const headers = new Headers(init?.headers)
      if (String(input) === 'https://opencode.ai/inference/go/v1/models' && !headers.has('authorization') && !headers.has('x-api-key')) {
        return Response.json({ data })
      }
      if (String(input) !== 'https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse'
          || headers.get('x-goog-api-key') !== 'synthetic-go-key' || headers.get('x-opencode-session') !== id) return new Response(null, { status: 403 })
      const reply = { candidates: [{ content: { role: 'model', parts: [{ text: 'Go 模拟回复' }] }, finishReason: 'STOP' }] }
      return new Response(`data: ${JSON.stringify(reply)}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }
  }, { id: sessionId, data })
  await openSettings()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '添加连接', exact: true }).click()
  await settings.getByRole('combobox', { name: '接入方式', exact: true }).selectOption('opencode-go')
  await settings.getByLabel('连接名称', { exact: true }).fill('我的 Go 连接')
  await settings.getByLabel('API Key', { exact: true }).fill('synthetic-go-key')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  const list = settings.getByRole('region', { name: '可用模型', exact: true })
  for (const id of ['gemini-4-argon', onlineId]) await list.getByRole('checkbox', { name: new RegExp(id, 'i') }).check()
  await list.getByRole('button', { name: '添加所选模型 (2)', exact: true }).click()
  await captureWindow(app, test.info().outputPath('opencode-go-models.png'))
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  const { global } = await load()
  expect(JSON.stringify(global)).not.toContain('synthetic-go-key')
  const connection = global.connections.find(({ kind }) => kind === 'opencode-go')!
  const added = global.models.filter(({ connectionId }) => connectionId === connection.id)
  expect(added).toHaveLength(2)
  expect(added).toContainEqual(expect.objectContaining({ modelId: onlineId, maxTokens: 49_152 }))
  await chooseSessionModel(added.find(({ modelId }) => modelId === 'gemini-4-argon')!.id)
  await page.getByLabel('输入消息', { exact: true }).fill('测试 Go')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByTestId('chat-message').filter({ hasText: 'Go 模拟回复' })).toBeVisible()
  await idle()
  expect((await load()).runs[0].status).toBe('succeeded')
  await command({ type: 'session.generate-title', sessionId })
  expect((await load()).session!.title).toBe('Go 模拟回复')

  await app.close(); await launch()
  await app.evaluate((_electron, { sessionId, onlineId }) => {
    globalThis.fetch = async (input, init) => {
      const headers = new Headers(init?.headers)
      if (String(input) !== 'https://opencode.ai/inference/go/openai/v1/chat/completions'
          || headers.get('authorization') !== 'Bearer synthetic-go-key' || headers.get('x-opencode-session') !== sessionId
          || JSON.parse(String(init?.body)).model !== onlineId) return new Response(null, { status: 403 })
      const chunk = { choices: [{ index: 0, delta: { content: '重启后使用目录模型' }, finish_reason: 'stop' }] }
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }
  }, { sessionId, onlineId })
  await openSession(page, 'Go 模拟回复')
  await chooseSessionModel(added.find(({ modelId }) => modelId === onlineId)!.id)
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect(page.getByTestId('chat-message').filter({ hasText: '重启后使用目录模型' })).toBeVisible()
  await idle()
  expect((await load()).runs[0].status).toBe('succeeded')
})

test('Vertex AI 可分别保存 Express 和 ADC 连接，Express 从内置模型开始聊天', async () => {
  const modelId = 'gemini-3.5-flash-lite'
  await app.evaluate((_electron, modelId) => {
    const fetch = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.hostname !== 'aiplatform.googleapis.com') return fetch(input, init)
      if (url.pathname !== `/v1/publishers/google/models/${modelId}:streamGenerateContent` || new Headers(init?.headers).get('x-goog-api-key') !== 'synthetic-vertex-key') return new Response(null, { status: 403 })
      const data = { candidates: [{ content: { role: 'model', parts: [{ text: 'Vertex AI 回复' }] }, finishReason: 'STOP' }] }
      return new Response(`data: ${JSON.stringify(data)}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }
  }, modelId)
  await openSettings()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const addConnection = async (name: string) => {
    await settings.getByRole('button', { name: '添加连接', exact: true }).click()
    await settings.getByRole('combobox', { name: '接入方式', exact: true }).selectOption('google-vertex')
    await settings.getByLabel('连接名称', { exact: true }).fill(name)
  }
  await addConnection('Vertex 项目')
  await settings.getByRole('combobox', { name: 'Vertex AI 鉴权方式', exact: true }).selectOption('adc')
  await settings.getByLabel('Google Cloud 项目 ID', { exact: true }).fill('chatsupi-test')
  const region = settings.getByRole('combobox', { name: 'Vertex AI 区域', exact: true })
  await region.selectOption('us-central1')
  await expect(settings.getByLabel('API Key', { exact: true })).toHaveCount(0)
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await settings.getByText('连接与凭据', { exact: true }).click()
  await expect(region).toBeEnabled()
  await expect(settings.getByLabel('Google Cloud 项目 ID', { exact: true })).toBeDisabled()
  await expect(settings.getByRole('combobox', { name: 'Vertex AI 鉴权方式', exact: true })).toBeDisabled()
  const adc = (await load()).global.connections.find((connection) => connection.name === 'Vertex 项目')!
  expect(adc.vertex).toEqual({ mode: 'adc', project: 'chatsupi-test', location: 'us-central1' })
  await region.selectOption('eu')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect.poll(async () => (await load()).global.connections.find((connection) => connection.id === adc.id)?.vertex).toEqual({ mode: 'adc', project: 'chatsupi-test', location: 'eu' })
  await region.selectOption('custom')
  await settings.getByLabel('区域代码', { exact: true }).fill('asia-east1')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect.poll(async () => (await load()).global.connections.find((connection) => connection.id === adc.id)?.vertex).toEqual({ mode: 'adc', project: 'chatsupi-test', location: 'asia-east1' })
  await addConnection('Vertex Express')
  await settings.getByLabel('API Key', { exact: true }).fill('synthetic-vertex-key')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await settings.getByRole('button', { name: '查看内置模型', exact: true }).click()
  const list = settings.getByRole('region', { name: '可用模型', exact: true })
  await list.getByRole('checkbox', { name: /gemini-3\.5-flash-lite$/ }).check()
  await list.getByRole('button', { name: '添加所选模型 (1)', exact: true }).click()
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  const { global } = await load()
  expect(JSON.stringify(global)).not.toContain('synthetic-vertex-key')
  await chooseSessionModel(global.models.find((model) => model.modelId === modelId)!.id)
  await page.getByLabel('输入消息', { exact: true }).fill('测试 Vertex')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByTestId('chat-message').filter({ hasText: 'Vertex AI 回复' })).toBeVisible()
  await idle()
  expect((await load()).runs[0].status).toBe('succeeded')
})

test('Vertex AI 失败原因仅打印到主进程 stderr，不回传鉴权信息或供应商详情', async () => {
  const modelId = 'gemini-2.5-flash'
  const key = 'synthetic-private-vertex-key'
  const selected = await configureModel(page, { provider: { kind: 'google-vertex', modelId, vertex: { mode: 'express' } }, maxTokens: 256, temperature: null })
  const connection = (await load()).global.models.find((model) => model.id === selected)!.connectionId
  await command({ type: 'connection.key', connectionId: connection, key })
  await app.evaluate((_electron, key) => {
    const fetch = globalThis.fetch
    globalThis.fetch = async (input, init) => String(input).startsWith('https://aiplatform.googleapis.com/')
      ? Response.json({ error: { code: 403, message: `当前项目未获准调用模型；${key}`, status: 'PERMISSION_DENIED' } }, { status: 403 })
      : fetch(input, init)
  }, key)
  let stderr = ''
  const append = (chunk: Buffer) => { stderr += chunk.toString() }
  const stream = app.process().stderr!
  stream.on('data', append)
  try {
    await page.reload(); await openSession(page, '当前会话'); await chooseSessionModel(selected)
    await page.getByLabel('输入消息', { exact: true }).fill('测试失败')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect.poll(() => stderr).toContain('PERMISSION_DENIED')
    await idle()
    const lines = stderr.split(/\r?\n/).filter((line) => line.includes('[ChatsuPi 模型请求失败]'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('"provider":"google-vertex"')
    expect(lines[0]).toContain('"model":"gemini-2.5-flash"')
    expect(lines[0]).toContain('403')
    expect(lines[0]).toContain('当前项目未获准调用模型')
    expect(stderr).not.toContain(key)
    const run = (await load()).runs[0]
    expect(run.status).toBe('failed')
    expect(run.error).toContain('HTTP 403')
    expect(JSON.stringify(run)).not.toMatch(/PERMISSION_DENIED|synthetic-private-vertex-key/)
  } finally { stream.off('data', append) }
})

test('保存请求代理后模型列表和流式生成经过本机 HTTP 代理，清空后恢复默认网络', async () => {
  const routed: { method?: string; url?: string }[] = []
  let finishReply: (() => void) | undefined
  const proxy = createServer((request, response) => {
    routed.push({ method: request.method, url: request.url })
    if (request.method === 'GET') {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ data: [{ id: 'proxied-model' }] }))
      return
    }
    request.resume()
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const data = { id: 'proxy', object: 'chat.completion.chunk', model: 'test-model', choices: [{ index: 0, delta: { content: '经过代理的回复' }, finish_reason: null }] }
    response.write(`data: ${JSON.stringify(data)}\n\n`)
    const stop = { ...data, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
    finishReply = () => response.end(`data: ${JSON.stringify(stop)}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done))
  const address = proxy.address(); if (!address || typeof address === 'string') throw new Error('代理测试没有端口')
  const proxyUrl = `http://127.0.0.1:${address.port}`
  try {
    await openSettings('本地推理')
    const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
    const proxyInput = settings.getByLabel('请求代理', { exact: true })
    await settings.getByText('连接与凭据', { exact: true }).click()
    await settings.getByText('高级连接设置', { exact: true }).click()
    await proxyInput.fill(proxyUrl)
    await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
    await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
    await expect(settings.getByRole('checkbox', { name: 'proxied-model', exact: true })).toBeVisible()
    await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
    await page.getByRole('button', { name: '生成回复', exact: true }).click()
    await expect(page.getByText('经过代理的回复', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '停止生成', exact: true })).toBeVisible()
    finishReply!()
    await idle()
    await expect(page.getByTestId('chat-message').filter({ hasText: '经过代理的回复' })).toBeVisible()
    expect(routed).toEqual([{ method: 'GET', url: `${endpoint}/models` }, { method: 'POST', url: `${endpoint}/chat/completions` }])
    expect(requests).toHaveLength(0)
    expect(lists).toHaveLength(0)

    await openSettings('本地推理')
    await settings.getByText('连接与凭据', { exact: true }).click()
    await settings.getByText('高级连接设置', { exact: true }).click()
    await expect(proxyInput).toHaveValue(proxyUrl)
    await proxyInput.clear()
    await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
    await page.getByLabel('输入消息', { exact: true }).fill('恢复默认网络')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByTestId('chat-message').filter({ hasText: 'test-model 的回复' })).toBeVisible()
    expect(requests).toHaveLength(1)
    expect(routed).toHaveLength(2)
  } finally {
    proxy.closeAllConnections()
    await new Promise<void>((done) => proxy.close(() => done()))
  }
})

test('Vertex AI 通过代理向官方域名建立 CONNECT，代理拒绝时不改走直连', async () => {
  const targets: string[] = []
  const proxy = createServer()
  proxy.on('connect', (request, socket) => {
    targets.push(request.url!)
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
  })
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done))
  const address = proxy.address(); if (!address || typeof address === 'string') throw new Error('代理测试没有端口')
  try {
    const modelId = 'gemini-2.5-flash'
    const selected = await configureModel(page, { provider: { kind: 'google-vertex', modelId, vertex: { mode: 'express' } }, maxTokens: 256, temperature: null })
    const { global: config } = await load()
    const connection = config.connections.find((connection) => connection.id === config.models.find((model) => model.id === selected)!.connectionId)!
    connection.proxyUrl = `http://127.0.0.1:${address.port}`
    await command({ type: 'global.save', config })
    await command({ type: 'connection.key', connectionId: connection.id, key: 'synthetic-vertex-key' })
    // 测试允许真实 CONNECT 到本机，不向 Google 发送请求。
    await app.evaluate(() => {
      const transport = globalThis.fetch
      globalThis.fetch = (input, init) => {
        if (String(input).startsWith('https://aiplatform.googleapis.com/') && (!init || !('dispatcher' in init))) {
          throw new Error('测试禁止直接连接 Vertex AI')
        }
        return transport(input, init)
      }
    })
    let stderr = ''
    const append = (chunk: Buffer) => { stderr += chunk.toString() }
    const stream = app.process().stderr!
    stream.on('data', append)
    try {
      await page.reload(); await openSession(page, '当前会话'); await chooseSessionModel(selected)
      await page.getByLabel('输入消息', { exact: true }).fill('测试 Vertex 代理')
      await page.getByRole('button', { name: '发送', exact: true }).click()
      await expect.poll(() => stderr).toContain('502')
      await idle()
      expect(targets).toEqual(['aiplatform.googleapis.com:443'])
      expect((await load()).runs[0].status).toBe('failed')
      expect(stderr).toContain('"network":"proxy"')
      expect(stderr).not.toContain('测试禁止直接连接')
    } finally { stream.off('data', append) }
  } finally {
    proxy.closeAllConnections()
    await new Promise<void>((done) => proxy.close(() => done()))
  }
})

test('手动添加按模型 ID 更新输出预填，手动改过的值不再跟随目录', async () => {
  await openSettings()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '添加连接', exact: true }).click()
  await settings.getByRole('combobox', { name: '接入方式', exact: true }).selectOption('anthropic')
  await settings.getByRole('button', { name: '手动添加模型', exact: true }).click()
  const profile = settings.getByRole('region', { name: '模型配置 新模型配置', exact: true })
  await profile.getByText('生成参数', { exact: true }).click()
  const max = profile.getByLabel('最大输出 Token', { exact: true })
  const id = profile.getByLabel('供应商模型 ID', { exact: true })
  const presets = profile.getByRole('combobox', { name: '最大输出 Token 快选', exact: true })
  await expect(max).toHaveValue('32768')
  await expect(presets).toHaveCount(0)
  await id.fill('claude-fable-5')
  await expect(max).toHaveValue('128000')
  await expect(presets).toHaveCount(0)
  await settings.getByRole('button', { name: '运行预算', exact: true }).click()
  await settings.getByRole('button', { name: '模型配置', exact: true }).click()
  await settings.getByRole('complementary', { name: '连接列表', exact: true }).getByRole('button', { name: /新连接/ }).click()
  await profile.getByRole('button', { expanded: false }).click()
  await profile.getByText('生成参数', { exact: true }).click()
  await profile.getByText('模型能力与思考', { exact: true }).click()
  await id.fill('unlisted')
  await expect(max).toHaveValue('32768')
  await profile.getByText('模型能力（可选）', { exact: true }).click()
  const manualLimit = profile.getByLabel('模型输出能力上限 Token', { exact: true })
  await manualLimit.fill('12000')
  await expect(max).toHaveValue('12000')
  await expect(presets).toHaveCount(0)
  await manualLimit.clear()
  await expect(max).toHaveValue('32768')
  await presets.selectOption('16384')
  await id.fill('claude-fable-5')
  await expect(max).toHaveValue('16384')
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  expect((await load()).global.models.find((model) => model.name === '新模型配置')!.maxTokens).toBe(16384)
})

test('触及输出上限时保留正文、提示调高上限，不自动重试', async () => {
  finishReason = 'length'
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  const reply = page.getByTestId('chat-message').filter({ hasText: 'test-model 的回复' })
  await expect(reply).toContainText('达到本次输出长度上限')
  await expect(reply).toContainText('最大输出 Token')
  const state = await load()
  const partial = state.session!.messages.at(-1)!
  expect(partial).toMatchObject({ text: 'test-model 的回复', status: 'failed' })
  expect(state.session!.context.entries).toContainEqual(expect.objectContaining({ source: { kind: 'message', messageId: partial.id }, enabled: false }))
  expect(requests).toHaveLength(1)
  await page.reload(); await openSession(page, '当前会话')
  await expect(reply).toContainText('达到本次输出长度上限')
  expect((await load()).session!.messages.at(-1)).toEqual(partial)
  expect(requests).toHaveLength(1)
})

test('删除当前会话引用的非默认模型后仍可编辑草稿，取消切换不会保存', async () => {
  const before = await load(), session = before.session!
  await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings, modelProfileId: alternateId } })
  await page.reload(); await openSession(page, '当前会话'); await openSettings('本地推理')
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const profile = settings.getByRole('region', { name: '模型配置 深度模型', exact: true })
  await profile.getByRole('button', { expanded: false }).click()
  await profile.getByRole('button', { name: '删除模型配置', exact: true }).click()
  await settings.getByRole('button', { name: '运行预算', exact: true }).click()
  await settings.getByRole('button', { name: '模型配置', exact: true }).click()
  await settings.getByRole('button', { name: /本地推理/ }).click()
  await expect(settings.getByRole('region', { name: /^模型配置 / })).toHaveCount(1)
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  const replacement = page.getByRole('dialog', { name: '为受影响的会话选择替代模型' })
  await expect(replacement.getByRole('list', { name: '受影响的会话' })).toContainText('当前会话')
  await replacement.getByRole('button', { name: '取消', exact: true }).click()
  expect((await load()).global).toEqual(before.global)
  await settings.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true }).getByRole('button', { name: '放弃修改', exact: true }).click()
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  await page.getByRole('tab', { name: '模型与人设', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '会话设置', exact: true }).getByRole('combobox', { name: '使用模型', exact: true })).toHaveValue(alternateId)
})

test('更换兼容接口地址不沿用旧密钥或待保存密钥，模型和会话引用保持不变', async () => {
  const before = await load()
  const original = before.global.connections.find(c => c.name === '备用网关')!
  expect(before.connectionCredentials[original.id]).toBe(true)
  const session = before.session!
  await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings, modelProfileId: backupId } })
  await page.reload(); await openSession(page, '当前会话'); await openSettings('备用网关')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('连接与凭据').click()
  const key = page.getByLabel('API Key', { exact: true })
  await key.fill('synthetic-unsaved-key')
  await button('更换地址').click()
  await page.getByLabel('新接口地址').fill(endpoint.replace('/v1', '/new/v1'))
  await button('使用新地址').click()
  await expect(key).toHaveValue('')
  await expect(button('获取模型列表')).toBeDisabled()
  expect((await load()).global).toEqual(before.global)
  await button('保存并继续').click()
  await expect(button('连接与凭据')).toBeVisible()
  const updated = await load()
  const next = updated.global.connections.find(c => c.name === original.name)!
  expect(next.id).not.toBe(original.id)
  expect(updated.connectionCredentials[next.id]).toBe(false)
  expect(updated.global.models.find(m => m.id === backupId)?.connectionId).toBe(next.id)
  expect(updated.session!.settings.modelProfileId).toBe(backupId)
  expect(lists).toHaveLength(0)
  await key.fill('synthetic-new-key')
  await button('保存凭据').click()
  await button('获取模型列表').click()
  await expect.poll(() => lists.length).toBe(1)
  expect(lists[0].path).toBe('/new/v1/models')
  expect(lists[0].headers.authorization).toBe('Bearer synthetic-new-key')
})

test('配置保存成功但凭据失败时说明部分结果，修正后可重试且保留旧凭据', async () => {
  await openSettings('备用网关')
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByText('连接与凭据', { exact: false }).click()
  await settings.getByLabel('连接名称', { exact: true }).fill('备用网关已更新')
  await settings.getByLabel('API Key', { exact: true }).fill('x'.repeat(4097))
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(settings.getByRole('alert')).toContainText('全局设置已保存，但“备用网关已更新”的凭据未保存')
  const state = await load(), connection = state.global.connections.find((connection) => connection.name === '备用网关已更新')!
  expect(state.connectionCredentials[connection.id]).toBe(true)
  await page.evaluate((id) => window.chatsupiChat.connectionModels(id), connection.id)
  expect(lists.at(-1)!.headers.authorization).toBe('Bearer synthetic-provider-private-key')
  await settings.getByLabel('API Key', { exact: true }).fill('synthetic-provider-replacement-key')
  await settings.getByRole('button', { name: '保存凭据', exact: true }).click()
  await expect(settings.getByLabel('API Key', { exact: true })).toHaveValue('')
  await expect(settings.getByRole('alert')).toHaveCount(0)
  await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  await expect(settings.getByRole('region', { name: '可用模型', exact: true })).toBeVisible()
  expect(lists.at(-1)!.headers.authorization).toBe('Bearer synthetic-provider-replacement-key')
  expect(JSON.stringify(await load())).not.toContain('synthetic-provider-replacement-key')
})

test('新连接与 Key 可一起保存，列表使用所属凭据，失败后仍能手填且不跟随重定向', async () => {
  await openSettings()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '添加连接', exact: true }).click()
  await settings.getByLabel('连接名称', { exact: true }).fill('新网关')
  const address = settings.getByLabel('接口地址', { exact: true })
  const consent = settings.getByRole('checkbox', { name: /明确允许远程 HTTP/ })
  await address.fill('http://example.invalid/v1')
  await expect(consent).toBeVisible()
  await expect(consent).not.toBeChecked()
  await address.fill(endpoint.replace('/v1', '/new/v1'))
  await expect(consent).toBeHidden()
  await settings.getByLabel('API Key', { exact: true }).fill('synthetic-provider-private-key')
  await expect(settings.getByRole('button', { name: '获取模型列表', exact: true })).toBeHidden()
  await expect(settings.getByLabel('请求代理', { exact: true })).toBeHidden()
  await expect(settings.getByLabel('API Key', { exact: true })).toBeInViewport()
  await expect(settings.getByRole('button', { name: '保存全局设置' })).toBeHidden()
  await captureWindow(app, test.info().outputPath('new-connection.png'))
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(settings.getByRole('button', { name: '获取模型列表', exact: true })).toBeEnabled()
  await expect(settings.getByLabel('API Key', { exact: true })).toHaveValue('')
  await expect(settings.getByText('Key 已保存', { exact: true })).toBeVisible()
  await expect(settings.getByRole('button', { name: '连接与凭据' })).toHaveAttribute('aria-expanded', 'false')
  listMode = 'denied'; await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  await expect(settings.getByRole('alert')).toContainText('HTTP 401'); await expect(settings.getByRole('alert')).not.toContainText('synthetic-provider-private-key')
  expect(lists[0].headers.authorization).toBe('Bearer synthetic-provider-private-key'); expect(lists[0].path).toBe('/new/v1/models')
  listMode = 'redirect'; await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  await expect(settings.getByRole('alert')).toContainText('无法获取模型列表'); expect(lists).toHaveLength(2)
  listMode = 'invalid'; await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  await expect(settings.getByRole('alert')).toContainText('模型列表格式不合法'); await expect(settings).not.toContainText('synthetic-provider-private-key')
  listMode = 'empty'; await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  await expect(settings).toContainText('接口未返回可用模型')
  await settings.getByRole('button', { name: '手动添加模型', exact: true }).click()
  await settings.getByLabel('供应商模型 ID', { exact: true }).fill('gateway-only')
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click(); await expect(settings).toHaveCount(0)
  const state = await load(), saved = state.global.connections.find((connection) => connection.name === '新网关')!
  expect(state.connectionCredentials[saved.id]).toBe(true)
  expect(state.global.models.find((model) => model.modelId === 'gateway-only')!.connectionId).toBe(saved.id)
  expect(JSON.stringify(state)).not.toContain('synthetic-provider-private-key')
  expect(await readFile(join(profile, 'config/global/config.json'), 'utf8')).not.toContain('synthetic-provider-private-key')
  await expect(page.evaluate((id) => window.chatsupiChat.connectionModels(id), randomUUID())).rejects.toThrow('全局连接不存在')
})
