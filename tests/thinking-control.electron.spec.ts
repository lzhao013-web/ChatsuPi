import { inspectChat } from './fixtures/inspect-chat'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { openSession } from './fixtures/session-navigation'
import { captureWindow } from './fixtures/capture-window'

let app: ElectronApplication, page: Page, profile: string, endpoint: string, sessionId: string
let server: ReturnType<typeof createServer>, payloads: Record<string, unknown>[]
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

test('全局配置 llama.cpp Chat Template 思考协议，输入框合并入口切换并记录快照且重启保留', async () => {
  // 自定义兼容模型默认态底栏不显示“默认”，点开弹窗可见档位；切换档位再选回“默认”后档位依然保留且不附带思考字段
  const plainTrigger = page.getByRole('button', { name: '切换模型：测试模型', exact: true })
  await expect(plainTrigger).toHaveText('测试模型')
  await plainTrigger.click()
  const customThinking = page.getByRole('group', { name: '选择会话思考强度', exact: true })
  await expect(customThinking.getByRole('button', { name: '默认', exact: true })).toHaveAttribute('aria-current', 'true')
  await customThinking.getByRole('button', { name: '高', exact: true }).click()
  await expect(page.getByRole('button', { name: '切换模型：测试模型，思考强度：高', exact: true })).toHaveText('测试模型·高')
  await customThinking.getByRole('button', { name: '默认', exact: true }).click()
  await expect(plainTrigger).toHaveText('测试模型')
  await expect(customThinking.getByRole('button', { name: '高', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  expect(payloads[0].chat_template_kwargs).toBeUndefined()
  expect(payloads[0].reasoning_effort).toBeUndefined()

  // 在全局设置里为本地 llama.cpp 模型配置 Chat Template 开关协议与默认开启
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: /测试连接/ }).click()
  const card = settings.getByRole('region', { name: '模型配置 测试模型', exact: true })
  await card.getByRole('button', { expanded: false }).click()
  await card.getByText('模型能力与思考', { exact: true }).click()
  await expect(card.getByRole('status')).toContainText('未匹配到协议')
  await card.getByRole('combobox', { name: '思考控制协议', exact: true }).selectOption('chat-template')
  await expect(card.getByRole('status')).toContainText('手动指定')
  await card.getByRole('combobox', { name: '默认思考强度（留空跟随服务端默认）', exact: true }).selectOption('high')
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)

  const trigger = page.getByRole('button', { name: '切换模型：测试模型，思考强度：开', exact: true })
  await expect(trigger).toHaveText('测试模型·开')
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  const chatBodies = () => payloads.filter((body) => !JSON.stringify(body.messages).includes('生成简短标题'))
  expect(chatBodies().at(-1)!.chat_template_kwargs).toEqual({ enable_thinking: true, preserve_thinking: true })
  expect(JSON.parse((await load()).runs[0].requests[0].payloadJson).chat_template_kwargs).toEqual({ enable_thinking: true, preserve_thinking: true })

  // 输入框合并入口切换为关闭，保持弹窗打开以展示滑块动画，保留草稿且只影响下一次请求
  await page.getByLabel('输入消息', { exact: true }).fill('保留这份思考草稿')
  await trigger.click()
  const modelPicker = page.getByRole('group', { name: '选择会话模型', exact: true })
  const thinkingGroup = modelPicker.getByRole('group', { name: '选择会话思考强度', exact: true })
  await expect(thinkingGroup).not.toContainText('手动协议')
  await thinkingGroup.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(modelPicker).toBeVisible()
  await expect(thinkingGroup.locator('.composer-thinking-thumb')).toHaveAttribute('data-visible', 'true')
  await expect(page.getByLabel('输入消息', { exact: true })).toHaveValue('保留这份思考草稿')
  const offTrigger = page.getByRole('button', { name: '切换模型：测试模型，思考强度：关', exact: true })
  await expect(offTrigger).toHaveText('测试模型·关')
  await page.getByRole('button', { name: '发送', exact: true }).click(); await idle()
  expect(chatBodies().at(-1)!.chat_template_kwargs).toEqual({ enable_thinking: false, preserve_thinking: true })

  // 切换为跟随服务端默认（auto），按钮不显示“默认”后缀，且不发思考字段
  await offTrigger.click()
  await thinkingGroup.getByRole('button', { name: '服务端默认', exact: true }).click()
  await expect(page.getByRole('button', { name: '切换模型：测试模型', exact: true })).toHaveText('测试模型')
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  expect(chatBodies().at(-1)!.chat_template_kwargs).toBeUndefined()

  // 重启后恢复模型默认和会话覆盖，按钮仍保持简洁无“默认”后缀，弹窗内保留选中状态
  await app.close(); await launch(); await openSession(page, '思考强度验收标题')
  const restored = await load()
  expect(restored.session!.settings.thinkingLevels).toEqual({ [restored.session!.settings.modelProfileId]: 'auto' })
  expect(restored.sessionThinking).toMatchObject({ modelDefault: 'high', sessionOverride: 'auto', effective: null })
  const restoredTrigger = page.getByRole('button', { name: '切换模型：测试模型', exact: true })
  await expect(restoredTrigger).toHaveText('测试模型')
  await restoredTrigger.click()
  await expect(page.getByRole('group', { name: '选择会话思考强度', exact: true }).getByRole('button', { name: '服务端默认', exact: true })).toHaveAttribute('aria-current', 'true')
})

test('自动识别随未保存的模型 ID 更新并区分目录匹配、不支持和未匹配', async () => {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '添加连接', exact: true }).click()
  await settings.getByRole('textbox', { name: '接口地址', exact: true }).fill('https://api.openai.com/v1')
  await settings.getByRole('button', { name: '手动添加模型', exact: true }).click()
  const card = settings.getByRole('region', { name: '模型配置 新模型配置', exact: true })
  await card.getByText('模型能力与思考', { exact: true }).click()
  const status = card.getByRole('status')
  const modelId = card.getByRole('textbox', { name: '供应商模型 ID', exact: true })
  await expect(status).toContainText('填写模型 ID')
  await modelId.fill('gpt-5.1')
  await expect(status).toContainText('Pi 目录已匹配 · OpenAI reasoning_effort')
  await expect(status).toContainText('高')
  await modelId.fill('gpt-4o')
  await expect(status).toContainText('Pi 目录已匹配 · 不支持思考控制')
  await modelId.fill('model-not-in-catalog')
  await expect(status).toContainText('未匹配到协议')
  await expect(status).toContainText('未验证接口支持')
  expect(payloads).toHaveLength(0)
  expect((await load()).global.models.some((item) => item.modelId === 'model-not-in-catalog')).toBe(false)
})

test('自定义聊天模板可编辑和预览，保存后发送相同字段，支持恢复预设', async () => {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: /测试连接/ }).click()
  const card = settings.getByRole('region', { name: '模型配置 测试模型', exact: true })
  await card.getByRole('button', { expanded: false }).click()
  await card.getByText('模型能力与思考', { exact: true }).click()
  const protocol = card.getByRole('combobox', { name: '思考控制协议', exact: true })
  const level = card.getByRole('combobox', { name: '默认思考强度（留空跟随服务端默认）', exact: true })
  await expect(card.getByRole('group', { name: '聊天模板参数', exact: true })).toHaveCount(0)
  await protocol.selectOption('chat-template')
  const editor = card.getByRole('group', { name: '聊天模板参数', exact: true })
  await expect(editor.getByRole('textbox', { name: '开关字段名' })).toHaveCount(0)
  await editor.getByRole('button', { name: '自定义模板参数' }).click()
  await editor.getByRole('textbox', { name: '开关字段名' }).fill('reasoning_mode')
  await editor.getByRole('combobox', { name: '开启时的值', exact: true }).selectOption('string')
  await editor.getByRole('textbox', { name: '开启时的值的文本' }).fill('enabled')
  await editor.getByRole('combobox', { name: '关闭时的值', exact: true }).selectOption('omit')
  await editor.getByRole('button', { name: '移除固定参数 1' }).click()
  await editor.getByRole('button', { name: '添加固定参数' }).click()
  await expect(editor.getByRole('alert')).toBeVisible()
  await protocol.selectOption('')
  await page.getByRole('alertdialog', { name: '放弃这次模板编辑？' }).getByRole('button', { name: '继续编辑', exact: true }).click()
  await expect(protocol).toHaveValue('chat-template')
  await editor.getByRole('textbox', { name: '固定参数 1 的字段名' }).fill('keep_trace')
  await editor.getByRole('combobox', { name: '固定参数 1 的值', exact: true }).selectOption('false')
  const on = editor.locator('pre[aria-label="开启时的模板参数"]')
  const off = editor.locator('pre[aria-label="关闭时的模板参数"]')
  await expect(on).toContainText('"reasoning_mode": "enabled"')
  expect(JSON.parse(await off.innerText())).toEqual({ keep_trace: false })
  await protocol.selectOption('openai')
  await expect(editor).toHaveCount(0)
  await protocol.selectOption('chat-template')
  await expect(on).toContainText('"reasoning_mode": "enabled"')
  await editor.getByRole('button', { name: '恢复内置预设' }).click()
  await expect(editor.getByRole('textbox', { name: '开关字段名' })).toHaveCount(0)
  await editor.getByRole('button', { name: '自定义模板参数' }).click()
  await editor.getByRole('textbox', { name: '开关字段名' }).fill('enable_reasoning')
  await level.selectOption('high')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  expect(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await editor.getByRole('textbox', { name: '开关字段名' }).scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('thinking-template-editor-480.png'))
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  await page.getByRole('button', { name: '生成回复', exact: true }).click(); await idle()
  expect(payloads[0].chat_template_kwargs).toEqual({ enable_reasoning: true, preserve_thinking: true })
  expect(JSON.parse((await load()).runs[0].requests[0].payloadJson).chat_template_kwargs).toEqual(payloads[0].chat_template_kwargs)
  await app.close(); await launch()
  expect((await load()).global.models.find((model) => model.modelId === 'local-qwen')?.capabilities?.chatTemplateThinking?.field).toBe('enable_reasoning')
})

test('分档覆盖按模型记忆、标题隔离思考、协议变更冲突提示与一键恢复，480px 窄屏无溢出', async () => {
  const state = await load(), config = state.global
  const base = config.models.find((item) => item.id === state.session!.settings.modelProfileId)!
  base.name = '分档模型'; base.thinkingLevel = 'medium'; base.capabilities = { thinkingControl: 'openai' }
  const plainId = randomUUID()
  config.models.push({ ...base, id: plainId, name: '纯文本模型', modelId: 'plain-model', thinkingLevel: undefined, capabilities: { thinkingControl: 'none' } })
  await command({ type: 'global.save', config })
  await page.reload(); await openSession(page, '对话 1')

  // 会话设置弹窗也能配置本会话思考强度覆盖并看到模型默认提示
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  await page.getByRole('tab', { name: '模型与人设', exact: true }).click()
  const sessionDialog = page.getByRole('dialog', { name: '会话设置', exact: true })
  const thinkingSelect = sessionDialog.getByRole('combobox', { name: '本会话思考强度', exact: true })
  await expect(thinkingSelect).toHaveValue('')
  await thinkingSelect.selectOption('low')
  await sessionDialog.getByRole('button', { name: '保存会话设置', exact: true }).click()
  await expect(sessionDialog).toHaveCount(0)
  const lowTrigger = page.getByRole('button', { name: '切换模型：分档模型，思考强度：低', exact: true })
  await expect(lowTrigger).toHaveText('分档模型·低')

  // 480px 窄屏下模型与思考合并入口及发送按钮无横向溢出
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // 键盘打开合并弹窗并选择极高（xhigh），滑块启用位移动画并精准贴合目标按钮，弹窗不溢出视口
  await lowTrigger.focus(); await lowTrigger.press('Enter')
  const modelPicker = page.getByRole('group', { name: '选择会话模型', exact: true })
  const box = (await modelPicker.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(480)
  const thinkingGroup = modelPicker.getByRole('group', { name: '选择会话思考强度', exact: true })
  const thumb = thinkingGroup.locator('.composer-thinking-thumb')
  await expect(thumb).toHaveAttribute('data-visible', 'true')
  await expect(thumb).not.toHaveAttribute('data-animated', 'true')
  const xhighButton = thinkingGroup.getByRole('button', { name: '极高', exact: true })
  await xhighButton.click()
  await expect(thumb).toHaveAttribute('data-animated', 'true')
  const xhighTrigger = page.getByRole('button', { name: '切换模型：分档模型，思考强度：极高', exact: true })
  await expect(xhighTrigger).toHaveText('分档模型·极高')
  await expect.poll(async () => {
    const [thumbBox, btnBox] = await Promise.all([thumb.boundingBox(), xhighButton.boundingBox()])
    return !!thumbBox && !!btnBox && Math.abs(thumbBox.x - btnBox.x) < 1 && Math.abs(thumbBox.width - btnBox.width) < 1
  }).toBe(true)
  await page.keyboard.press('Escape')
  await expect(modelPicker).toBeHidden()

  // 发送消息：正式对话用 xhigh，后台自动标题生成自动关闭思考（none）
  await page.getByLabel('输入消息', { exact: true }).fill('请解释一下快速排序的时间复杂度')
  await page.getByRole('button', { name: '发送', exact: true }).click(); await idle()
  await expect.poll(() => payloads.some((body) => JSON.stringify(body.messages).includes('生成简短标题'))).toBe(true)
  const chatReq = payloads.find((body) => !JSON.stringify(body.messages).includes('生成简短标题'))!
  const titleReq = payloads.find((body) => JSON.stringify(body.messages).includes('生成简短标题'))!
  expect(chatReq.reasoning_effort).toBe('xhigh')
  expect(titleReq.reasoning_effort).toBe('none')
  expect(titleReq.max_completion_tokens ?? titleReq.max_tokens).toBe(256)

  // 切换到不支持思考的模型：思考覆盖按模型分别保存，不串到 plain-model 引起冲突；切回 local-qwen 仍保留 xhigh
  await xhighTrigger.click()
  await modelPicker.getByRole('button', { name: /plain-model/ }).click()
  await expect(modelPicker).toBeVisible()
  const plainTrigger = page.getByRole('button', { name: '切换模型：纯文本模型', exact: true })
  await expect(plainTrigger).toHaveText('纯文本模型')
  await expect(page.getByRole('button', { name: '思考设置冲突', exact: true })).toHaveCount(0)
  await expect(page.getByRole('group', { name: '选择会话思考强度', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeEnabled()
  await expect.poll(async () => (await load()).session!.settings.modelProfileId).toBe(plainId)
  expect((await load()).session!.settings.thinkingLevels).toEqual({ [base.id]: 'xhigh' })

  await modelPicker.getByRole('button', { name: /local-qwen/ }).click()
  await expect(xhighTrigger).toHaveText('分档模型·极高')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await load()).session!.settings.modelProfileId).toBe(base.id)

  // 全局将该模型改为不支持思考：保留既有覆盖不静默清空，提示冲突并禁用发送，支持一键恢复默认
  const latestConfig = (await load()).global
  const updatedBase = latestConfig.models.find((item) => item.id === base.id)!
  updatedBase.thinkingLevel = undefined; updatedBase.capabilities = { thinkingControl: 'none' }
  await command({ type: 'global.save', config: latestConfig })
  await page.reload(); await openSession(page, '思考强度验收标题')
  await expect(page.getByRole('button', { name: '切换模型：分档模型，思考强度：冲突', exact: true })).toHaveText('分档模型·冲突')
  const blocked = page.getByRole('button', { name: '思考设置冲突', exact: true })
  await expect(blocked).toBeVisible()
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeDisabled()
  expect((await load()).session!.settings.thinkingLevels).toEqual({ [base.id]: 'xhigh' })

  await blocked.click()
  const notice = page.getByRole('region', { name: '输入区提示', exact: true })
  await expect(notice).toContainText('不支持思考控制')
  await notice.getByRole('button', { name: '恢复跟随模型默认', exact: true }).click()
  await expect(blocked).toHaveCount(0)
  const resetTrigger = page.getByRole('button', { name: '切换模型：分档模型', exact: true })
  await expect(resetTrigger).toHaveText('分档模型')
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeEnabled()
  await expect.poll(async () => (await load()).session!.settings.thinkingLevels).toBeUndefined()
  await resetTrigger.click()
  await expect(page.getByRole('group', { name: '选择会话思考强度', exact: true })).toHaveCount(0)
})

test('快捷选择模型后立即发送，使用刚选的模型且只提交一次草稿', async () => {
  const { global, session } = await load(), base = global.models.find((model) => model.id === session!.settings.modelProfileId)!
  global.models.push({ ...base, id: randomUUID(), name: '新选择', modelId: 'next-model' })
  global.chatPreferences.autoSessionTitle = false
  await command({ type: 'global.save', config: global })
  await page.reload(); await openSession(page, '对话 1')
  await page.getByLabel('输入消息', { exact: true }).fill('按新选择生成')
  const send = await page.getByRole('button', { name: '发送', exact: true }).elementHandle()
  await page.getByRole('button', { name: /^切换模型：/ }).click()
  const option = page.getByRole('group', { name: '选择会话模型' }).getByRole('button', { name: /next-model/ })
  await option.evaluate((option, send) => { (option as HTMLButtonElement).click(); (send as HTMLButtonElement).click() }, send)
  await expect.poll(() => payloads.map((request) => request.model)).toEqual(['next-model'])
  await idle()
  expect((await load()).session!.messages.filter(({ author }) => author === 'user').map(({ text }) => text)).toEqual(['按新选择生成'])
})
