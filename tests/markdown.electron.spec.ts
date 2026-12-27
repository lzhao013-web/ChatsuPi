import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openSession } from './fixtures/session-navigation'

let app: ElectronApplication, page: Page, profile: string, sessionId: string
let server: ReturnType<typeof createServer>, hold: boolean, held: ServerResponse | undefined
let requests: { messages: { role: string; content: string }[] }[]
const packet = (content: string, finish: string | null = null) => `data: ${JSON.stringify({ id: 'md', object: 'chat.completion.chunk', created: 1, model: 'test-model', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: finish }] })}\n\n`
const prefix = '# Markdown 回答\n\n这是**流式内容**。\n\n<font color="#FFF0CB">身体：“*发热*。”</font>\n\n```ts\nconst sample = "<tag>";'
const suffix = [
  '', `const longLine = "${'0123456789'.repeat(30)}";`, '  console.log(sample)', '```', '',
  '## 列表与引用', '', '- 普通项目', '- ~~已移除项目~~', '', '1. 第一步', '2. 第二步', '',
  '- [x] 已完成', '- [ ] 待处理', '', '> 引用资料', '',
  '| 项目 | 语法 | 输出 | 缓存 | 状态 | 备注 |', '| --- | --- | --- | --- | --- | --- |', '| 示例 | `code` | Markdown | 本地 | 正常 | 可横向滚动 |', '',
  '软换行第一行\n软换行第二行', '', '[文档](https://example.com/docs?from=chat)', '',
  '[危险脚本](javascript:alert%281%29) [本地文件](file:///C:/secret.txt)', '',
  '![图片说明](https://images.example/picture.png)', '', '<script>window.markdownExecuted = true</script>', '', '<img src=x onerror="window.markdownExecuted=true">',
].join('\n')
const markdown = prefix + suffix
const load = (): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), sessionId)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
async function selectSession() { await openSession(page, 'Markdown 会话') }
async function finish() { await expect.poll(async () => (await load()).executions.at(-1)?.status).toBe('succeeded'); return load() }
test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-markdown-e2e-')); hold = true; held = undefined; requests = []
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    requests.push(JSON.parse(Buffer.concat(chunks).toString()))
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (hold && requests.length === 1) { response.write(packet(prefix)); held = response; response.once('close', () => { held = undefined }) }
    else response.end(packet(markdown, 'stop') + 'data: [DONE]\n\n')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('测试地址不可用')
  await launch()
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  const entity = await command({ type: 'entity.create', name: 'Markdown 助手', presetId: 'assistant' })
  if (entity.kind !== 'entity') throw new Error('实体未创建')
  const session = await command({ type: 'session.create', entityId: entity.id, title: 'Markdown 会话' })
  if (session.kind !== 'session') throw new Error('会话未创建')
  sessionId = session.id
  await page.reload(); await selectSession()
})
test.afterEach(async () => {
  held?.destroy(); await app.close()
  server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('聊天与流式内容渲染 Markdown，编辑和再次发送保持原文，窄窗口代码与表格内部滚动', async () => {
  const userMarkdown = '# 用户问题\n\n**原始 Markdown**\n保持换行'
  await page.getByLabel('输入消息').fill(userMarkdown)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const streaming = page.getByTestId('streaming-message')
  await expect(streaming.getByRole('heading', { name: 'Markdown 回答', exact: true })).toBeVisible()
  await expect(streaming.locator('strong')).toHaveText('流式内容')
  await expect(streaming.getByText('身体：“发热。”')).toHaveCSS('color', 'rgb(255, 240, 203)')
  await expect(streaming.locator('pre code')).toHaveText('const sample = "<tag>";\n')
  await expect(page.locator('.from-user').getByRole('heading', { name: '用户问题', exact: true })).toBeVisible()
  expect(requests[0].messages.findLast((message) => message.role === 'user')?.content).toBe(userMarkdown)
  await expect.poll(() => !!held).toBe(true)
  held!.end(packet(suffix, 'stop') + 'data: [DONE]\n\n')
  const state = await finish(), assistant = state.session!.messages.at(-1)!
  expect(assistant.text).toBe(markdown)
  const owner = page.locator(`[data-message-id="${assistant.id}"]`)
  await expect(owner.getByRole('heading', { name: '列表与引用', exact: true })).toBeVisible()
  await expect(owner.locator('blockquote')).toHaveText('引用资料')
  await expect(owner.locator('.reply-font-color em')).toHaveText('发热')
  await expect(owner.locator('.reply-font-color em')).toHaveCSS('color', 'rgb(255, 240, 203)')
  await expect(owner.locator('del')).toHaveText('已移除项目')
  await expect(owner.getByRole('checkbox')).toHaveCount(2)
  await expect(owner.getByRole('checkbox').first()).toBeChecked()
  await expect(owner.getByRole('checkbox').first()).toBeDisabled()
  await expect(owner.getByRole('table')).toContainText('Markdown')
  await owner.getByRole('heading', { name: 'Markdown 回答', exact: true }).scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('markdown-chat.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(600, 850))
  await page.setViewportSize({ width: 600, height: 850 })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(600)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect(await owner.locator('pre').evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
  expect(await owner.locator('.markdown-table').evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
  await owner.getByRole('heading', { name: '列表与引用', exact: true }).scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('markdown-narrow.png'))
  await owner.getByRole('table').scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('markdown-table-narrow.png'))
  await owner.hover()
  await owner.getByRole('button', { name: '编辑', exact: true }).click()
  const editor = page.getByRole('region', { name: '编辑消息', exact: true }).getByRole('textbox', { name: '消息正文', exact: true })
  await expect(editor).toHaveValue(markdown)
  const edited = '# 编辑后的正文\n\n**继续保留原文**\n下一行'
  await editor.fill(edited)
  await page.getByRole('button', { name: '保存消息', exact: true }).click()
  await expect(owner.getByRole('heading', { name: '编辑后的正文', exact: true })).toBeVisible()
  expect((await load()).session!.messages.find((message) => message.id === assistant.id)?.text).toBe(edited)
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect.poll(() => requests.length).toBe(2)
  expect(requests[1].messages.findLast((message) => message.role === 'assistant')?.content).toBe(edited)
  await finish()
  await app.close(); await launch(); await selectSession()
  await expect(page.locator(`[data-message-id="${assistant.id}"]`).getByRole('heading', { name: '编辑后的正文', exact: true })).toBeVisible()
  expect((await load()).session!.messages.find((message) => message.id === assistant.id)?.text).toBe(edited)
})

test('长会话先显示末尾，上翻补齐历史时保留阅读位置，查找和请求仍包含开头', async () => {
  hold = false
  const count = 180
  await page.evaluate(async ({ sessionId, count }) => {
    const { session } = await window.chatsupiChat.load(sessionId)
    for (let i = 0; i < count; i++) await window.chatsupiChat.command({
      type: 'message.insert', sessionId, version: session!.version + i, role: i % 2 ? 'assistant' : 'user',
      text: `历史第${i + 1}条。\n\n沿着**河边**走，到码头再乘船。`,
    })
  }, { sessionId, count })
  const list = page.locator('.message-list'), cards = list.locator('[data-message-id]')
  const first = list.getByText('历史第1条。', { exact: true })
  for (const width of [1280, 540]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 850), width)
    await page.setViewportSize({ width, height: 850 })
    await page.reload(); await selectSession()
    await expect(cards.last()).toBeInViewport()
    await expect.poll(() => cards.count()).toBeGreaterThan(40)
    await expect(first).toHaveCount(0)
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
    if (width === 1280) {
      await page.getByRole('button', { name: '生成回复', exact: true }).click()
      await finish()
      expect(requests[0].messages.some(m => m.content.includes('历史第1条。'))).toBe(true)
      await expect(cards.last()).toContainText('Markdown 回答')
      await expect(first).toHaveCount(0)
    }
    const anchor = await list.evaluate(el => {
      el.scrollTop = 0
      const cards = el.querySelectorAll<HTMLElement>('[data-message-id]')
      return { id: cards[0].dataset.messageId, top: cards[0].getBoundingClientRect().top, count: cards.length }
    })
    await expect.poll(() => cards.count()).toBeGreaterThan(anchor.count)
    const row = list.locator(`[data-message-id="${anchor.id}"]`)
    await expect.poll(() => row.evaluate((el, top) => Math.abs(el.getBoundingClientRect().top - top), anchor.top)).toBeLessThan(3)
    await expect(first).toHaveCount(0)
    if (width === 540) {
      await row.locator('.markdown-body').click()
      await page.keyboard.press('Control+a')
      expect(await page.evaluate(() => getSelection()?.toString())).toContain('历史第1条。')
      await page.evaluate(() => getSelection()?.removeAllRanges())
    }
    await page.keyboard.press('Control+f')
    const find = page.getByRole('searchbox', { name: '查找会话消息' })
    await find.fill('历史第1条。')
    await expect(first).toBeInViewport()
    await find.press('Escape')
    await expect(first).toBeInViewport()
  }
})

test('超长正文能从末尾阅读、查找中间的对白，并跨行组复制原文', async () => {
  const lines = Array.from({ length: 720 }, (_, i) => `第${i + 1}行 她说：“${i === 230 ? '这就是路标' : '往山上走'}。”${'山路向前延伸。'.repeat(9)}`)
  const text = lines.join('\n')
  await command({ type: 'message.insert', sessionId, version: (await load()).session!.version, role: 'assistant', text })
  const list = page.locator('.message-list')
  for (const width of [1280, 540]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 850), width)
    await page.setViewportSize({ width, height: 850 })
    await page.reload(); await selectSession()
    const body = list.locator('.markdown-body').first()
    await expect(body.locator('.dialogue-text').last()).toBeInViewport()
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
    expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.keyboard.press('Control+f')
    const input = page.getByRole('searchbox', { name: '查找会话消息' })
    await input.fill('这就是路标')
    const mark = body.locator('.dialogue-text').filter({ hasText: '这就是路标' })
    await expect(mark).toBeInViewport()
    await input.press('Escape')
    await expect(input).toHaveCount(0)
    await expect(mark).toBeInViewport()
    const selected = await body.evaluate(el => {
      const range = document.createRange(), selection = getSelection()!
      range.selectNodeContents(el)
      selection.removeAllRanges(); selection.addRange(range)
      const content = selection.toString()
      selection.removeAllRanges()
      return content
    })
    expect(selected).toBe(text)
  }
})

test('长回复在流式追加时能补全表格、引用和对白，结束后保留完整原文', async () => {
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  const live = page.getByTestId('streaming-message')
  await expect(live.locator('pre code')).toBeVisible()
  const body = '\n```\n\n[路线][map]\n\n' + '## 行程\n\n- **上午**：散步\n- 下午：读 `notes.md`\n\n> 引用资料\n\n'.repeat(35) + '地点 | 时间\n---|---\n车站 | 上午'
  held!.write(packet(body))
  await expect(live.getByRole('table')).toContainText('车站')
  await expect(live.getByRole('link', { name: '路线' })).toHaveCount(0)
  const more = '\n公园 | 下午\n\n她说：“出发'
  held!.write(packet(more))
  await expect(live.getByRole('table')).toContainText('公园')
  await expect(live.locator('.dialogue-text').last()).toHaveText('“出发')
  const end = '吧。”\n\n[map]: https://example.com/trip'
  held!.write(packet(end))
  await expect(live.getByRole('link', { name: '路线' })).toHaveAttribute('href', 'https://example.com/trip')
  await expect(live.locator('.dialogue-text').last()).toHaveText('“出发吧。”')
  held!.end(packet('', 'stop') + 'data: [DONE]\n\n')
  const state = await finish()
  expect(state.session!.messages.at(-1)!.text).toBe(prefix + body + more + end)
  await expect(page.getByTestId('chat-message').last().getByRole('table')).toContainText('公园')
})

test('消息列与输入框在聊天区内居中，宽窄窗口均不溢出', async () => {
  hold = false
  await page.getByLabel('输入消息').fill('帮我整理一下今天的安排。')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const state = await finish()
  const [user, assistant] = state.session!.messages
  const userCard = page.locator(`[data-message-id="${user.id}"]`)
  const assistantCard = page.locator(`[data-message-id="${assistant.id}"]`)
  const replace = async (userText: string, assistantText: string) => {
    for (const [messageId, text, role] of [[user.id, userText, 'user'], [assistant.id, assistantText, 'assistant']] as const) {
      await command({ type: 'message.save', sessionId, version: (await load()).session!.version, messageId, text, role, enabled: true })
    }
    await page.reload(); await selectSession()
  }
  const resize = async (width: number) => {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 900), width)
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
  }
  const alignment = async () => {
    const bounds = await page.locator('.message-column').evaluate((element) => {
      const box = element.getBoundingClientRect(), list = element.parentElement!
      const panel = list.parentElement!.getBoundingClientRect()
      const composer = list.parentElement!.querySelector('.composer-shell')!.getBoundingClientRect()
      return { left: box.left, right: box.right, width: box.width, panelLeft: panel.left, panelWidth: panel.width, viewportWidth: innerWidth, composerLeft: composer.left, composerWidth: composer.width, overflow: list.scrollWidth > list.clientWidth }
    })
    const a = (await assistantCard.boundingBox())!, u = (await userCard.boundingBox())!
    const bubble = (await userCard.getByTestId('user-message-bubble').boundingBox())!, footer = (await userCard.locator('> .reply-footer').boundingBox())!
    expect(bubble.x + bubble.width).toBeCloseTo(bounds.right, 0)
    expect(footer.y).toBeGreaterThanOrEqual(bubble.y + bubble.height)
    expect(footer.x + footer.width).toBeCloseTo(bounds.right, 0)
    await expect(userCard.getByTestId('user-message-bubble').locator('.message-info, .message-action-menu')).toHaveCount(0)
    expect(Math.abs(a.x - bounds.left)).toBeLessThanOrEqual(1)
    const gutter = bounds.viewportWidth >= 1200 ? 32 : bounds.viewportWidth >= 760 ? 20 : 12
    const width = Math.min(880, bounds.panelWidth - 2 * gutter)
    const left = bounds.panelLeft + (bounds.panelWidth - width) / 2
    expect(bounds.left).toBeCloseTo(left, 0)
    expect(bounds.width).toBeCloseTo(width, 0)
    expect(bounds.composerLeft).toBeCloseTo(left, 0)
    expect(bounds.composerWidth).toBeCloseTo(width, 0)
    expect(Math.abs(u.x + u.width - bounds.right)).toBeLessThanOrEqual(1)
    expect(a.width).toBeCloseTo(bounds.width, 0)
    expect(u.x - bounds.left).toBeGreaterThanOrEqual(23)
    expect(u.width).toBeLessThanOrEqual(720)
    expect(bounds.overflow).toBe(false)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    for (const card of [userCard, assistantCard]) await expect(card.locator('.markdown-body').last()).toHaveCSS('text-align', 'left')
    return { a, u, bounds }
  }

  await replace('帮我整理一下今天的安排。', '好的，先把今天要做的事列出来。')
  for (const width of [1280, 1920, 800, 480]) {
    await resize(width)
    const { u, bounds } = await alignment()
    expect(u.width).toBeLessThan(bounds.width * .85)
    if (width >= 1280) expect(bounds.width).toBe(880)
    await captureWindow(app, test.info().outputPath(`message-layout-short-${width}.png`))
  }

  await resize(1920)
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  const context = page.getByRole('complementary', { name: '会话上下文' })
  await expect(context).toBeVisible()
  for (const width of [1920, 1280]) {
    await resize(width)
    const { bounds } = await alignment()
    expect(bounds.panelLeft + bounds.panelWidth).toBeCloseTo((await context.boundingBox())!.x, 0)
  }
  await page.getByRole('button', { name: '关闭上下文', exact: true }).click()

  const code = `\`\`\`ts\nconst schedule = "${'task-'.repeat(70)}";\n\`\`\``
  const table = '| 事项 | 时间 | 地点 | 优先级 | 状态 | 备注 |\n| --- | --- | --- | --- | --- | --- |\n| 整理资料 | 上午 | 工作室 | 高 | 待处理 | 保留原始记录 |'
  await replace(`## 今天的安排\n\n${code}`, `## 整理建议\n\n${'先确认今天必须完成的事项，再为其余安排保留余地。'.repeat(30)}\n\n${code}\n\n${table}`)
  for (const width of [1280, 480]) {
    await resize(width)
    const { a, u } = await alignment()
    if (width === 1280) {
      expect(a.width).toBe(880)
      expect(u.width).toBeCloseTo(880 * .76, 0)
    }
    for (const card of [userCard, assistantCard]) {
      expect(await card.locator('pre').evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
      await expect(card.getByRole('button', { name: '编辑', exact: true })).toBeEnabled()
    }
    if (width === 480) expect(await assistantCard.locator('.markdown-table').evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
    await assistantCard.getByRole('heading', { name: '整理建议', exact: true }).scrollIntoViewIfNeeded()
    await captureWindow(app, test.info().outputPath(`message-layout-long-${width}.png`))
  }
})

test('右键按选区、输入框、代码块和链接提供最小菜单', async () => {
  hold = false
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  const state = await finish(), owner = page.locator(`[data-message-id="${state.session!.messages.at(-1)!.id}"]`)
  // 拦住系统弹窗和剪贴板写入，在隐藏窗口中检查真正右键产生的原生菜单。
  const menus = await app.evaluateHandle(({ Menu, clipboard }) => {
    const shown: string[][] = [], copied: string[] = []
    let items: Electron.MenuItem[]
    Menu.prototype.popup = function () { items = this.items; shown.push(items.map(item => item.label)) }
    clipboard.writeText = async text => { copied.push(text) }
    return { shown, copied, roles: () => items.map(item => item.role), chooseCopy: () => items[0].click() }
  })
  const next = async (labels: string[]) => {
    await expect.poll(() => menus.evaluate(m => m.shown)).toEqual([labels])
    await menus.evaluate(m => m.shown.shift())
  }
  const input = page.getByLabel('输入消息')
  await input.fill('输入框里选中的文字')
  await input.click({ button: 'right', position: { x: 8, y: 10 } })
  await next(['粘贴'])
  await input.selectText()
  await input.click({ button: 'right', position: { x: 25, y: 18 } })
  await next(['剪切', '复制', '粘贴'])
  expect(await menus.evaluate(m => m.roles())).toEqual(['cut', 'copy', 'paste'])

  const title = owner.getByRole('heading', { name: 'Markdown 回答', exact: true })
  await title.click({ button: 'right' })
  await expect.poll(() => menus.evaluate(m => m.shown)).toEqual([
    expect.arrayContaining(['复制消息', '编辑消息', '从上下文排除', '重新生成回复']),
  ])
  await menus.evaluate(m => m.shown.shift())
  const code = owner.locator('pre code')
  await code.click({ button: 'right', position: { x: 4, y: 5 } })
  await next(['复制代码'])
  await menus.evaluate(m => m.chooseCopy())
  expect(await menus.evaluate(m => m.copied.pop())).toBe(await code.textContent())
  await code.evaluate(el => {
    const range = document.createRange()
    range.setStart(el.firstChild!, 0); range.setEnd(el.firstChild!, 5)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
  })
  await code.click({ button: 'right', position: { x: 4, y: 5 } })
  await next(['复制'])
  expect(await menus.evaluate(m => m.roles())).toEqual(['copy'])
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('const')
  await page.evaluate(() => getSelection()!.removeAllRanges())

  await owner.getByRole('link', { name: '文档', exact: true }).click({ button: 'right' })
  await next(['复制链接地址'])
  await menus.evaluate(m => m.chooseCopy())
  expect(await menus.evaluate(m => m.copied.pop())).toBe('https://example.com/docs?from=chat')
})

test('Markdown 外链交给系统浏览器，HTML 和非 HTTP(S) 内容不能执行或导航应用', async () => {
  hold = false
  await app.evaluate(({ shell }) => {
    const urls: string[] = []
    ;(globalThis as typeof globalThis & { markdownOpenedUrls: string[] }).markdownOpenedUrls = urls
    shell.openExternal = async (url: string) => { urls.push(url) }
  })
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  const state = await finish(), owner = page.locator(`[data-message-id="${state.session!.messages.at(-1)!.id}"]`)
  await expect(owner.locator('script, img, iframe')).toHaveCount(0)
  await expect(owner.getByRole('link', { name: '危险脚本', exact: true })).toHaveCount(0)
  await expect(owner.getByRole('link', { name: '本地文件', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => 'markdownExecuted' in window)).toBe(false)
  await expect(owner.getByRole('link', { name: '图片：图片说明', exact: true })).toHaveAttribute('href', 'https://images.example/picture.png')
  const originalUrl = page.url()
  await owner.getByRole('link', { name: '文档', exact: true }).click()
  await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { markdownOpenedUrls: string[] }).markdownOpenedUrls)).toEqual(['https://example.com/docs?from=chat'])
  expect(page.url()).toBe(originalUrl)
  expect(app.windows()).toHaveLength(1)
  await page.evaluate(() => { window.open('file:///C:/secret.txt', '_blank'); window.open('data:text/html,<script>1</script>', '_blank') })
  expect(await app.evaluate(() => (globalThis as typeof globalThis & { markdownOpenedUrls: string[] }).markdownOpenedUrls)).toEqual(['https://example.com/docs?from=chat'])
  expect(page.url()).toBe(originalUrl)
  expect(app.windows()).toHaveLength(1)
})
