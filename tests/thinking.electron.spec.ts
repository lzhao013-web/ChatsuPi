import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'

let app: ElectronApplication, page: Page, profile: string, sessionId: string
let server: ReturnType<typeof createServer>, requests: number
let gates: Map<string, () => void>
const packet = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'thinking', object: 'chat.completion.chunk', created: 1, model: 'test-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const thinking = (step: number) => `第 ${step} 步的思考：${step < 3 ? '读取资料并核对来源。' : '资料已经核对，整理最终回答。'}`
const load = (): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), sessionId)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
const gate = (name: string) => new Promise<void>((done) => gates.set(name, () => { gates.delete(name); done() }))
async function release(name: string) {
  await expect.poll(() => gates.has(name)).toBe(true)
  gates.get(name)!()
}
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE; delete env.CHATSUPI_ENABLE_PROBE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
async function selectSession() {
  await page.getByRole('button', { name: '思考验收会话', exact: true }).click()
}
test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-thinking-e2e-'))
  const directory = join(profile, 'workspace'); await mkdir(directory); await writeFile(join(directory, 'note.txt'), '已核对的资料')
  gates = new Map(); requests = 0
  server = createServer(async (request, response) => {
    for await (const chunk of request) void chunk
    const step = ++requests
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(packet({ role: 'assistant', reasoning_content: thinking(step) }))
    await gate(`thinking-${step}`)
    if (response.destroyed) return
    if (step < 3) response.write(packet({ content: `第 ${step} 步的工具说明`, tool_calls: [{ index: 0, id: `read-${step}`, type: 'function', function: { name: 'read_file', arguments: '{"path":"note.txt"}' } }] }, 'tool_calls'))
    else {
      response.write(packet({ content: '最终回答：资料已核对。' }))
      await gate(`output-${step}`)
      if (response.destroyed) return
      response.write(packet({}, 'stop'))
    }
    response.end(`data: ${JSON.stringify({ id: 'thinking', choices: [], usage: { prompt_tokens: 101 * step, completion_tokens: 11 * step, total_tokens: 112 * step, completion_tokens_details: { reasoning_tokens: 3 * step } } })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('测试地址不可用')
  await launch()
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null, capabilities: { contextWindow: 262144 } })
  const created = await command({ type: 'entity.create', name: '思考验收实体', presetId: 'assistant' })
  if (created.kind !== 'entity') throw new Error('实体未创建')
  const entity = (await page.evaluate(() => window.chatsupiChat.load(null))).entities.find((item) => item.id === created.id)!
  entity.instances.push({ instanceId: randomUUID(), moduleId: 'file-tools', name: '资料读取', configVersion: 2, enabled: true, config: { read: true, list: true, search: true } })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const result = await command({ type: 'session.create', entityId: entity.id, title: '思考验收会话' })
  if (result.kind !== 'session') throw new Error('会话未创建')
  sessionId = result.id
  const session = (await load()).session!
  await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings, workspaceDirectory: directory } })
  await page.reload(); await selectSession()
})
test.afterEach(async () => {
  await app.close()
  for (const done of [...gates.values()]) done()
  server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('流式思考与输出有状态动画，工具步骤收起只留正文且展开可看思考，用量与重启记录一致', async () => {
  await page.getByLabel('输入消息').fill('请读取并核对资料')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const status = page.getByTestId('generation-status')
  await expect(status).toHaveAttribute('data-phase', 'thinking')
  await expect(page.getByTestId('streaming-message')).toContainText(thinking(1))
  expect(await status.locator('i').first().evaluate((element) => getComputedStyle(element).animationName)).toBe('generation-pulse')
  await captureWindow(app, test.info().outputPath('thinking-stream.png'))
  const liveThought = page.getByTestId('streaming-message').getByTestId('thinking-content')
  await liveThought.getByRole('button', { name: '思考中', exact: true }).click()
  await expect(liveThought.locator('.thinking-text')).toBeHidden()
  await expect(status).toHaveAttribute('data-phase', 'thinking')
  await liveThought.getByRole('button', { name: '思考中', exact: true }).click()
  await expect(liveThought.locator('.thinking-text')).toBeVisible()
  await release('thinking-1')
  await expect(page.getByRole('button', { name: '允许这次调用', exact: true })).toBeVisible()
  const first = page.locator('[data-testid="execution-step"][data-step="1"]')
  await first.getByRole('button', { name: /步骤 1/ }).click()
  await expect(first.getByTestId('step-thinking')).toBeHidden()
  await expect(first.getByTestId('tool-call')).toBeHidden()
  await expect(first.locator('.step-text')).toBeVisible()
  await expect(first.locator('.step-text')).toHaveText('第 1 步的工具说明')
  await captureWindow(app, test.info().outputPath('step-folded.png'))
  await first.getByRole('button', { name: /步骤 1/ }).click()
  await expect(first.getByTestId('step-thinking')).toBeVisible()
  await expect(first.getByTestId('step-thinking')).toHaveText(thinking(1))
  await expect(first.locator('.step-text')).toBeVisible()
  await first.getByRole('checkbox', { name: '记住本会话相同工具、配置与范围的授权' }).check()
  await first.getByRole('button', { name: '允许这次调用', exact: true }).click()
  await expect(page.getByTestId('streaming-message')).toContainText(thinking(2))
  await expect(page.getByTestId('streaming-message')).not.toContainText(thinking(1))
  await release('thinking-2')
  await expect(page.getByTestId('streaming-message')).toContainText(thinking(3))
  const second = page.locator('[data-testid="execution-step"][data-step="2"]')
  await expect(second.getByRole('button', { name: /步骤 2/ })).toHaveAttribute('aria-expanded', 'false')
  await expect(second.getByTestId('step-thinking')).toBeHidden()
  await expect(second.locator('.step-text')).toBeVisible()
  await expect(second.locator('.step-text')).toHaveText('第 2 步的工具说明')
  await expect(second.getByTestId('tool-call')).toBeHidden()
  await expect(first.getByRole('button', { name: /步骤 1/ })).toHaveAttribute('aria-expanded', 'true')
  await release('thinking-3')
  await expect(status).toHaveAttribute('data-phase', 'output')
  await expect(page.getByTestId('streaming-message').locator('.message-text')).toHaveText('最终回答：资料已核对。')
  expect(await page.locator('.streaming-text').evaluate((element) => getComputedStyle(element, '::after').animationName)).toBe('output-caret')
  await captureWindow(app, test.info().outputPath('output-stream.png'))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await status.locator('i').first().evaluate((element) => getComputedStyle(element).animationName)).toBe('none')
  expect(await page.locator('.streaming-text').evaluate((element) => getComputedStyle(element, '::after').animationName)).toBe('none')
  await release('output-3')
  await expect(status).toHaveCount(0)
  const state = await load()
  expect(state.runs[0].status).toBe('succeeded')
  expect(state.runSteps.map((step) => step.thinking)).toEqual([thinking(1), thinking(2), thinking(3)])
  expect(state.runSteps.map((step) => step.usage?.totalTokens)).toEqual([112, 224, 336])
  const user = page.locator('.from-user'), owner = page.locator(`[data-message-id="${state.runs[0].outputMessageId}"]`)
  await expect(user.getByTestId('thinking-content')).toHaveCount(0)
  await expect(owner.getByTestId('thinking-content')).toContainText(thinking(3))
  const context = page.getByTestId('context-usage')
  await expect(context).toContainText('262,144 Token')
  await context.locator('summary').click()
  await expect(context).toContainText('输入 303 · 输出 33 Token')
  await expect(context).toContainText('思考 9（已计入输出）')
  const before = state.contextUsage!.estimatedInputTokens!
  const message = state.session!.messages[0]
  await command({ type: 'message.save', sessionId, version: state.session!.version, messageId: message.id, role: 'user', text: '补充资料'.repeat(400), enabled: true })
  expect((await load()).contextUsage!.estimatedInputTokens).toBeGreaterThan(before)
  await app.close(); await launch(); await selectSession()
  expect((await load()).runSteps).toEqual(state.runSteps)
  await expect(page.getByTestId('generation-status')).toHaveCount(0)
  await expect(page.locator(`[data-message-id="${state.runs[0].outputMessageId}"]`).getByTestId('thinking-content')).toContainText(thinking(3))
  await page.getByText('执行过程 · 2 次调用', { exact: true }).click()
  for (const step of [1, 2]) {
    const section = page.locator(`[data-testid="execution-step"][data-step="${step}"]`)
    await expect(section.getByTestId('step-thinking')).toBeHidden()
    await expect(section.locator('.step-text')).toBeVisible()
    await expect(section.locator('.step-text')).toHaveText(`第 ${step} 步的工具说明`)
    await expect(section.getByTestId('tool-call')).toBeHidden()
    await section.getByRole('button', { name: new RegExp(`步骤 ${step}`) }).click()
    await expect(section.getByTestId('step-thinking')).toBeVisible()
    await expect(section.getByTestId('step-thinking')).toHaveText(thinking(step))
    await expect(section.getByTestId('tool-call')).toBeVisible()
  }
  await captureWindow(app, test.info().outputPath('thinking-restored.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(600, 850))
  await page.setViewportSize({ width: 600, height: 850 })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(600)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  for (const step of [1, 2]) await page.locator(`[data-testid="execution-step"][data-step="${step}"]`).getByRole('button', { name: new RegExp(`步骤 ${step}`) }).click()
  const restoredThinking = page.locator(`[data-message-id="${state.runs[0].outputMessageId}"]`).getByTestId('thinking-content')
  await restoredThinking.scrollIntoViewIfNeeded()
  await expect(restoredThinking).toBeVisible()
  await captureWindow(app, test.info().outputPath('thinking-narrow.png'))
})

test('毛玻璃面板下流式更新不打断历史阅读，工具授权与侧栏切换可用', async () => {
  for (let index = 0; index < 8; index++) {
    const session = (await load()).session!
    await command({ type: 'message.insert', sessionId, version: session.version, role: 'assistant', text: `历史记录 ${index + 1}\n\n${'向上阅读历史时，不应被新输出拉回底部。'.repeat(24)}` })
  }
  await page.reload(); await selectSession()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800))
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  const panel = page.getByRole('complementary', { name: '会话上下文' })
  await expect(panel).toHaveCSS('backdrop-filter', 'blur(18px) saturate(1.08)')
  await page.getByLabel('输入消息').fill('核对资料，保留我的历史阅读位置。')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByTestId('generation-status')).toHaveAttribute('data-phase', 'thinking')
  const list = page.locator('.message-list')
  expect(await list.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  await list.evaluate(async (element) => {
    element.scrollTop = 0
    await new Promise<void>((done) => requestAnimationFrame(() => done()))
  })
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0)
  await release('thinking-1')
  await expect(page.getByRole('button', { name: '允许这次调用', exact: true })).toBeVisible()
  expect(await list.evaluate((element) => element.scrollTop)).toBe(0)
  await captureWindow(app, test.info().outputPath('glass-history-reading.png'))

  await page.getByRole('button', { name: '允许这次调用', exact: true }).scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('glass-tool-approval.png'))
  await page.getByRole('checkbox', { name: '记住本会话相同工具、配置与范围的授权' }).check()
  await page.getByRole('button', { name: '允许这次调用', exact: true }).click()
  await expect(page.getByTestId('streaming-message')).toContainText(thinking(2))
  await release('thinking-2')
  await expect(page.getByTestId('streaming-message')).toContainText(thinking(3))
  await page.getByRole('button', { name: '关闭上下文' }).click()
  await expect(panel).toHaveCount(0)
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await expect(panel).toBeVisible()
  await release('thinking-3')
  await expect(page.getByTestId('generation-status')).toHaveAttribute('data-phase', 'output')
  await expect(page.getByTestId('streaming-message').locator('.message-text')).toHaveText('最终回答：资料已核对。')
  await captureWindow(app, test.info().outputPath('glass-streaming-output.png'))
  await release('output-3')
  await expect(page.getByTestId('generation-status')).toHaveCount(0)
  const state = await load()
  expect(state.runs[0].status).toBe('succeeded')
  expect(state.session!.messages).toHaveLength(10)
  expect(state.toolCalls.map((call) => call.status)).toEqual(['succeeded', 'succeeded'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('只有思考时停止仍保存已返回的思考，终止动画且不伪造正文', async () => {
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect(page.getByTestId('generation-status')).toHaveAttribute('data-phase', 'thinking')
  await expect(page.getByTestId('streaming-message')).toContainText(thinking(1))
  await page.getByRole('button', { name: '停止生成', exact: true }).click()
  await expect(page.getByTestId('generation-status')).toHaveCount(0)
  const state = await load()
  expect(state.runs[0].status).toBe('cancelled')
  expect(state.runSteps[0].thinking).toBe(thinking(1))
  expect(state.runSteps[0].usage).toBeUndefined()
  expect(state.session!.messages).toHaveLength(0)
  await page.getByText('执行过程 · 0 次调用', { exact: true }).click()
  await expect(page.getByTestId('thinking-content')).toContainText(thinking(1))
  await page.reload(); await selectSession()
  expect((await load()).runSteps).toEqual(state.runSteps)
  await expect(page.getByTestId('generation-status')).toHaveCount(0)
  const config = (await load()).global
  const model = config.models.find((item) => item.id === state.session!.settings.modelProfileId)!
  delete model.capabilities
  await command({ type: 'global.save', config })
  await page.reload(); await selectSession()
  const context = page.getByTestId('context-usage')
  await expect(context).toContainText('窗口未知')
  await context.locator('summary').click()
  await expect(context).toContainText('接口未返回用量')
})
