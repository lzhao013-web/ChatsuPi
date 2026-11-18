import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'

let app: ElectronApplication, page: Page, profile: string, endpoint: string, sessionId: string, otherSessionId: string
let primaryId: string, alternateId: string, backupId: string, initialMaxTokens: number
let server: ReturnType<typeof createServer>, requests: { path: string; model: string; max_tokens: number; headers: IncomingHttpHeaders }[]
let lists: { path: string; headers: IncomingHttpHeaders }[], listMode: 'ok' | 'empty' | 'denied' | 'invalid' | 'redirect', hold: boolean, release: (() => void) | undefined
const load = (id: string | null = sessionId): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), id)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE; delete env.CHATSUPI_ENABLE_PROBE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow(); await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
async function idle() { await expect.poll(async () => (await load()).active.length).toBe(0) }
async function openSettings() { await page.getByRole('button', { name: '全局设置', exact: true }).click() }
async function chooseSessionModel(modelProfileId: string) {
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '会话设置', exact: true })
  await settings.getByRole('combobox', { name: '使用模型', exact: true }).selectOption(modelProfileId)
  await settings.getByRole('button', { name: '保存会话设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-models-')); requests = []; lists = []; listMode = 'ok'; hold = false; release = undefined
  server = createServer(async (request, response) => {
    if (request.method === 'GET') {
      lists.push({ path: request.url!, headers: request.headers })
      if (listMode === 'redirect') { response.writeHead(302, { location: '/untrusted' }); response.end(); return }
      if (listMode === 'denied') { response.writeHead(401); response.end('synthetic-provider-private-key'); return }
      if (listMode === 'invalid') { response.end('synthetic-provider-private-key'); return }
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ data: listMode === 'empty' ? [] : [{ id: 'test-model', name: '现有模型' }, { id: 'model-b', name: '推理模型' }, { id: 'model-c', name: '快速模型' }, { id: 'model-b' }] })); return
    }
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const input = JSON.parse(Buffer.concat(chunks).toString())
    requests.push({ path: request.url!, model: input.model, max_tokens: input.max_tokens, headers: request.headers })
    if (hold) await new Promise<void>((done) => { release = done; response.once('close', done) })
    if (response.destroyed) return
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`data: ${JSON.stringify({ id: 'models', object: 'chat.completion.chunk', model: input.model, choices: [{ index: 0, delta: { role: 'assistant', content: `${input.model} 的回复` }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('没有端口')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  await launch()
  const initial = (await load(null)).global
  initialMaxTokens = initial.models.find((model) => model.id === initial.defaultModelProfileId)!.maxTokens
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
  await page.reload(); await page.getByRole('button', { name: '当前会话', exact: true }).click()
})
test.afterEach(async () => {
  release?.(); await app.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('首次初始化默认输出为8192，重启保留已保存模型的独立参数', async () => {
  expect(initialMaxTokens).toBe(8192)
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
  config.models.find((model) => model.id === alternateId)!.modelId = longModelId
  await command({ type: 'global.save', config })
  await page.reload(); await page.getByRole('button', { name: '当前会话', exact: true }).click()

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  const input = page.getByLabel('输入消息', { exact: true })
  await input.fill('保留这份草稿')
  const trigger = page.getByRole('button', { name: '切换模型：test-model', exact: true })
  await expect(trigger).toHaveText('test-model')
  const picker = page.getByRole('group', { name: '选择会话模型', exact: true })
  await input.press('Tab')
  await page.keyboard.press('Tab')
  await expect(trigger).toBeFocused()
  await trigger.press('Enter')
  const current = picker.getByRole('button', { name: 'test-model 本地推理 · 日常模型', exact: true })
  await expect(current).toBeFocused()
  await expect(current).toHaveAttribute('aria-current', 'true')
  await expect(picker.getByRole('button', { name: 'test-model 备用网关 · 备用模型', exact: true })).not.toHaveAttribute('aria-current', 'true')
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
  const choice = picker.getByRole('button', { name: `${longModelId} 本地推理 · 深度模型`, exact: true })
  await expect(choice).toBeFocused()
  await page.keyboard.press('Enter')

  const selected = page.getByRole('button', { name: `切换模型：${longModelId}`, exact: true })
  await expect(selected).toHaveText(longModelId)
  await expect(selected).toHaveAttribute('title', `当前模型：${longModelId}`)
  await expect(selected).toBeEnabled()
  await expect(selected).toBeFocused()
  await expect(picker).toBeHidden()
  await expect(input).toHaveValue('保留这份草稿')
  const after = await load()
  expect(after.session!.settings).toEqual({ ...before.session!.settings, modelProfileId: alternateId })
  expect(after.session!.messages).toEqual(before.session!.messages)
  expect(after.runs).toEqual(before.runs)
  expect((await load(otherSessionId)).session).toEqual(other)
  expect(requests).toHaveLength(1)
  const submit = page.getByRole('button', { name: '发送', exact: true })
  const [modelBox, submitBox] = await Promise.all([selected.boundingBox(), submit.boundingBox()])
  expect(modelBox!.x + modelBox!.width + 6).toBeCloseTo(submitBox!.x)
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
  await page.getByRole('button', { name: '当前会话', exact: true }).click()
  await expect(selected).toBeEnabled()
})

test('输入区提示合并显示，缺少模型凭据时可直接打开当前连接配置', async () => {
  const notice = page.getByRole('region', { name: '输入区提示', exact: true })
  const info = page.getByRole('button', { name: '输入区提示', exact: true })
  const blocked = page.getByRole('button', { name: '缺少模型凭据', exact: true })
  const meter = page.getByTestId('context-usage').locator('summary .context-meter')
  await expect(meter).toHaveCSS('width', '72px')
  await expect(info).toHaveCount(0)
  await expect(blocked).toHaveCount(0)
  const before = await load()
  const backup = before.global.models.find((model) => model.id === backupId)!
  backup.modelId = 'provider/backup-model-with-a-long-deployment-name'
  await command({ type: 'global.save', config: before.global })
  await command({ type: 'connection.key', connectionId: backup.connectionId, key: '' })
  const entity = before.entities.find((item) => item.id === before.session!.entityId)!
  const instanceId = randomUUID()
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [], instances: [
    ...entity.instances, { instanceId, moduleId: 'file-tools', name: '本地资料', configVersion: 2, enabled: true, config: { read: true, list: true, search: false } },
  ] })
  const session = (await load()).session!
  await command({ type: 'module.include', sessionId, version: session.version, instanceId })
  await page.reload(); await page.getByRole('button', { name: '当前会话', exact: true }).click()
  await chooseSessionModel(backupId)
  await expect(blocked).toBeVisible()
  await expect(meter).toHaveCSS('width', '72px')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  const constrainedWidth = (await meter.boundingBox())!.width
  expect(constrainedWidth).toBeLessThan(72)
  expect(constrainedWidth).toBeGreaterThanOrEqual(36)
  const modelPicker = page.getByRole('button', { name: `切换模型：${backup.modelId}`, exact: true })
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
  await expect(notice.getByRole('listitem')).toHaveCount(2)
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
  await expect(meter).toHaveCSS('width', '72px')
  await expect(submit).toBeEnabled()
  await expect(draft).toHaveValue('保留草稿')
  await info.click()
  await expect(notice.getByRole('heading', { name: '未配置的工具不会提供给模型', exact: true })).toBeVisible()
  await expect(notice.getByRole('listitem')).toHaveCount(2)
  await expect(notice.getByText('读取文本文件', { exact: true })).toBeVisible()
  await expect(notice.getByText('列出目录', { exact: true })).toBeVisible()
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
  await expect(settings.getByRole('combobox', { name: '使用模型', exact: true })).toBeDisabled()
  await expect(settings.getByRole('combobox', { name: '使用用户人设', exact: true })).toBeDisabled()
  await expect(settings.getByLabel('本会话工作目录', { exact: true })).toBeDisabled()
  await expect(settings.getByRole('button', { name: '保存会话设置', exact: true })).toBeDisabled()
  await expect(settings).toContainText('请先结束当前运行')
  await settings.getByRole('button', { name: '关闭编辑器', exact: true }).click()
  const current = (await load()).session!
  await expect(command({ type: 'session.settings', sessionId, version: current.version, settings: { ...current.settings, modelProfileId: primaryId } })).rejects.toThrow('运行')
  expect(requests[2]).toMatchObject({ path: '/other/v1/chat/completions', model: 'test-model', max_tokens: 512 })
  expect(requests[2].headers.authorization).toBe('Bearer synthetic-provider-private-key')
  hold = false; release!(); await idle()
  await app.close(); await launch(); await page.getByRole('button', { name: '当前会话', exact: true }).click()
  expect((await load()).session!.settings.modelProfileId).toBe(backupId)
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  const reopened = page.getByRole('dialog', { name: '会话设置', exact: true })
  await expect(reopened.getByRole('combobox', { name: '使用模型', exact: true })).toHaveValue(backupId)
  await expect(reopened.getByRole('combobox', { name: '使用用户人设', exact: true })).toBeEnabled()
  await expect(reopened.getByLabel('本会话工作目录', { exact: true })).toBeEnabled()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640)); await page.setViewportSize({ width: 480, height: 640 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('session-model-settings-480.png'))
  await reopened.getByRole('button', { name: '取消', exact: true }).click(); await expect(reopened).toHaveCount(0)
})

test('同一连接批量添加、手填和复制模型配置，生成参数可独立调整并持久化', async () => {
  await openSettings()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '获取模型列表', exact: true }).click()
  const available = settings.getByRole('region', { name: '可用模型', exact: true })
  await expect(available.getByRole('checkbox', { name: /现有模型/ })).toBeDisabled()
  expect(lists).toHaveLength(1); expect(lists[0].path).toBe('/v1/models'); expect(lists[0].headers.authorization).toBeUndefined()
  await captureWindow(app, test.info().outputPath('provider-models-available.png'))
  await available.getByRole('checkbox', { name: /推理模型/ }).check(); await available.getByRole('checkbox', { name: /快速模型/ }).check()
  await available.getByRole('button', { name: '添加所选模型 (2)', exact: true }).click()
  await expect(settings.getByLabel('供应商模型 ID', { exact: true })).toHaveCount(4)
  await expect(available.getByRole('checkbox', { name: /推理模型/ })).toBeDisabled()
  const original = settings.getByRole('region', { name: '模型配置 日常模型', exact: true })
  await expect(original.getByLabel('最大输出 Token', { exact: true })).not.toBeVisible()
  await original.getByText('生成参数与模型能力', { exact: true }).click()
  await original.getByLabel('Temperature（留空使用供应商默认）', { exact: true }).fill('0.7')
  await original.getByRole('button', { name: '复制配置', exact: true }).click()
  const copy = settings.getByRole('region', { name: '模型配置 日常模型 副本', exact: true })
  await copy.getByText('生成参数与模型能力', { exact: true }).click()
  await expect(copy.getByLabel('最大输出 Token', { exact: true })).toHaveValue('256')
  await expect(copy.getByLabel('Temperature（留空使用供应商默认）', { exact: true })).toHaveValue('0.7')
  await copy.getByLabel('最大输出 Token', { exact: true }).fill('640')
  await settings.getByRole('button', { name: '手动添加模型', exact: true }).click()
  await settings.getByLabel('模型配置名称', { exact: true }).last().fill('私有部署')
  await settings.getByLabel('供应商模型 ID', { exact: true }).last().fill('private/deployment')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(settings.getByRole('button', { name: '保存并继续', exact: true })).toBeEnabled()
  const config = (await load()).global, primary = config.models.find((model) => model.id === primaryId)!
  const added = config.models.filter((model) => model.connectionId === primary.connectionId)
  expect(added.map((model) => model.modelId)).toEqual(['test-model', 'test-model-b', 'model-b', 'model-c', 'test-model', 'private/deployment'])
  expect(added.find((model) => model.name === '日常模型 副本')!.maxTokens).toBe(640)
  expect(added.filter((model) => ['model-b', 'model-c', 'private/deployment'].includes(model.modelId)).map((model) => model.maxTokens)).toEqual([8192, 8192, 8192])
  expect(primary.maxTokens).toBe(256); expect(primary.temperature).toBe(0.7)
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click(); await expect(settings).toHaveCount(0)
  await chooseSessionModel(added.find((model) => model.modelId === 'private/deployment')!.id)
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  expect(requests[0]).toMatchObject({ model: 'private/deployment', max_tokens: 8192 })
  await openSettings(); await captureWindow(app, test.info().outputPath('provider-models-desktop.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640)); await page.setViewportSize({ width: 480, height: 640 })
  expect(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('provider-models-480.png'))
  await settings.getByLabel('供应商模型 ID', { exact: true }).first().scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('provider-models-editor-480.png'))
  await settings.getByRole('button', { name: '取消', exact: true }).click()
  await app.close(); await launch()
  expect((await load()).global.models).toEqual(config.models)
})

test('删除当前会话引用的非默认模型后仍可编辑草稿，保存会明确拒绝失效引用', async () => {
  const before = await load(), session = before.session!
  await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings, modelProfileId: alternateId } })
  await page.reload(); await page.getByRole('button', { name: '当前会话', exact: true }).click(); await openSettings()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('region', { name: '模型配置 深度模型', exact: true }).getByRole('button', { name: '删除模型配置', exact: true }).click()
  await settings.getByRole('button', { name: '运行预算', exact: true }).click()
  await settings.getByRole('button', { name: '模型配置', exact: true }).click()
  await expect(settings.getByLabel('供应商模型 ID', { exact: true })).toHaveCount(1)
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings.getByRole('alert')).toContainText('会话引用的全局模型已不存在')
  expect((await load()).global).toEqual(before.global)
  page.once('dialog', (dialog) => dialog.accept()); await settings.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '会话设置', exact: true }).getByRole('combobox', { name: '使用模型', exact: true })).toHaveValue(alternateId)
})

test('配置保存成功但凭据失败时说明部分结果，修正后可重试且保留旧凭据', async () => {
  await openSettings()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('complementary', { name: '模型提供方', exact: true }).getByRole('button', { name: /备用网关/ }).click()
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
  await settings.getByLabel('接口地址', { exact: true }).fill(endpoint.replace('/v1', '/new/v1'))
  await settings.getByLabel('API Key', { exact: true }).fill('synthetic-provider-private-key')
  await expect(settings.getByRole('button', { name: '获取模型列表', exact: true })).toBeDisabled()
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(settings.getByRole('button', { name: '获取模型列表', exact: true })).toBeEnabled()
  await expect(settings.getByLabel('API Key', { exact: true })).toHaveValue('')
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
