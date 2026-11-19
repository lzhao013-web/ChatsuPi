import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { openSession } from './fixtures/session-navigation'

let app: ElectronApplication, page: Page, profile: string, endpoint: string, sessionId: string
let server: ReturnType<typeof createServer>, payloads: Record<string, unknown>[]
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

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-thinking-control-'))
  payloads = []
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
    payloads.push(body)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const isTitle = Array.isArray(body.messages) && JSON.stringify(body.messages[0]).includes('生成简短标题')
    const content = isTitle ? '思考强度验收标题' : '已收到思考控制参数'
    response.end(`data: ${JSON.stringify({ id: 'tc', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('没有端口')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  await launch()
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'local-qwen', authMode: 'none' }, maxTokens: 512, temperature: null })
  const entity = await command({ type: 'entity.create', name: '思考控制助手', presetId: 'assistant' })
  if (entity.kind !== 'entity') throw new Error('没有实体')
  const created = await command({ type: 'session.create', entityId: entity.id })
  if (created.kind !== 'session') throw new Error('没有会话')
  sessionId = created.id
  await page.reload(); await openSession(page, '对话 1')
})

test.afterEach(async () => {
  await app.close()
  server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('全局配置 llama.cpp Chat Template 思考协议，输入框快捷切换并记录快照且重启保留', async () => {
  // 未配置思考协议的未知自定义模型，输入框不显示思考快捷按钮，且请求不附带思考字段
  await expect(page.getByRole('button', { name: /^切换思考强度/ })).toHaveCount(0)
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  expect(payloads[0].chat_template_kwargs).toBeUndefined()
  expect(payloads[0].reasoning_effort).toBeUndefined()

  // 在全局设置里为本地 llama.cpp 模型配置 Chat Template 开关协议与默认开启
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const card = settings.getByRole('region', { name: '模型配置 测试模型', exact: true })
  await card.getByText('生成参数与模型能力', { exact: true }).click()
  await card.getByText('模型能力（可选）', { exact: true }).click()
  await card.getByRole('combobox', { name: '思考控制协议', exact: true }).selectOption('chat-template')
  await card.getByRole('combobox', { name: '默认思考强度（留空跟随服务端默认）', exact: true }).selectOption('high')
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)

  const trigger = page.getByRole('button', { name: '切换思考强度：开', exact: true })
  await expect(trigger).toHaveText('思考：开')
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  const chatBodies = () => payloads.filter((body) => !JSON.stringify(body.messages).includes('生成简短标题'))
  expect(chatBodies().at(-1)!.chat_template_kwargs).toEqual({ enable_thinking: true, preserve_thinking: true })
  expect(JSON.parse((await load()).runs[0].requests[0].payloadJson).chat_template_kwargs).toEqual({ enable_thinking: true, preserve_thinking: true })

  // 输入框快捷切换为关闭，保留草稿且只影响下一次请求
  await page.getByLabel('输入消息', { exact: true }).fill('保留这份思考草稿')
  await trigger.click()
  const picker = page.getByRole('group', { name: '选择会话思考强度', exact: true })
  await picker.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(picker).toBeHidden()
  await expect(page.getByLabel('输入消息', { exact: true })).toHaveValue('保留这份思考草稿')
  await expect(page.getByRole('button', { name: '切换思考强度：关', exact: true })).toHaveText('思考：关')
  await page.getByRole('button', { name: '发送', exact: true }).click(); await idle()
  expect(chatBodies().at(-1)!.chat_template_kwargs).toEqual({ enable_thinking: false, preserve_thinking: true })

  // 切换为跟随服务端默认（auto），不发思考字段
  await page.getByRole('button', { name: '切换思考强度：关', exact: true }).click()
  await picker.getByRole('button', { name: /跟随服务端默认/ }).click()
  await expect(page.getByRole('button', { name: '切换思考强度：默认', exact: true })).toHaveText('思考：默认')
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  expect(chatBodies().at(-1)!.chat_template_kwargs).toBeUndefined()

  // 重启后恢复模型默认和会话覆盖
  await app.close(); await launch(); await openSession(page, '思考强度验收标题')
  const restored = await load()
  expect(restored.session!.settings.thinkingLevel).toBe('auto')
  expect(restored.sessionThinking).toMatchObject({ modelDefault: 'high', sessionOverride: 'auto', effective: null })
  await expect(page.getByRole('button', { name: '切换思考强度：默认', exact: true })).toBeVisible()
})

test('分档覆盖、标题隔离思考、切模型冲突提示与一键恢复，480px 窄屏无溢出', async () => {
  const state = await load(), config = state.global
  const base = config.models.find((item) => item.id === state.session!.settings.modelProfileId)!
  base.name = '分档模型'; base.thinkingLevel = 'medium'; base.capabilities = { thinkingControl: 'openai' }
  const plainId = randomUUID()
  config.models.push({ ...base, id: plainId, name: '纯文本模型', modelId: 'plain-model', thinkingLevel: undefined, capabilities: { thinkingControl: 'none' } })
  await command({ type: 'global.save', config })
  await page.reload(); await openSession(page, '对话 1')

  // 会话设置弹窗也能配置本会话思考强度覆盖并看到模型默认提示
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  const sessionDialog = page.getByRole('dialog', { name: '会话设置', exact: true })
  const thinkingSelect = sessionDialog.getByRole('combobox', { name: '本会话思考强度', exact: true })
  await expect(thinkingSelect).toHaveValue('')
  await thinkingSelect.selectOption('low')
  await sessionDialog.getByRole('button', { name: '保存会话设置', exact: true }).click()
  await expect(sessionDialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: '切换思考强度：低', exact: true })).toHaveText('思考：低')

  // 480px 窄屏下同时展示思考快捷切换、模型切换与发送按钮且无横向溢出
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  const trigger = page.getByRole('button', { name: '切换思考强度：低', exact: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // 键盘选择极高（xhigh）
  await trigger.focus(); await trigger.press('Enter')
  const picker = page.getByRole('group', { name: '选择会话思考强度', exact: true })
  const box = (await picker.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(480)
  await picker.getByRole('button', { name: '极高', exact: true }).click()
  await expect(page.getByRole('button', { name: '切换思考强度：极高', exact: true })).toHaveText('思考：极高')

  // 发送消息：正式对话用 xhigh，后台自动标题生成自动关闭思考（none）
  await page.getByLabel('输入消息', { exact: true }).fill('请解释一下快速排序的时间复杂度')
  await page.getByRole('button', { name: '发送', exact: true }).click(); await idle()
  await expect.poll(() => payloads.some((body) => JSON.stringify(body.messages).includes('生成简短标题'))).toBe(true)
  const chatReq = payloads.find((body) => !JSON.stringify(body.messages).includes('生成简短标题'))!
  const titleReq = payloads.find((body) => JSON.stringify(body.messages).includes('生成简短标题'))!
  expect(chatReq.reasoning_effort).toBe('xhigh')
  expect(titleReq.reasoning_effort).toBe('none')

  // 切换到不支持思考的模型：保留原覆盖不静默清空，提示冲突并禁用发送，支持一键恢复默认
  await page.getByRole('button', { name: '切换模型：local-qwen', exact: true }).click()
  await page.getByRole('group', { name: '选择会话模型', exact: true }).getByRole('button', { name: /plain-model/ }).click()
  await expect(page.getByRole('button', { name: '切换思考强度：冲突', exact: true })).toHaveText('思考冲突')
  const blocked = page.getByRole('button', { name: '思考设置冲突', exact: true })
  await expect(blocked).toBeVisible()
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeDisabled()
  expect((await load()).session!.settings.thinkingLevel).toBe('xhigh')

  await blocked.click()
  const notice = page.getByRole('region', { name: '输入区提示', exact: true })
  await expect(notice).toContainText('不支持思考控制')
  await notice.getByRole('button', { name: '恢复跟随模型默认', exact: true }).click()
  await expect(blocked).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^切换思考强度/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeEnabled()
  expect((await load()).session!.settings.thinkingLevel).toBeUndefined()
})
