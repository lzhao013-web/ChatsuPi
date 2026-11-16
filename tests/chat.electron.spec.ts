import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import type { ChatCommand, ChatState, Entity, ModuleEntry, Session, RunIntent, CustomEntry, ModuleMode } from '@chatsupi/core/chat-contracts'
import type { ModelSettings } from '@chatsupi/core/model'
import { captureWindow } from './fixtures/capture-window'
import { configureModel, changeDefaultPersona } from './fixtures/global-config'

let profile: string, app: ElectronApplication, page: Page
let server: ReturnType<typeof createServer>, endpoint: string
let mode: 'success' | 'hold' | 'failure' | 'silent' | 'partial-failure'
let requests: { body: { messages: { role: string; content: string }[] }; authorization: string | undefined }[]
let held: Set<ServerResponse>
const packet = (content: string, finish: string | null) => `data: ${JSON.stringify({ id: 'chat', object: 'chat.completion.chunk', created: 1, model: 'test-model', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: finish }] })}\n\n`

async function launch() {
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined))
  delete env.ELECTRON_RUN_AS_NODE; env.CHATSUPI_USER_DATA = profile
  if (test.info().title.startsWith('旧版数据库迁移')) env.CHATSUPI_ENABLE_PROBE = '1'
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
const load = (id: string | null = null): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), id)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
const connection = (): ModelSettings => ({ provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
async function session(id: string): Promise<Session> { return (await load(id)).session! }
async function setupAssistant(): Promise<{ entity: Entity; session: Session }> {
  await configureModel(page, connection())
  const result = await command({ type: 'entity.create', presetId: 'assistant', name: '技术助手' })
  if (result.kind !== 'entity') throw new Error('没有实体')
  let entity = (await load()).entities.find((item) => item.id === result.id)!
  entity.instances[0].config = { text: 'RULE_ONE' }; entity.instances[1].config = { text: 'REFERENCE_A' }
  entity.instances.push({ instanceId: randomUUID(), moduleId: 'text-reference', name: '术语说明', configVersion: 1, config: { text: 'REFERENCE_B' }, enabled: true })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  entity = (await load()).entities.find((item) => item.id === entity.id)!
  const created = await command({ type: 'session.create', entityId: entity.id, title: '会话 A' })
  if (created.kind !== 'session') throw new Error('没有会话')
  return { entity, session: await session(created.id) }
}
async function startRun(id: string, intent: RunIntent) {
  const current = await session(id)
  const result = await command({ ...intent, sessionId: id, version: current.version })
  if (result.kind !== 'run') throw new Error('没有运行')
  return result.id
}
async function waitRun(id: string, runId: string) {
  await expect.poll(async () => (await load(id)).runs.find((run) => run.id === runId)?.status).toMatch(/^(succeeded|failed|cancelled|interrupted)$/)
  return load(id)
}
async function custom(id: string, name: string, text: string, mode: ModuleMode): Promise<CustomEntry> {
  const current = await session(id)
  await command({ type: 'custom.create', sessionId: id, version: current.version, name, text, mode, enabled: true })
  return (await session(id)).context.entries.find((entry) => entry.source.kind === 'custom' && (entry as CustomEntry).name === name) as CustomEntry
}
async function sendAndWait(id: string, text: string) {
  const current = await session(id)
  const result = await command({ type: 'send', sessionId: id, version: current.version, text })
  if (result.kind !== 'run') throw new Error('没有运行')
  await expect.poll(async () => (await load(id)).runs.find((run) => run.id === result.id)?.status).not.toBe('running')
  return load(id)
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-chat-')); held = new Set(); requests = []; mode = 'success'
  server = createServer(async (request, response) => {
    const parts: Buffer[] = []; for await (const part of request) parts.push(Buffer.from(part))
    requests.push({ body: JSON.parse(Buffer.concat(parts).toString()), authorization: request.headers.authorization })
    if (mode === 'failure') { response.writeHead(503, { 'content-type': 'application/json' }); response.end('{"error":{"message":"unavailable","type":"server_error"}}'); return }
    response.writeHead(200, { 'content-type': 'text/event-stream' }); response.flushHeaders()
    if (mode !== 'silent') response.write(packet('测试助手的回复', null))
    if (mode === 'hold' || mode === 'silent') { held.add(response); response.on('close', () => held.delete(response)) }
    else if (mode === 'partial-failure') response.end(`data: ${JSON.stringify({ id: 'chat', object: 'chat.completion.chunk', model: 'test-model', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'unsupported', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`)
    else response.end(packet('', 'stop') + 'data: [DONE]\n\n')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('端口未绑定')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  if (test.info().title.startsWith('旧版数据库迁移')) {
    const executable = createRequire(import.meta.url)('electron') as string
    const seeded = spawnSync(executable, [resolve('tests/fixtures/create-legacy.mjs'), profile, endpoint], { encoding: 'utf8', timeout: 30_000, windowsHide: true })
    expect(seeded.status, seeded.stderr).toBe(0)
  }
  const oldVersion = test.info().title.match(/^v([234]) 数据库/)?.[1]
  if (oldVersion) {
    const executable = createRequire(import.meta.url)('electron') as string
    const seeded = spawnSync(executable, [resolve('tests/fixtures/create-v2.mjs'), profile, endpoint, ...(oldVersion === '2' ? [] : [`--v${oldVersion}`])], { encoding: 'utf8', timeout: 30_000, windowsHide: true })
    expect(seeded.status, seeded.stderr).toBe(0)
  }
  await launch()
})

test.afterEach(async () => {
  for (const response of held) response.destroy()
  await app.close(); server.closeAllConnections()
  await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('自动化默认隐藏窗口且不抢焦点', async () => {
  const background = process.env.CHATSUPI_TEST_BACKGROUND === '1'
  const windowState = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    return { visible: window.isVisible(), focused: window.isFocused(), offscreen: window.webContents.isOffscreen() }
  })
  expect(windowState.visible).toBe(!background)
  expect(windowState.offscreen).toBe(background)
  if (background) expect(windowState.focused).toBe(false)
})

test('完整界面：创建助手、多资料、模型设置、发送和编辑消息', async () => {
  await page.getByRole('button', { name: '创建第一个实体' }).click()
  await page.getByLabel('创建预设').selectOption('assistant')
  await page.getByLabel('实体名称').fill('界面验收助手')
  await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()
  await page.getByRole('button', { name: '配置模块', exact: true }).click()
  const instances = page.getByTestId('module-instance')
  await instances.nth(0).getByRole('button', { name: /^配置/ }).click()
  await instances.nth(1).getByRole('button', { name: /^配置/ }).click()
  await instances.nth(0).getByRole('textbox', { name: '指令正文' }).fill('RULE_UI')
  await instances.nth(1).getByRole('textbox', { name: '资料正文' }).fill('REFERENCE_UI_A')
  await page.getByRole('button', { name: '添加文本资料' }).click()
  await instances.nth(2).getByRole('textbox', { name: '实例名称' }).fill('第二份资料')
  await instances.nth(2).getByRole('textbox', { name: '资料正文' }).fill('REFERENCE_UI_B')
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  const selectedSession = (await load()).sessions[0].id
  await configureModel(page, connection(), selectedSession)
  await page.reload()
  await page.getByRole('button', { name: '对话 1', exact: true }).click()
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  await expect(page.getByLabel('使用模型')).toHaveValue((await session(selectedSession)).settings.modelProfileId)
  await page.getByRole('button', { name: '保存会话设置' }).click()
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByRole('button', { name: '未纳入 · 纳入当前会话' }).click()
  await page.getByRole('button', { name: '确认纳入', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('textbox', { name: '输入消息' }).fill('UI_QUESTION')
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('UI_QUESTION')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByTestId('chat-message')).toHaveCount(2)
  expect(requests).toHaveLength(1)
  expect(requests[0].authorization).toBeUndefined()
  expect(requests[0].body.messages.map((item) => item.role)).toEqual(['system', 'user', 'user', 'user'])
  expect(JSON.stringify(requests[0].body)).toContain('REFERENCE_UI_B')
  expect(requests[0].body.messages[0].content).toBe('RULE_UI')
  await page.getByTestId('chat-message').last().getByRole('button', { name: '编辑', exact: true }).click()
  await page.getByRole('textbox', { name: '消息正文' }).fill('用户改写后的回复')
  await page.getByRole('button', { name: '保存消息' }).click()
  await expect(page.getByTestId('chat-message').last()).toContainText('已编辑')
  await page.getByRole('textbox', { name: '输入消息' }).fill('继续核对')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByTestId('chat-message')).toHaveCount(4)
  expect(JSON.stringify(requests[1].body)).toContain('用户改写后的回复')
  await captureWindow(app, test.info().outputPath('assistant-workspace.png'))
})

test('消息编辑与重新生成只显示图标，保留提示、键盘操作和替换语义', async () => {
  const { session: current } = await setupAssistant()
  await page.reload(); await page.getByRole('button', { name: '会话 A', exact: true }).click()
  await page.getByRole('textbox', { name: '输入消息' }).fill('检查图标操作')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const messages = page.getByTestId('chat-message')
  await expect(messages).toHaveCount(2)
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeEnabled()
  const reply = messages.last(), messageId = await reply.getAttribute('data-message-id')
  const edit = reply.getByRole('button', { name: '编辑', exact: true })
  const regenerate = reply.getByRole('button', { name: '重新生成', exact: true })
  for (const [button, title] of [[edit, '编辑消息'], [regenerate, '重新生成回复']] as const) {
    await expect(button).toHaveText('')
    await expect(button.locator('svg')).toBeVisible()
    await expect(button).toHaveAttribute('title', title)
  }
  await edit.press('Enter')
  const editor = page.getByRole('dialog', { name: '编辑消息', exact: true })
  await editor.getByRole('textbox', { name: '消息正文', exact: true }).fill('通过图标改写的旧回复')
  await editor.getByRole('button', { name: '保存消息', exact: true }).click()
  await expect(reply).toContainText('通过图标改写的旧回复')
  await regenerate.press('Enter')
  await expect(reply).toContainText('测试助手的回复')
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeEnabled()
  await expect(messages).toHaveCount(2)
  await expect(reply).toHaveAttribute('data-message-id', messageId!)
  expect((await load(current.id)).session!.messages).toHaveLength(2)
  expect(requests).toHaveLength(2)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  for (const button of [edit, regenerate]) await expect(button).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('message-action-icons-480.png'))
})

test('模块覆盖、重命名调序、空覆盖、默认值及会话隔离', async () => {
  const initialized = await setupAssistant(); const entity = initialized.entity; let a = initialized.session
  const created = await command({ type: 'session.create', entityId: entity.id, title: '会话 B' })
  if (created.kind !== 'session') throw new Error('创建失败')
  const aEntry = a.context.entries[1] as ModuleEntry
  await command({ type: 'entry.save', sessionId: a.id, version: a.version, entryId: aEntry.id, override: 'ONLY_SESSION_A', enabled: true, mode: aEntry.mode })
  entity.instances[1].config = { text: 'NEW_DEFAULT_A' }; entity.instances[1].name = '重命名资料'; entity.instances.reverse()
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  expect(JSON.stringify((await load(a.id)).preview)).toContain('ONLY_SESSION_A')
  expect(JSON.stringify((await load(created.id)).preview)).toContain('NEW_DEFAULT_A')
  await sendAndWait(a.id, 'A 问题'); const snapshot = (await load(a.id)).runs[0]
  expect(requests[0].body.messages[1].content).toContain('ONLY_SESSION_A')
  expect(requests[0].body.messages[2].content).toContain('REFERENCE_B')
  a = await session(a.id)
  await command({ type: 'entry.save', sessionId: a.id, version: a.version, entryId: aEntry.id, override: '', enabled: true, mode: aEntry.mode })
  await sendAndWait(a.id, '空覆盖测试')
  expect(JSON.stringify(requests[1].body)).not.toContain('NEW_DEFAULT_A')
  expect(JSON.stringify(requests[1].body)).not.toContain('ONLY_SESSION_A')
  expect(JSON.stringify(requests[1].body)).toContain('REFERENCE_B')
  a = await session(a.id)
  await command({ type: 'module.state', sessionId: a.id, version: a.version, instanceId: aEntry.source.instanceId, state: 'disabled' })
  a = await session(a.id)
  await command({ type: 'entry.save', sessionId: a.id, version: a.version, entryId: aEntry.id, override: null, enabled: true, mode: aEntry.mode })
  await sendAndWait(a.id, '停用后恢复正文')
  expect(JSON.stringify(requests[2].body)).not.toContain('NEW_DEFAULT_A')
  expect((await load(a.id)).runs.find((run) => run.id === snapshot.id)).toEqual(snapshot)
  await app.close(); await launch()
  expect((await session(a.id)).context.instanceStates[aEntry.source.instanceId]).toBe(false)
  expect((await load(a.id)).runs.find((run) => run.id === snapshot.id)).toEqual(snapshot)
})

test('后加实例未纳入、显式纳入及移除只清理自身引用', async () => {
  const { entity, session: a } = await setupAssistant()
  const originalEntry = a.context.entries[1] as ModuleEntry
  await command({ type: 'entry.save', sessionId: a.id, version: a.version, entryId: originalEntry.id, override: 'REMOVED_OVERRIDE', enabled: true, mode: originalEntry.mode })
  await sendAndWait(a.id, '保存旧快照'); const old = (await load(a.id)).runs[0]
  const extra = { ...entity.instances[1], instanceId: randomUUID(), name: '后加资料', config: { text: 'LATER_REFERENCE' } }
  entity.instances.push(extra)
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  expect(JSON.stringify((await load(a.id)).preview)).not.toContain('LATER_REFERENCE')
  let current = await session(a.id)
  await command({ type: 'module.include', sessionId: a.id, version: current.version, instanceId: extra.instanceId })
  expect(JSON.stringify((await load(a.id)).preview)).toContain('LATER_REFERENCE')
  const freshEntity = (await load()).entities[0]
  const removed = freshEntity.instances[1].instanceId
  freshEntity.instances = freshEntity.instances.filter((item) => item.instanceId !== removed)
  await expect(command({ type: 'entity.save', ...freshEntity, confirmedRemovedIds: [], confirmedSessionIds: [] })).rejects.toThrow()
  await command({ type: 'entity.save', ...freshEntity, confirmedRemovedIds: [removed], confirmedSessionIds: [a.id] })
  current = await session(a.id)
  expect(current.context.entries.some((entry) => entry.source.kind === 'module' && entry.source.instanceId === removed)).toBe(false)
  expect(JSON.stringify((await load(a.id)).preview)).toContain('REFERENCE_B')
  expect(JSON.stringify((await load(a.id)).preview)).toContain('LATER_REFERENCE')
  expect((await load(a.id)).runs.find((run) => run.id === old.id)).toEqual(old)
  const changed = (await load()).entities[0]
  const replacement = { ...extra, instanceId: randomUUID(), name: '重新添加的同类资料', config: { text: 'REPLACEMENT_REFERENCE' } }
  changed.instances.push(replacement)
  await command({ type: 'entity.save', ...changed, confirmedRemovedIds: [], confirmedSessionIds: [] })
  current = await session(a.id)
  await command({ type: 'module.include', sessionId: a.id, version: current.version, instanceId: replacement.instanceId })
  current = await session(a.id)
  const replacementEntry = current.context.entries.find((entry) => entry.source.kind === 'module' && entry.source.instanceId === replacement.instanceId) as ModuleEntry
  expect(replacementEntry.override).toBeNull()
  expect(JSON.stringify((await load(a.id)).preview)).not.toContain('REMOVED_OVERRIDE')
})

test('运行冻结、互斥、旧消息编辑保留、部分取消默认排除及会话事件隔离', async () => {
  const { entity, session: a } = await setupAssistant()
  await sendAndWait(a.id, '原来的问题')
  const created = await command({ type: 'session.create', entityId: entity.id, title: '会话 B' })
  if (created.kind !== 'session') throw new Error('创建失败')
  mode = 'hold'
  let current = await session(a.id)
  const running = await command({ type: 'send', sessionId: a.id, version: current.version, text: '活动用户消息' })
  if (running.kind !== 'run') throw new Error('没有运行')
  await expect.poll(() => requests.length).toBe(2)
  await expect.poll(async () => (await load(a.id)).active.find((run) => run.runId === running.id)?.text).toBe('测试助手的回复')
  current = await session(a.id)
  await expect(command({ type: 'send', sessionId: a.id, version: current.version, text: '不能重复发送' })).rejects.toThrow('活动运行')
  await expect(command({ type: 'message.delete', sessionId: a.id, version: current.version, messageId: current.messages.at(-1)!.id })).rejects.toThrow('运行结束前')
  await expect(command({ type: 'session.delete', sessionId: a.id, version: current.version })).rejects.toThrow('停止运行')
  await command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: current.messages[0].id, text: '运行期间编辑旧消息', role: 'user', enabled: true })
  current = await session(a.id)
  const entry = current.context.entries[0] as ModuleEntry
  await command({ type: 'entry.save', sessionId: a.id, version: current.version, entryId: entry.id, override: 'NEXT_RUN_ONLY', enabled: true, mode: entry.mode })
  expect(JSON.stringify(requests[1].body)).not.toContain('NEXT_RUN_ONLY')
  await page.reload(); await page.getByRole('button', { name: '会话 B', exact: true }).click()
  await expect(page.getByTestId('chat-message')).toHaveCount(0)
  await command({ type: 'stop', sessionId: a.id, runId: running.id })
  await expect.poll(async () => (await load(a.id)).runs[0].status).toBe('cancelled')
  current = await session(a.id)
  expect(current.messages[0].text).toBe('运行期间编辑旧消息')
  const partial = current.messages.at(-1)!
  expect(partial.status).toBe('cancelled')
  expect(current.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === partial.id)?.enabled).toBe(false)
  await expect(page.getByTestId('chat-message')).toHaveCount(0)
  mode = 'success'; await sendAndWait(a.id, '下一次问题')
  expect(JSON.stringify(requests[2].body)).toContain('NEXT_RUN_ONLY')
  expect(JSON.stringify(requests[2].body)).toContain('运行期间编辑旧消息')
  expect((await session(a.id)).messages.filter((message) => message.text === '活动用户消息')).toHaveLength(1)
})

test('消息增删、角色与顺序持久化，历史快照不可变', async () => {
  const { session: a } = await setupAssistant()
  await sendAndWait(a.id, '历史问题')
  const snapshot = (await load(a.id)).runs[0]
  let current = await session(a.id)
  const modelMessage = current.messages[1]
  await command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: modelMessage.id, text: '手动系统文本', role: 'system', enabled: true })
  current = await session(a.id)
  await command({ type: 'message.insert', sessionId: a.id, version: current.version, text: '手动插入的消息', role: 'assistant' })
  current = await session(a.id)
  await command({ type: 'message.move', sessionId: a.id, version: current.version, messageId: current.messages.at(-1)!.id, direction: 'up' })
  current = await session(a.id)
  await command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: current.messages[0].id, text: current.messages[0].text, role: 'user', enabled: false })
  const result = await sendAndWait(a.id, '新问题')
  expect(requests[1].body.messages[0].content).toBe('RULE_ONE\n\n手动系统文本')
  expect(JSON.stringify(requests[1].body)).not.toContain('历史问题')
  expect(JSON.stringify(requests[1].body)).toContain('手动插入的消息')
  expect(result.session!.messages.find((message) => message.id === modelMessage.id)?.author).toBe('model')
  current = result.session!
  await command({ type: 'message.delete', sessionId: a.id, version: current.version, messageId: modelMessage.id })
  expect((await load(a.id)).runs.find((run) => run.id === snapshot.id)).toEqual(snapshot)
})

test('界面覆盖与恢复默认保留独立启停状态', async () => {
  const { session: a } = await setupAssistant()
  await page.reload()
  await page.getByRole('navigation').getByRole('button', { name: '技术助手', exact: true }).click()
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  const entry = page.getByTestId('context-entry').filter({ hasText: '项目约定 · 资料正文' })
  await entry.getByRole('button', { name: '编辑贡献' }).click()
  await page.getByLabel('覆盖正文（允许保存为空字符串）').check()
  await page.getByRole('textbox', { name: '贡献正文' }).fill('UI_OVERRIDE_A')
  await page.getByRole('button', { name: '保存贡献' }).click()
  await expect(entry).toContainText('已覆盖')
  await expect(entry).toContainText('UI_OVERRIDE_A')
  await page.getByLabel('项目约定的会话参与状态').selectOption('disabled')
  await expect(entry).toContainText('实例已停用')
  await entry.getByRole('button', { name: '恢复正文默认' }).click()
  await expect(entry).toContainText('跟随默认')
  await expect(entry).toContainText('实例已停用')
  const current = await session(a.id)
  const moduleEntry = current.context.entries[1] as ModuleEntry
  expect(moduleEntry.override).toBeNull()
  expect(current.context.instanceStates[moduleEntry.source.instanceId]).toBe(false)
})

test('旧版数据库迁移保留配置、加密凭据及历史快照', async () => {
  const legacy = await page.evaluate(() => window.chatsupi.load())
  expect(legacy.config.user).toBe('LEGACY_INPUT'); expect(legacy.hasCredential).toBe(true)
  expect(legacy.records[0].payloadJson).toBe('{"legacy":"payload"}')
  expect(JSON.stringify(legacy)).not.toContain('migration-test-key-not-real')
  const started = await page.evaluate(() => window.chatsupi.start())
  await expect.poll(async () => (await page.evaluate(() => window.chatsupi.load())).records.find((record) => record.id === started.runId)?.status).toBe('succeeded')
  expect(requests[0].authorization).toBe('Bearer migration-test-key-not-real')
  const { entity, session: a } = await setupAssistant()
  expect(entity.instances).toHaveLength(3)
  await sendAndWait(a.id, '迁移后继续聊天')
  await app.close(); await launch()
  expect((await load(a.id)).runs).toHaveLength(1)
  const restored = await page.evaluate(() => window.chatsupi.load())
  expect(restored.records.find((record) => record.id === '11111111-1111-4111-8111-111111111111')?.payloadJson).toBe('{"legacy":"payload"}')
})

test('行悬停只改变文字并显示垃圾桶，仅当前会话有浅底且运行中禁删', async () => {
  const { entity, session: a } = await setupAssistant()
  await command({ type: 'session.create', entityId: entity.id, title: '会话 B' })
  const keptName = '保留的长名称实体，名称截断时垃圾桶仍然可见'
  const kept = await command({ type: 'entity.create', presetId: null, name: keptName })
  if (kept.kind !== 'entity') throw new Error('没有保留实体')
  const keptSession = await command({ type: 'session.create', entityId: kept.id, title: '保留会话' })
  if (keptSession.kind !== 'session') throw new Error('没有保留会话')
  mode = 'hold'
  const runId = await startRun(a.id, { type: 'generate' })
  await expect.poll(() => requests.length).toBe(1)
  await page.reload()
  const navigation = page.getByRole('navigation')
  const heading = page.getByRole('heading', { name: 'ChatsuPi', exact: true })
  await heading.hover()
  for (const action of await navigation.locator('.navigation-delete').all()) {
    await expect(action).toHaveCSS('opacity', '0')
    await expect(action).toHaveCSS('pointer-events', 'none')
  }
  const assistant = navigation.getByRole('button', { name: '技术助手', exact: true })
  const keptEntity = navigation.getByRole('button', { name: keptName, exact: true })
  const keptRemove = navigation.getByRole('button', { name: `删除实体${keptName}`, exact: true })
  const remove = navigation.getByRole('button', { name: '删除实体技术助手', exact: true })
  const removeA = navigation.getByRole('button', { name: '删除会话会话 A', exact: true })
  const removeB = navigation.getByRole('button', { name: '删除会话会话 B', exact: true })
  await expect(keptEntity.locator('..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await keptEntity.hover()
  await expect(keptRemove).toBeEnabled()
  await expect(keptEntity.locator('..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await keptEntity.click()
  await expect(keptEntity.locator('..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(keptEntity).toHaveCSS('font-weight', '600')
  await heading.hover()
  await expect(keptRemove).toHaveCSS('opacity', '0')
  await captureWindow(app, test.info().outputPath('delete-selected-without-hover.png'))
  const touch = await page.context().newCDPSession(page)
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true)
  await expect(keptRemove).toHaveCSS('opacity', '1')
  await expect(navigation.getByRole('button', { name: '删除会话保留会话', exact: true })).toHaveCSS('opacity', '1')
  await expect(remove).toHaveCSS('opacity', '0')
  await expect(removeA).toHaveCSS('opacity', '0')
  await captureWindow(app, test.info().outputPath('delete-touch-selected.png'))
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await touch.detach()
  await expect(keptRemove).toHaveCSS('opacity', '0')
  await page.keyboard.press('Tab')
  await expect(keptRemove).toBeFocused()
  await expect(keptRemove).toHaveCSS('opacity', '1')
  await expect(keptRemove).toHaveCSS('color', 'rgb(160, 53, 46)')
  await page.getByLabel('输入消息').focus()
  await expect(keptRemove).toHaveCSS('opacity', '0')
  await assistant.hover()
  await expect(remove).toBeDisabled()
  await expect(assistant.locator('..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await navigation.getByRole('button', { name: '会话 A', exact: true }).hover()
  await expect(assistant.locator('..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(removeA).toBeDisabled()
  await expect(removeA).toHaveCSS('opacity', '0.45')
  await expect(remove).toHaveCSS('opacity', '0')
  const sessionB = navigation.getByRole('button', { name: '会话 B', exact: true })
  await sessionB.hover()
  await expect(removeB).toBeEnabled()
  await expect(removeB).toHaveCSS('opacity', '1')
  await expect(sessionB.locator('..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await sessionB.click()
  await expect(sessionB.locator('..')).toHaveCSS('background-color', 'rgb(249, 234, 215)')
  await expect(sessionB).toHaveAttribute('aria-current', 'page')
  await expect(sessionB.locator('svg')).toHaveCount(0)
  await heading.hover()
  for (const action of await navigation.locator('.navigation-delete').all()) {
    await expect(action).toHaveCSS('opacity', '0')
    await expect(action).toHaveCSS('pointer-events', 'none')
  }
  await assistant.hover()
  await expect(remove).toBeDisabled()
  await command({ type: 'stop', sessionId: a.id, runId })
  await waitRun(a.id, runId)
  await expect(remove).toBeEnabled()
  await keptEntity.click()
  await assistant.hover()
  await expect(remove).toBeEnabled()
  await expect(remove).toHaveText('')
  await expect(remove.locator('svg')).toHaveCount(1)
  await expect(assistant.locator('..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(remove).toHaveCSS('opacity', '1')
  await expect(keptRemove).toHaveCSS('opacity', '0')
  await expect(removeA).toHaveCSS('opacity', '0')
  await expect(removeB).toHaveCSS('opacity', '0')
  await captureWindow(app, test.info().outputPath('delete-hover-unselected.png'))

  const before = await load(a.id)
  await remove.click()
  const confirmation = page.getByRole('alertdialog', { name: '删除实体？', exact: true })
  await expect(confirmation).toContainText('“技术助手”')
  await expect(confirmation).toContainText('2 个关联会话')
  await expect(confirmation.getByRole('list', { name: '关联会话' }).getByRole('listitem')).toHaveText(['会话 A', '会话 B'])
  await expect(confirmation).toContainText('消息、运行记录和请求快照')
  await expect(confirmation).toContainText('无法撤销')
  await expect(confirmation).not.toContainText(keptName)
  await expect(confirmation.getByRole('button', { name: '取消', exact: true })).toBeFocused()
  await captureWindow(app, test.info().outputPath('entity-delete-confirmation.png'))
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  const cancelled = await load(a.id)
  expect(cancelled.entities).toEqual(before.entities)
  expect(cancelled.sessions).toEqual(before.sessions)
  expect(cancelled.runs).toEqual(before.runs)
  await expect(page.locator('.chat-header')).toContainText(keptName)

  await assistant.hover()
  await remove.click()
  await page.keyboard.press('Escape')
  await expect(confirmation).toHaveCount(0)
  await expect(remove).toBeFocused()
  await assistant.hover()
  await remove.click()
  await confirmation.getByRole('button', { name: '关闭确认弹窗' }).click()
  await expect(confirmation).toHaveCount(0)
  await assistant.hover()
  await remove.click()
  await confirmation.getByRole('button', { name: '删除实体', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  await expect(remove).toHaveCount(0)
  const remaining = await load(keptSession.id)
  expect(remaining.entities.map((item) => item.id)).toEqual([kept.id])
  expect(remaining.sessions.map((item) => item.id)).toEqual([keptSession.id])
  await keptEntity.click()
  await expect(keptRemove).toHaveCSS('opacity', '1')
  await expect(page.locator('.chat-header')).toContainText(keptName)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('会话删除使用应用内确认，取消保留快照且确认只删除该会话', async () => {
  const { entity, session: a } = await setupAssistant()
  const before = await sendAndWait(a.id, '删除前保存的消息')
  const other = await command({ type: 'session.create', entityId: entity.id, title: '保留会话 B' })
  if (other.kind !== 'session') throw new Error('没有保留会话')
  await page.reload()
  await page.getByRole('navigation').getByRole('button', { name: '会话 A', exact: true }).click()
  const remove = page.getByRole('button', { name: '删除会话会话 A', exact: true })
  await remove.click()
  const confirmation = page.getByRole('alertdialog', { name: '删除会话？', exact: true })
  await expect(confirmation).toContainText('“会话 A”')
  await expect(confirmation).toContainText('消息、运行记录和请求快照将一并删除')
  await expect(confirmation).toContainText('实体和其他会话不受影响')
  await expect(confirmation.getByRole('button', { name: '取消', exact: true })).toBeFocused()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(480)
  expect(await confirmation.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('session-delete-confirmation-480.png'))
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  const cancelled = await load(a.id)
  expect(cancelled.session).toEqual(before.session)
  expect(cancelled.runs).toEqual(before.runs)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 840))
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.getByRole('navigation').getByRole('button', { name: '会话 A', exact: true }).hover()
  await remove.click()
  await confirmation.getByRole('button', { name: '删除会话', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  await expect(remove).toHaveCount(0)
  const remaining = await load(other.id)
  expect(remaining.entities.map((item) => item.id)).toEqual([entity.id])
  expect(remaining.sessions.map((item) => item.id)).toEqual([other.id])
  await expect(page.getByRole('button', { name: '删除会话保留会话 B', exact: true })).toHaveCSS('opacity', '0')
  await page.getByRole('navigation').getByRole('button', { name: '技术助手', exact: true }).hover()
  await expect(page.getByRole('button', { name: '删除实体技术助手', exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('确认期间关联会话变化时拒绝删除，弹窗保留错误并要求重新确认', async () => {
  const { entity, session: a } = await setupAssistant()
  await page.reload()
  await page.getByRole('navigation').getByRole('button', { name: '技术助手', exact: true }).click()
  const remove = page.getByRole('button', { name: '删除实体技术助手', exact: true })
  await remove.click()
  const confirmation = page.getByRole('alertdialog', { name: '删除实体？', exact: true })
  await expect(confirmation).toContainText('1 个关联会话')
  await command({ type: 'session.create', entityId: entity.id, title: '确认期间新增的会话' })
  await confirmation.getByRole('button', { name: '删除实体', exact: true }).click()
  await expect(confirmation.getByRole('alert')).toContainText('关联会话已变化，请重新确认删除')
  await expect(confirmation.getByRole('button', { name: '取消', exact: true })).toBeEnabled()
  const remaining = await load(a.id)
  expect(remaining.entities.map((item) => item.id)).toEqual([entity.id])
  expect(remaining.sessions.map((item) => item.title)).toEqual(['会话 A', '确认期间新增的会话'])
  await captureWindow(app, test.info().outputPath('entity-delete-conflict.png'))
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('navigation').getByRole('button', { name: '技术助手', exact: true }).hover()
  await remove.click()
  await expect(confirmation).toContainText('2 个关联会话')
  await expect(confirmation.getByRole('alert')).toHaveCount(0)
  await confirmation.getByRole('button', { name: '删除实体', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  expect((await load()).entities).toEqual([])
})

test('失败不自动重试，版本冲突与删除范围校验不丢数据', async () => {
  const { entity, session: a } = await setupAssistant()
  mode = 'failure'
  const failed = await sendAndWait(a.id, '请求失败的用户文本')
  expect(failed.runs[0].status).toBe('failed'); expect(requests).toHaveLength(1)
  expect(failed.session!.messages).toHaveLength(1)
  await expect(command({ type: 'message.insert', sessionId: a.id, version: a.version, text: '陈旧编辑', role: 'user' })).rejects.toThrow('会话已更新')
  await expect(command({ type: 'entity.delete', id: entity.id, revision: entity.revision, confirmedSessionIds: [] })).rejects.toThrow('重新确认')
  expect((await load(a.id)).runs).toHaveLength(1)
  const newEntity = (await load()).entities[0]
  await command({ type: 'entity.delete', id: entity.id, revision: newEntity.revision, confirmedSessionIds: [a.id] })
  const remaining = await load(); expect(remaining.entities).toHaveLength(0); expect(remaining.sessions).toHaveLength(0)
})

test('直接生成支持空输入、系统输入和 assistant 结尾，每次仅追加一次回复', async () => {
  const { session: a } = await setupAssistant()
  let current = a
  for (const entry of a.context.entries as ModuleEntry[]) {
    await command({ type: 'entry.save', sessionId: a.id, version: current.version, entryId: entry.id, enabled: false, override: entry.override, mode: entry.mode })
    current = await session(a.id)
  }
  const empty = await waitRun(a.id, await startRun(a.id, { type: 'generate' }))
  expect(empty.runs[0].trigger).toBe('generate'); expect(empty.runs[0].result).toEqual({ kind: 'append' })
  expect(empty.session!.messages).toHaveLength(1)
  expect(requests[0].body.messages).toEqual([])
  const assistantEnd = await waitRun(a.id, await startRun(a.id, { type: 'generate' }))
  expect(assistantEnd.session!.messages).toHaveLength(2)
  expect(requests[1].body.messages).toEqual([{ role: 'assistant', content: '测试助手的回复' }])
  expect(assistantEnd.session!.messages.every((message) => message.author === 'model')).toBe(true)
  const second = await command({ type: 'session.create', entityId: a.entityId, title: '仅系统' })
  if (second.kind !== 'session') throw new Error('没有会话')
  current = await session(second.id)
  for (const entry of current.context.entries.slice(1) as ModuleEntry[]) {
    await command({ type: 'entry.save', sessionId: second.id, version: current.version, entryId: entry.id, enabled: false, override: null, mode: entry.mode })
    current = await session(second.id)
  }
  await waitRun(second.id, await startRun(second.id, { type: 'generate' }))
  expect(requests[2].body.messages).toEqual([{ role: 'system', content: 'RULE_ONE' }])
  expect(requests).toHaveLength(3)
})

test('重试发送读取最新消息、资料和模型参数，不重复用户输入或重放旧快照', async () => {
  const { session: a } = await setupAssistant(); mode = 'failure'
  const failed = await sendAndWait(a.id, '失败前问题'); const original = failed.runs[0]
  let current = failed.session!
  await command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: current.messages[0].id, text: '编辑后的问题', role: 'user', enabled: true })
  current = await session(a.id)
  const entry = current.context.entries[1] as ModuleEntry
  await command({ type: 'entry.save', sessionId: a.id, version: current.version, entryId: entry.id, override: 'RETRY_REFERENCE', enabled: true, mode: entry.mode })
  current = await session(a.id)
  await configureModel(page, { ...(await load(a.id)).sessionModel!, maxTokens: 128, temperature: 0.2 }, a.id)
  mode = 'success'
  const retried = await waitRun(a.id, await startRun(a.id, { type: 'retry', runId: original.id }))
  expect(retried.runs[0]).toMatchObject({ trigger: 'retry', retriedRunId: original.id, result: { kind: 'append' }, status: 'succeeded' })
  expect(retried.session!.messages.map((message) => message.author)).toEqual(['user', 'model'])
  expect(requests[1].body).toMatchObject({ temperature: 0.2, max_tokens: 128 })
  const wire = JSON.stringify(requests[1].body)
  expect(wire).toContain('RETRY_REFERENCE'); expect(wire).not.toContain('REFERENCE_A'); expect(wire).not.toContain('失败前问题')
  expect(requests[1].body.messages.filter((message) => message.content === '编辑后的问题')).toHaveLength(1)
  expect(retried.runs.find((run) => run.id === original.id)).toEqual(original)
  await expect(startRun(a.id, { type: 'retry', runId: original.id })).rejects.toThrow('最近一次')
  expect(requests).toHaveLength(2)
})

test('替换成功保留消息身份、位置和独立开关，锁定目标但允许编辑其他消息', async () => {
  const { session: a } = await setupAssistant()
  let current = (await sendAndWait(a.id, '原问题')).session!
  const original = (await load(a.id)).runs[0]; const target = current.messages.at(-1)!
  await command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: target.id, text: '手工改写的旧回复', role: 'assistant', enabled: false })
  current = await session(a.id)
  const savedEntry = current.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === target.id)!
  const preview = (await load(a.id)).generation.regenerate!.preview
  expect(preview.ok && preview.value.items.at(-1)?.excluded).toBe('replacement-target')
  mode = 'hold'
  const runId = await startRun(a.id, { type: 'regenerate', messageId: target.id })
  await expect.poll(async () => (await load(a.id)).active[0]?.text).toBe('测试助手的回复')
  current = await session(a.id)
  expect(current.messages.at(-1)!.text).toBe('手工改写的旧回复')
  expect(JSON.stringify(requests[1].body)).not.toContain('手工改写的旧回复')
  await expect(command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: target.id, text: '不能覆盖', role: 'assistant', enabled: true })).rejects.toThrow('替换目标')
  await expect(command({ type: 'message.delete', sessionId: a.id, version: current.version, messageId: target.id })).rejects.toThrow('替换目标')
  await expect(command({ type: 'message.move', sessionId: a.id, version: current.version, messageId: current.messages[0].id, direction: 'down' })).rejects.toThrow('替换目标')
  await expect(command({ type: 'message.insert', sessionId: a.id, version: current.version, role: 'user', text: '不能挤走目标' })).rejects.toThrow('聊天末尾')
  for (const intent of [{ type: 'generate' }, { type: 'regenerate', messageId: target.id }, { type: 'send', text: '重复发送' }, { type: 'retry', runId }] as RunIntent[]) {
    await expect(startRun(a.id, intent)).rejects.toThrow('活动运行')
  }
  await command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: current.messages[0].id, text: '运行中编辑的旧问题', role: 'user', enabled: true })
  for (const response of held) response.end(packet('', 'stop') + 'data: [DONE]\n\n')
  const finished = await waitRun(a.id, runId)
  expect(finished.runs[0].status).toBe('succeeded')
  expect(finished.session!.messages).toHaveLength(2)
  expect(finished.session!.messages[0].text).toBe('运行中编辑的旧问题')
  expect(finished.session!.messages[1]).toMatchObject({ id: target.id, text: '测试助手的回复', runId, edited: false, createdAt: target.createdAt, status: 'complete' })
  expect(finished.session!.context.entries.find((entry) => entry.id === savedEntry.id)).toEqual(savedEntry)
  expect(finished.runs.find((run) => run.id === original.id)).toEqual(original)
  await app.close(); await launch()
  expect((await session(a.id)).messages).toEqual(finished.session!.messages)
})

test('替换失败与流式取消保留旧回复，重试继续替换同一目标并使用最新输入', async () => {
  const { session: a } = await setupAssistant()
  const initial = await sendAndWait(a.id, '原始问题'); const target = initial.session!.messages.at(-1)!
  const entries = initial.session!.context.entries
  mode = 'failure'
  const failed = await waitRun(a.id, await startRun(a.id, { type: 'regenerate', messageId: target.id }))
  expect(failed.runs[0].status).toBe('failed')
  expect(failed.session!.messages.at(-1)).toEqual(target)
  mode = 'hold'
  const cancelledId = await startRun(a.id, { type: 'retry', runId: failed.runs[0].id })
  await expect.poll(async () => (await load(a.id)).active[0]?.text).toBe('测试助手的回复')
  await command({ type: 'stop', sessionId: a.id, runId: cancelledId })
  const cancelled = await waitRun(a.id, cancelledId)
  expect(cancelled.runs[0]).toMatchObject({ status: 'cancelled', text: '测试助手的回复', result: { kind: 'replace', messageId: target.id } })
  expect(cancelled.session!.messages).toEqual(initial.session!.messages)
  expect(cancelled.session!.context.entries).toEqual(entries)
  let current = cancelled.session!
  await command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: current.messages[0].id, text: '重试替换的新问题', role: 'user', enabled: true })
  current = await session(a.id)
  const reference = current.context.entries[1] as ModuleEntry
  await command({ type: 'entry.save', sessionId: a.id, version: current.version, entryId: reference.id, override: 'REPLACEMENT_RETRY_REFERENCE', enabled: true, mode: reference.mode })
  mode = 'success'
  const succeeded = await waitRun(a.id, await startRun(a.id, { type: 'retry', runId: cancelledId }))
  expect(succeeded.runs[0]).toMatchObject({ trigger: 'retry', retriedRunId: cancelledId, result: { kind: 'replace', messageId: target.id }, status: 'succeeded' })
  expect(succeeded.session!.messages).toHaveLength(2)
  expect(succeeded.session!.messages.at(-1)!.id).toBe(target.id)
  expect(JSON.stringify(requests[3].body)).toContain('重试替换的新问题')
  expect(JSON.stringify(requests[3].body)).toContain('REPLACEMENT_RETRY_REFERENCE')
  expect(JSON.stringify(requests[3].body)).not.toContain(target.text)
  expect(succeeded.runs.find((run) => run.id === cancelledId)).toEqual(cancelled.runs[0])
  expect(succeeded.runs.find((run) => run.id === initial.runs[0].id)).toEqual(initial.runs[0])
  expect(requests).toHaveLength(4)
})

test('替换重试目标变为中间消息、user、system或被删除时拒绝发送', async () => {
  const { session: a } = await setupAssistant()
  let current = (await sendAndWait(a.id, '问题')).session!
  const target = current.messages.at(-1)!
  mode = 'failure'
  const failed = await waitRun(a.id, await startRun(a.id, { type: 'regenerate', messageId: target.id }))
  const retry = { type: 'retry', runId: failed.runs[0].id } as const
  current = failed.session!
  await command({ type: 'message.move', sessionId: a.id, version: current.version, messageId: target.id, direction: 'up' })
  await expect(startRun(a.id, retry)).rejects.toThrow('未改为追加')
  current = await session(a.id)
  await command({ type: 'message.move', sessionId: a.id, version: current.version, messageId: target.id, direction: 'down' })
  for (const role of ['user', 'system'] as const) {
    current = await session(a.id)
    await command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: target.id, text: target.text, role, enabled: true })
    await expect(startRun(a.id, retry)).rejects.toThrow('未改为追加')
    expect((await load(a.id)).generation.retry!.preview.ok).toBe(false)
  }
  current = await session(a.id)
  await command({ type: 'message.delete', sessionId: a.id, version: current.version, messageId: target.id })
  await expect(startRun(a.id, retry)).rejects.toThrow('未改为追加')
  expect((await load(a.id)).runs).toHaveLength(2)
  expect(requests).toHaveLength(2)
})

test('直接生成取消的部分回复默认排除，重试不覆盖部分消息也不新增用户消息', async () => {
  const { session: a } = await setupAssistant(); mode = 'hold'
  const runId = await startRun(a.id, { type: 'generate' })
  await expect.poll(async () => (await load(a.id)).active[0]?.text).toBe('测试助手的回复')
  await command({ type: 'stop', sessionId: a.id, runId })
  const cancelled = await waitRun(a.id, runId); const partial = cancelled.session!.messages[0]
  expect(partial.status).toBe('cancelled')
  mode = 'success'
  const retried = await waitRun(a.id, await startRun(a.id, { type: 'retry', runId }))
  expect(retried.session!.messages).toHaveLength(2)
  expect(retried.session!.messages[0]).toEqual(partial)
  expect(retried.session!.messages.every((message) => message.author === 'model')).toBe(true)
  expect(JSON.stringify(requests[1].body)).not.toContain(partial.text)
  expect(retried.session!.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === partial.id)?.enabled).toBe(false)
})

test('替换强退后旧回复与请求不丢失，中断运行不自动请求且可手动重试', async () => {
  const { session: a } = await setupAssistant(); const original = await sendAndWait(a.id, '强退验收问题')
  const target = original.session!.messages.at(-1)!
  mode = 'hold'
  const runId = await startRun(a.id, { type: 'regenerate', messageId: target.id })
  await expect.poll(async () => (await load(a.id)).active[0]?.text).toBe('测试助手的回复')
  const before = (await load(a.id)).runs[0]
  const child = app.process(); const exited = new Promise<void>((done) => child.once('exit', () => done()))
  expect(spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).status).toBe(0)
  await exited
  for (const response of held) response.destroy()
  mode = 'success'; await launch()
  const restored = await load(a.id)
  expect(restored.runs[0]).toMatchObject({ id: runId, status: 'interrupted', result: { kind: 'replace', messageId: target.id } })
  expect(restored.runs[0].requests).toEqual(before.requests)
  expect(restored.session!.messages).toEqual(original.session!.messages)
  expect(restored.session!.context).toEqual(original.session!.context)
  expect(requests).toHaveLength(2)
  const retried = await waitRun(a.id, await startRun(a.id, { type: 'retry', runId }))
  expect(retried.runs[0].status).toBe('succeeded')
  expect(retried.session!.messages).toHaveLength(2)
  expect(retried.session!.messages.at(-1)!.id).toBe(target.id)
  expect(requests).toHaveLength(3)
})

test('输入区主按钮按正文和空白切换，点击与回车一致且生成中只能停止', async () => {
  const { session: a } = await setupAssistant()
  await page.reload(); await page.getByRole('navigation').getByRole('button', { name: '技术助手', exact: true }).click()
  const draft = page.getByRole('textbox', { name: '输入消息' })
  const generate = page.getByRole('button', { name: '生成回复', exact: true })
  const sendButton = page.getByRole('button', { name: '发送', exact: true })
  await expect(generate).toBeEnabled()
  await expect(sendButton).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('composer-empty.png'))

  await draft.fill(' \n\t ')
  await expect(generate).toBeEnabled()
  await expect(sendButton).toHaveCount(0)
  await generate.click()
  await expect(page.getByTestId('chat-message')).toHaveCount(1)
  await expect(generate).toBeEnabled()
  expect((await session(a.id)).messages.map((message) => message.author)).toEqual(['model'])
  expect((await load(a.id)).runs[0]).toMatchObject({ trigger: 'generate', status: 'succeeded' })
  expect(requests[0].body.messages.map((message) => message.content)).toEqual([
    'RULE_ONE', '[历史内注入：项目约定 · 资料正文]\nREFERENCE_A\n[/历史内注入]', '[历史内注入：术语说明 · 资料正文]\nREFERENCE_B\n[/历史内注入]',
  ])

  await draft.fill('合并按钮问题')
  await expect(sendButton).toBeEnabled()
  await expect(generate).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('composer-with-text.png'))
  await draft.press('Shift+Enter')
  await expect(draft).toHaveValue('合并按钮问题\n')
  await draft.dispatchEvent('compositionstart')
  await draft.press('Enter')
  await draft.dispatchEvent('compositionend')
  expect((await load(a.id)).runs).toHaveLength(1)
  await draft.fill('合并按钮问题')
  await draft.press('Enter')
  await expect(page.getByTestId('chat-message')).toHaveCount(3)
  await expect(draft).toHaveValue('')
  await expect(generate).toBeEnabled()
  expect((await session(a.id)).messages.filter((message) => message.author === 'user').map((message) => message.text)).toEqual(['合并按钮问题'])
  expect((await load(a.id)).runs[0]).toMatchObject({ trigger: 'send', status: 'succeeded' })
  expect(requests[1].body.messages.at(-1)).toEqual({ role: 'user', content: '合并按钮问题' })

  await draft.press('Enter')
  await expect(page.getByTestId('chat-message')).toHaveCount(4)
  await expect(generate).toBeEnabled()
  expect((await load(a.id)).runs[0]).toMatchObject({ trigger: 'generate', status: 'succeeded' })
  expect((await session(a.id)).messages.map((message) => message.author)).toEqual(['model', 'user', 'model', 'model'])

  mode = 'hold'
  await generate.click()
  const stop = page.getByRole('button', { name: '停止生成', exact: true })
  await expect(stop).toBeEnabled()
  await expect(generate).toHaveCount(0)
  await expect(sendButton).toHaveCount(0)
  await draft.fill('运行中的草稿'); await draft.press('Enter')
  expect((await load(a.id)).runs).toHaveLength(4)
  await expect.poll(() => requests.length).toBe(4)
  await stop.click()
  await expect(sendButton).toBeEnabled()
  await expect(draft).toHaveValue('运行中的草稿')
  expect((await load(a.id)).runs[0].status).toBe('cancelled')
  expect(JSON.stringify(requests)).not.toContain('运行中的草稿')
})

test('重试和重新生成不提交草稿，预览排除替换目标，未保存编辑时禁止生成', async () => {
  const { session: a } = await setupAssistant()
  await sendAndWait(a.id, '已保存问题')
  await page.reload(); await page.getByRole('navigation').getByRole('button', { name: '技术助手', exact: true }).click()
  const draft = page.getByRole('textbox', { name: '输入消息' })
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect(page.getByTestId('chat-message')).toHaveCount(3)
  await draft.fill('不能被顺便提交的草稿')
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeEnabled()
  await page.getByTestId('chat-message').last().getByRole('button', { name: '编辑', exact: true }).click()
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '重新生成', exact: true })).toBeDisabled()
  await page.getByRole('textbox', { name: '消息正文' }).fill('UI_OLD_TARGET')
  await page.getByRole('button', { name: '保存消息' }).click()
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByText('按操作预览有效输入（逻辑编译）', { exact: true }).click()
  await page.getByLabel('预览操作').selectOption('regenerate')
  await expect(page.getByTestId('operation-preview')).not.toContainText('UI_OLD_TARGET')
  await page.getByLabel('预览操作').selectOption('generate')
  await expect(page.getByTestId('operation-preview')).toContainText('UI_OLD_TARGET')
  mode = 'failure'
  await page.getByRole('button', { name: '重新生成', exact: true }).click()
  await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible()
  await expect(page.getByTestId('chat-message').last()).toContainText('UI_OLD_TARGET')
  await expect(draft).toHaveValue('不能被顺便提交的草稿')
  mode = 'success'
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByTestId('chat-message').last()).not.toContainText('UI_OLD_TARGET')
  await expect(page.getByTestId('chat-message')).toHaveCount(3)
  await expect(draft).toHaveValue('不能被顺便提交的草稿')
  expect(requests).toHaveLength(4)
  expect(JSON.stringify(requests)).not.toContain('不能被顺便提交的草稿')
  expect(JSON.stringify(requests[2].body)).not.toContain('UI_OLD_TARGET')
  expect(JSON.stringify(requests[3].body)).not.toContain('UI_OLD_TARGET')
  if (process.env.CHATSUPI_TEST_BACKGROUND === '1') {
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((window) => window.isVisible() || window.isFocused()))).toBe(false)
  }
  await captureWindow(app, test.info().outputPath('generation-actions.png'))
})

test('v2 数据库升级保留会话、贡献覆盖和原快照，旧失败运行可追加重试', async () => {
  const id = '22222222-2222-4222-8222-222222222222', runId = '44444444-4444-4444-8444-444444444444'
  const migrated = await load(id)
  expect(migrated.session!.messages[0].text).toBe('V2_USER_MESSAGE')
  expect(migrated.runs[0]).toMatchObject({ id: runId, trigger: 'send', result: { kind: 'append' }, retriedRunId: null, inputJson: '{"v2":"frozen-input"}' })
  expect(migrated.runs[0].requests[0].payloadJson).toBe('{"v2":"actual-request"}')
  expect(JSON.stringify(migrated.preview)).toContain('V2_OVERRIDE')
  const retried = await waitRun(id, await startRun(id, { type: 'retry', runId }))
  expect(retried.runs[0].status).toBe('succeeded')
  expect(retried.session!.messages).toHaveLength(2)
  expect(retried.session!.messages[0]).toEqual(migrated.session!.messages[0])
  expect(retried.runs.find((run) => run.id === runId)).toEqual(migrated.runs[0])
  expect(requests[0].body.messages).toEqual([{ role: 'system', content: 'V2_OVERRIDE' }, { role: 'user', content: 'V2_USER_MESSAGE' }])
  await app.close(); await launch()
  expect((await load(id)).runs).toEqual(retried.runs)
})

test('首个文本到达前取消不会创建空消息，替换的部分失败只留在运行记录', async () => {
  const { session: a } = await setupAssistant(); mode = 'silent'
  const runId = await startRun(a.id, { type: 'generate' })
  await expect.poll(() => requests.length).toBe(1)
  await command({ type: 'stop', sessionId: a.id, runId })
  const cancelled = await waitRun(a.id, runId)
  expect(cancelled.session!.messages).toHaveLength(0)
  expect(cancelled.runs[0]).toMatchObject({ status: 'cancelled', text: '' })
  mode = 'success'
  const initial = await waitRun(a.id, await startRun(a.id, { type: 'retry', runId }))
  const target = initial.session!.messages[0]
  mode = 'partial-failure'
  const failed = await waitRun(a.id, await startRun(a.id, { type: 'regenerate', messageId: target.id }))
  expect(failed.runs[0]).toMatchObject({ status: 'failed', text: '测试助手的回复' })
  expect(failed.session!.messages).toEqual(initial.session!.messages)
  expect(failed.session!.context).toEqual(initial.session!.context)
  expect(requests).toHaveLength(3)
})

test('四种入口在实际请求中重新解析深度与固定锚点，快照记录实际位置', async () => {
  const { session: a } = await setupAssistant()
  await sendAndWait(a.id, 'U1'); const initial = await sendAndWait(a.id, 'U2')
  let current = initial.session!
  const firstReply = current.messages[1], lastReply = current.messages[3]
  await command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: firstReply.id, text: 'A1', role: 'assistant', enabled: true })
  current = await session(a.id)
  await command({ type: 'message.save', sessionId: a.id, version: current.version, messageId: lastReply.id, text: 'A2', role: 'assistant', enabled: true })
  const anchor = await custom(a.id, '固定资料', 'ANCHOR_NOTE', { kind: 'history', position: { kind: 'anchor', messageId: current.messages[2].id, side: 'before' }, role: 'assistant' })
  const depth = await custom(a.id, '深度资料', 'DEPTH_NOTE', { kind: 'history', position: { kind: 'depth', depth: 1 }, role: 'user' })
  const direct = await waitRun(a.id, await startRun(a.id, { type: 'generate' }))
  const wire = requests[2].body.messages
  expect(wire.slice(3).map((message) => message.content)).toEqual(['U1', 'A1', '[历史内注入：固定资料]\nANCHOR_NOTE\n[/历史内注入]', 'U2', '[历史内注入：深度资料]\nDEPTH_NOTE\n[/历史内注入]', 'A2'])
  expect(wire[5].role).toBe('assistant'); expect(wire[0].content).not.toContain('ANCHOR_NOTE')
  const target = direct.session!.messages.at(-1)!
  const targetAnchor = await custom(a.id, '目标之后', 'TARGET_ANCHOR', { kind: 'history', position: { kind: 'anchor', messageId: target.id, side: 'after' }, role: 'user' })
  const replaced = await waitRun(a.id, await startRun(a.id, { type: 'regenerate', messageId: target.id }))
  expect(replaced.session!.messages.at(-1)!.id).toBe(target.id)
  expect(requests[3].body.messages.at(-1)!.content).toContain('TARGET_ANCHOR')
  expect(requests[3].body.messages.some((message) => message.content === target.text)).toBe(false)
  const frozen = JSON.parse(replaced.runs[0].inputJson).compiled
  expect(frozen.items.find((item: { entryId: string }) => item.entryId === depth.id).position).toMatchObject({ effectiveCount: 4, effectiveBefore: 3 })
  expect(frozen.items.find((item: { entryId: string }) => item.entryId === targetAnchor.id).position.boundary).toBe(5)
  mode = 'failure'; const failed = await sendAndWait(a.id, 'U3')
  expect(requests[4].body.messages.at(-3)!.content).toContain('DEPTH_NOTE')
  expect(requests[4].body.messages.at(-2)!.content).toContain('TARGET_ANCHOR')
  expect(requests[4].body.messages.at(-1)!.content).toBe('U3')
  current = failed.session!
  await command({ type: 'custom.save', sessionId: a.id, version: current.version, entryId: depth.id, name: depth.name, text: 'UPDATED_DEPTH', enabled: true, mode: { kind: 'history', position: { kind: 'depth', depth: 0 }, role: 'assistant' } })
  mode = 'success'
  const retried = await waitRun(a.id, await startRun(a.id, { type: 'retry', runId: failed.runs[0].id }))
  expect(requests[5].body.messages.at(-1)).toEqual({ role: 'assistant', content: '[历史内注入：深度资料]\nUPDATED_DEPTH\n[/历史内注入]' })
  expect(retried.session!.messages.filter((message) => message.text === 'U3')).toHaveLength(1)
  expect(retried.runs.find((run) => run.id === replaced.runs[0].id)).toEqual(replaced.runs[0])
  expect(retried.session!.context.entries.find((entry) => entry.id === anchor.id)).toEqual(anchor)
})

test('锚点失效保留可编辑内容，发送前报错不落入新用户消息，界面可停用和修复', async () => {
  const { session: a } = await setupAssistant()
  let current = (await sendAndWait(a.id, '作为锚点的问题')).session!
  const anchor = current.messages[0]
  const note = await custom(a.id, '应保留的注释', 'PRESERVED_CONTENT', { kind: 'history', position: { kind: 'anchor', messageId: anchor.id, side: 'after' }, role: 'user' })
  current = await session(a.id)
  await command({ type: 'message.delete', sessionId: a.id, version: current.version, messageId: anchor.id })
  const invalid = await load(a.id)
  expect(invalid.preview!.ok).toBe(false)
  expect(invalid.session!.context.entries.find((entry) => entry.id === note.id)).toEqual(note)
  await expect(startRun(a.id, { type: 'send', text: '不可落库的输入' })).rejects.toThrow('位置失效')
  expect((await session(a.id)).messages).toEqual(invalid.session!.messages)
  expect((await load(a.id)).runs).toHaveLength(1); expect(requests).toHaveLength(1)
  await page.reload(); await page.getByRole('navigation').getByRole('button', { name: '技术助手', exact: true }).click()
  const usage = page.getByTestId('context-usage')
  await expect(usage.locator('.context-usage-readout')).toHaveText('估算不可用')
  await expect(usage.locator('summary .context-ruler-marker')).toHaveCount(0)
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  const card = page.getByTestId('context-entry').filter({ hasText: '应保留的注释' })
  await expect(card).toContainText('位置失效'); await expect(card).toContainText('PRESERVED_CONTENT')
  await card.getByRole('button', { name: '排除条目', exact: true }).click()
  expect((await load(a.id)).preview!.ok).toBe(true)
  await card.getByRole('button', { name: '编辑自定义条目' }).click()
  await page.getByLabel('历史位置').selectOption('end')
  await page.getByLabel('条目参与上下文', { exact: true }).check()
  await page.getByRole('button', { name: '保存自定义条目' }).click()
  await expect(card).not.toContainText('位置失效')
  await waitRun(a.id, await startRun(a.id, { type: 'generate' }))
  expect(requests[1].body.messages.at(-1)!.content).toContain('PRESERVED_CONTENT')
})

test('自定义内容不依赖模块且隔离会话，删除不改写旧快照，重启恢复顺序与开关', async () => {
  const { entity, session: a } = await setupAssistant()
  for (const instance of entity.instances) {
    const current = await session(a.id)
    await command({ type: 'module.state', sessionId: a.id, version: current.version, instanceId: instance.instanceId, state: 'disabled' })
  }
  const instruction = await custom(a.id, '自定义指令', 'CUSTOM_SYSTEM', { kind: 'system' })
  const reference = await custom(a.id, '自定义资料', 'CUSTOM_HISTORY', { kind: 'history', position: { kind: 'depth', depth: 0 }, role: 'user' })
  const first = await sendAndWait(a.id, '问题')
  expect(requests[0].body.messages.map((message) => message.content)).toEqual(['CUSTOM_SYSTEM', '问题', '[历史内注入：自定义资料]\nCUSTOM_HISTORY\n[/历史内注入]'])
  const created = await command({ type: 'session.create', entityId: entity.id, title: '独立会话' })
  if (created.kind !== 'session') throw new Error('没有会话')
  expect((await session(created.id)).context.entries.every((entry) => entry.source.kind !== 'custom')).toBe(true)
  let current = first.session!
  await command({ type: 'entry.state', sessionId: a.id, version: current.version, entryId: reference.id, enabled: false })
  current = await session(a.id)
  await command({ type: 'custom.delete', sessionId: a.id, version: current.version, entryId: instruction.id })
  const stored = await session(a.id)
  expect((await load(a.id)).runs[0]).toEqual(first.runs[0])
  await app.close(); await launch()
  expect(await session(a.id)).toEqual(stored)
  await waitRun(a.id, await startRun(a.id, { type: 'generate' }))
  expect(JSON.stringify(requests[1].body)).not.toContain('CUSTOM_SYSTEM')
  expect(JSON.stringify(requests[1].body)).not.toContain('CUSTOM_HISTORY')
})

test('系统区与同位置跨来源排序，恢复正文、位置、条目参与和实例默认相互独立', async () => {
  const { entity, session: a } = await setupAssistant()
  const ownSystem = await custom(a.id, '会话规则', 'CUSTOM_RULE', { kind: 'system' })
  let current = await session(a.id)
  await command({ type: 'entry.move', sessionId: a.id, version: current.version, entryId: ownSystem.id, direction: 'up' })
  const ownHistory = await custom(a.id, '同位置资料', 'CUSTOM_REFERENCE', { kind: 'history', position: { kind: 'depth', depth: 99 }, role: 'assistant' })
  current = await session(a.id)
  await command({ type: 'entry.move', sessionId: a.id, version: current.version, entryId: ownHistory.id, direction: 'up' })
  const sorted = await sendAndWait(a.id, '排序问题')
  expect(requests[0].body.messages[0].content).toBe('CUSTOM_RULE\n\nRULE_ONE')
  expect(requests[0].body.messages.slice(1, 4).map((message) => message.content)).toEqual(['[历史内注入：项目约定 · 资料正文]\nREFERENCE_A\n[/历史内注入]', '[历史内注入：同位置资料]\nCUSTOM_REFERENCE\n[/历史内注入]', '[历史内注入：术语说明 · 资料正文]\nREFERENCE_B\n[/历史内注入]'])
  current = sorted.session!
  const aEntry = current.context.entries.find((entry) => entry.source.kind === 'module' && entry.source.instanceId === entity.instances[1].instanceId) as ModuleEntry
  await command({ type: 'entry.save', sessionId: a.id, version: current.version, entryId: aEntry.id, override: 'OVERRIDE', enabled: false, mode: { kind: 'system' } })
  current = await session(a.id)
  await command({ type: 'module.state', sessionId: a.id, version: current.version, instanceId: entity.instances[1].instanceId, state: 'disabled' })
  for (const field of ['content', 'placement', 'participation'] as const) {
    current = await session(a.id)
    await command({ type: 'entry.reset', sessionId: a.id, version: current.version, entryId: aEntry.id, field })
    const stored = (await session(a.id)).context.entries.find((entry) => entry.id === aEntry.id) as ModuleEntry
    expect(stored.override).toBeNull()
    expect(stored.enabled).toBe(field === 'participation')
    expect(stored.mode.kind).toBe(field === 'content' ? 'system' : 'history')
  }
  current = await session(a.id)
  expect(current.context.instanceStates[entity.instances[1].instanceId]).toBe(false)
  await command({ type: 'module.state', sessionId: a.id, version: current.version, instanceId: entity.instances[1].instanceId, state: 'default' })
  await waitRun(a.id, await startRun(a.id, { type: 'generate' }))
  expect(JSON.stringify(requests[1].body)).toContain('REFERENCE_A')
  expect(JSON.stringify(requests[1].body)).toContain('REFERENCE_B')
  expect(JSON.stringify(requests[1].body)).not.toContain('OVERRIDE')
})

test('界面添加自定义指令与深度资料、切换系统用途和角色并分别恢复模块默认', async () => {
  const { session: a } = await setupAssistant(); await sendAndWait(a.id, '已保存消息')
  await page.reload(); await page.getByRole('navigation').getByRole('button', { name: '技术助手', exact: true }).click()
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByRole('button', { name: '添加会话资料', exact: true }).click()
  await page.getByLabel('条目名称').fill('界面注释'); await page.getByLabel('自定义正文').fill('UI_CONTEXT')
  await page.getByLabel('历史位置').selectOption('depth'); await page.getByLabel('回溯深度').fill('1')
  await page.getByLabel('协议角色').selectOption('assistant')
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '保存自定义条目' }).click()
  const note = page.getByTestId('context-entry').filter({ hasText: '界面注释' })
  await expect(note).toContainText('相对深度 1'); await expect(note).toContainText('assistant 文本注入')
  await note.getByRole('button', { name: '编辑自定义条目' }).click()
  await page.getByLabel('注入方式').selectOption('system')
  await expect(page.getByLabel('回溯深度')).toHaveCount(0)
  await page.getByRole('button', { name: '保存自定义条目' }).click()
  await expect(note).not.toContainText('相对深度')
  const contribution = page.getByTestId('context-entry').filter({ hasText: '项目约定 · 资料正文' })
  await contribution.getByRole('button', { name: '编辑贡献' }).click()
  await page.getByLabel('覆盖正文（允许保存为空字符串）').check(); await page.getByRole('textbox', { name: '贡献正文', exact: true }).fill('UI_OVERRIDE')
  await page.getByLabel('历史位置').selectOption('after')
  await page.getByLabel('锚点消息').selectOption((await session(a.id)).messages[0].id)
  await page.getByRole('button', { name: '保存贡献' }).click()
  await contribution.getByRole('button', { name: '排除条目', exact: true }).click()
  await contribution.getByRole('button', { name: '恢复正文默认' }).click()
  await expect(contribution).toContainText('锚点'); await expect(contribution).toContainText('条目已排除')
  await contribution.getByRole('button', { name: '恢复注入与位置默认' }).click()
  await expect(contribution).toContainText('对话开头'); await expect(contribution).toContainText('条目已排除')
  await contribution.getByRole('button', { name: '恢复条目参与默认' }).click()
  await expect(contribution).toContainText('参与上下文')
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect(page.getByTestId('chat-message')).toHaveCount(3)
  expect(requests[1].body.messages[0].content).toBe('RULE_ONE\n\nUI_CONTEXT')
  await captureWindow(app, test.info().outputPath('context-editing.png'))
})

test('后加模块纳入时选择位置，运行中更改自定义内容只影响下一次请求', async () => {
  const { entity, session: a } = await setupAssistant(); await sendAndWait(a.id, '位置问题')
  const instance = { ...entity.instances[1], instanceId: randomUUID(), name: '后加定位资料', config: { text: 'LATER_POSITION' } }
  entity.instances.push(instance)
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await page.reload(); await page.getByRole('navigation').getByRole('button', { name: '技术助手', exact: true }).click()
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByRole('button', { name: '未纳入 · 纳入当前会话' }).click()
  await page.getByLabel('采用模块推荐注入方式', { exact: false }).uncheck()
  await page.getByLabel('历史位置').selectOption('end'); await page.getByLabel('协议角色').selectOption('assistant')
  await page.getByRole('button', { name: '确认纳入' }).click()
  const note = await custom(a.id, '运行中修改', 'FROZEN_CUSTOM', { kind: 'history', position: 'end', role: 'user' })
  mode = 'hold'; const id = await startRun(a.id, { type: 'generate' })
  await expect.poll(() => requests.length).toBe(2)
  let current = await session(a.id)
  await command({ type: 'custom.save', sessionId: a.id, version: current.version, entryId: note.id, name: note.name, text: 'NEXT_CUSTOM', enabled: true, mode: { kind: 'history', position: { kind: 'depth', depth: 1 }, role: 'user' } })
  expect(JSON.stringify(requests[1].body)).toContain('FROZEN_CUSTOM')
  expect(requests[1].body.messages.at(-2)!.role).toBe('assistant')
  await command({ type: 'stop', sessionId: a.id, runId: id }); await waitRun(a.id, id)
  mode = 'success'; await waitRun(a.id, await startRun(a.id, { type: 'retry', runId: id }))
  expect(JSON.stringify(requests[2].body)).toContain('NEXT_CUSTOM')
  expect(JSON.stringify(requests[2].body)).not.toContain('FROZEN_CUSTOM')
  current = await session(a.id)
  const target = current.messages.at(-1)!
  const targetEntry = current.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === target.id)!
  mode = 'hold'; const replacing = await startRun(a.id, { type: 'regenerate', messageId: target.id })
  current = await session(a.id)
  await expect(command({ type: 'entry.state', sessionId: a.id, version: current.version, entryId: targetEntry.id, enabled: false })).rejects.toThrow('替换目标')
  await command({ type: 'stop', sessionId: a.id, runId: replacing }); await waitRun(a.id, replacing)
})

test('v3 数据库升级保留旧运行与覆盖，新位置和自定义条目重启后恢复', async () => {
  const id = '22222222-2222-4222-8222-222222222222'
  const original = await load(id)
  expect(original.runs[0]).toMatchObject({ trigger: 'send', result: { kind: 'append' }, retriedRunId: null, inputJson: '{"v2":"frozen-input"}' })
  const note = await custom(id, '迁移后的注释', 'MIGRATED_NOTE', { kind: 'history', position: { kind: 'anchor', messageId: original.session!.messages[0].id, side: 'after' }, role: 'assistant' })
  await waitRun(id, await startRun(id, { type: 'retry', runId: original.runs[0].id }))
  const updated = await load(id)
  expect(requests[0].body.messages.at(-1)!.content).toContain('MIGRATED_NOTE')
  expect(updated.runs.find((run) => run.id === original.runs[0].id)).toEqual(original.runs[0])
  await app.close(); await launch()
  const restored = await load(id)
  expect(restored.session).toEqual(updated.session)
  expect(restored.session!.context.entries.find((entry) => entry.id === note.id)).toEqual(note)
  expect(restored.runs).toEqual(updated.runs)
})

test('窄窗口可打开上下文并保存固定锚点资料，编辑对话框无横向溢出', async () => {
  const { session: a } = await setupAssistant(); await sendAndWait(a.id, '窄窗口锚点')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.reload()
  await page.getByRole('button', { name: '打开导航', exact: true }).click()
  await page.getByRole('navigation').getByRole('button', { name: '技术助手', exact: true }).click()
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByRole('button', { name: '添加会话资料', exact: true }).click()
  await page.getByLabel('条目名称').fill('窄窗口资料'); await page.getByLabel('自定义正文').fill('NARROW_NOTE')
  await page.getByLabel('历史位置').selectOption('after')
  const dialog = page.getByRole('dialog', { name: '添加自定义上下文' })
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.getByRole('button', { name: '保存自定义条目' }).click()
  await expect(page.getByTestId('context-entry').filter({ hasText: '窄窗口资料' })).toContainText('锚点')
  expect((await session(a.id)).context.entries.some((entry) => entry.source.kind === 'custom' && (entry as CustomEntry).text === 'NARROW_NOTE')).toBe(true)
})

test('v4 数据库升级保留字面占位符，显式启用模板后才展开，旧消息和快照不变', async () => {
  const id = '22222222-2222-4222-8222-222222222222'
  const migrated = await load(id), oldRun = migrated.runs[0]
  expect(migrated.session!.context.variableOverrides).toEqual({})
  expect(migrated.session!.context.entries.filter((entry) => entry.source.kind !== 'message').every((entry) => (entry as ModuleEntry | CustomEntry).template === false)).toBe(true)
  await waitRun(id, await startRun(id, { type: 'retry', runId: oldRun.id }))
  expect(JSON.stringify(requests[0].body)).toContain('V4_OVERRIDE_{{user}}')
  expect(JSON.stringify(requests[0].body)).toContain('V4_CUSTOM_{{char}}')
  expect(JSON.stringify(requests[0].body)).toContain('V4_MESSAGE_{{user}}')
  const entity = (await load()).entities[0]
  await changeDefaultPersona(page, '迁移用户', '')
  const persona = { instanceId: randomUUID(), moduleId: 'user-persona', name: '新用户人设', configVersion: 2, enabled: true, config: { relationship: '' } }
  entity.instances.push(persona)
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  let current = await session(id)
  await command({ type: 'module.include', sessionId: id, version: current.version, instanceId: persona.instanceId })
  current = await session(id)
  const instruction = current.context.entries[0] as ModuleEntry
  await command({ type: 'entry.reset', sessionId: id, version: current.version, entryId: instruction.id, field: 'template' })
  await waitRun(id, await startRun(id, { type: 'generate' }))
  expect(requests[1].body.messages[0].content).toContain('V4_OVERRIDE_迁移用户')
  expect(JSON.stringify(requests[1].body)).toContain('V4_CUSTOM_{{char}}')
  expect((await session(id)).messages[0]).toEqual(migrated.session!.messages[0])
  expect((await load(id)).runs.find((run) => run.id === oldRun.id)).toEqual(oldRun)
  const created = await command({ type: 'session.create', entityId: entity.id, title: '新模板默认会话' })
  if (created.kind !== 'session') throw new Error('没有会话')
  const fresh = await load(created.id)
  expect(fresh.preview!.ok && fresh.preview!.value.messages[0].content).toContain('V4_DEFAULT_迁移用户')
  expect(fresh.session!.messages).toHaveLength(0)
  const saved = await session(id)
  await app.close(); await launch()
  expect(await session(id)).toEqual(saved)
  expect((await load(id)).runs.find((run) => run.id === oldRun.id)).toEqual(oldRun)
})
