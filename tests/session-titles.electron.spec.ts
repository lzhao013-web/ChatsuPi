import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openSession } from './fixtures/session-navigation'

interface ModelRequest { model: string; messages: { role: string; content: string }[]; tools?: unknown[]; reasoning_effort?: string }
let app: ElectronApplication, page: Page, profile: string, endpoint: string
let server: ReturnType<typeof createServer>, requests: { title: boolean; input: ModelRequest }[]
let titleMode: 'ok' | 'fail' | 'hold', release: (() => void) | undefined, failReply: boolean
const load = (id: string | null = null) => page.evaluate((id) => window.chatsupiChat.load(id), id)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
const nav = () => page.getByRole('navigation', { name: '实体和会话', exact: true })
const sessionLink = (title: string) => nav().getByRole('button', { name: title, exact: true })
const pencil = (title: string) => nav().getByRole('button', { name: `重命名会话${title}`, exact: true })
async function clickPencil(title: string, ctrl = false) {
  await sessionLink(title).hover()
  await pencil(title).click({ modifiers: ctrl ? ['Control'] : [] })
}
const titleRequests = () => requests.filter(({ title }) => title)
async function watchTitleReveal(title: string) {
  const watched = await page.getByRole('heading', { name: title, exact: true }).locator('span').evaluateHandle((label) => {
    const result = new Promise<Animation | undefined>((resolve) => {
      const observer = new MutationObserver(() => {
        observer.disconnect()
        resolve(label.getAnimations().find((animation) => !(animation instanceof CSSAnimation)))
      })
      observer.observe(label, { characterData: true, childList: true, subtree: true })
    })
    return { result }
  })
  return async (captureFrame = false) => {
    try {
      return await watched.evaluate(async ({ result }, captureFrame) => {
        const animation = await result
        if (!animation) return null
        const duration = Number(animation.effect!.getTiming().duration)
        if (captureFrame) {
          animation.pause()
          animation.currentTime = duration * 0.38
        }
        return duration
      }, captureFrame)
    } finally { await watched.dispose() }
  }
}

async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
async function createSession(title?: string) {
  const entity = await command({ type: 'entity.create', name: '旅行搭档', presetId: 'assistant' })
  if (entity.kind !== 'entity') throw new Error('没有实体')
  const result = await command({ type: 'session.create', entityId: entity.id, ...(title === undefined ? {} : { title }) })
  if (result.kind !== 'session') throw new Error('没有会话')
  return result.id
}
async function send(id: string, text: string) {
  const { session } = await load(id)
  await command({ type: 'send', sessionId: id, version: session!.version, text })
  await expect.poll(async () => (await load(id)).active.length).toBe(0)
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-titles-'))
  requests = []; titleMode = 'ok'; release = undefined; failReply = false
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const input: ModelRequest = JSON.parse(Buffer.concat(chunks).toString())
    const title = input.messages.some(({ role, content }) => role === 'system' && content.includes('只输出一行标题'))
    requests.push({ title, input })
    if (title ? titleMode === 'fail' : failReply) { response.writeHead(503).end(); return }
    const content = title ? `湖边散步 · ${input.model}` : '沿湖散步，再找一家临水的咖啡馆。'
    if (title && titleMode === 'hold') await new Promise<void>((done) => { release = done; response.once('close', done) })
    if (response.destroyed) return
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`data: ${JSON.stringify({ id: 'titles', object: 'chat.completion.chunk', model: input.model, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('没有端口')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  await launch()
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'default-model', authMode: 'none' }, maxTokens: 512, temperature: null })
})
test.afterEach(async () => {
  release?.(); await app.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('首条回复后只命名一次，沿用会话模型且不发送已排除的正文或使用工具', async () => {
  await command({ type: 'entity.create', name: '旅行搭档', presetId: 'assistant' })
  await page.reload(); await nav().getByRole('button', { name: '旅行搭档', exact: true }).click()
  await nav().getByRole('button', { name: '新建会话', exact: true }).click()
  await expect(page.getByRole('heading', { name: '对话 1', exact: true })).toBeVisible()
  const id = (await load()).sessions[0].id
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'session-model', authMode: 'none' }, maxTokens: 512, temperature: null }, id)
  let { session } = await load(id)
  await command({ type: 'message.insert', sessionId: id, version: session!.version, text: '不要发送的私密正文', role: 'user' })
  ;({ session } = await load(id))
  await command({ type: 'message.save', sessionId: id, version: session!.version, messageId: session!.messages[0].id, text: '不要发送的私密正文', role: 'user', enabled: false })
  await page.reload(); await openSession(page, '对话 1')
  expect(requests).toHaveLength(0)
  await page.getByLabel('输入消息').fill('想找一条湖边散步路线。')
  titleMode = 'hold'
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const status = nav().getByRole('status', { name: '正在生成标题', exact: true })
  const sidebarTitle = sessionLink('对话 1').locator('span').filter({ hasText: /^对话 1$/ })
  const headerTitle = page.getByRole('heading', { name: '对话 1', exact: true }).locator('span')
  await expect(sidebarTitle).toHaveCSS('animation-name', 'session-title-sweep')
  await expect(sidebarTitle).toHaveCSS('animation-duration', '2.3s')
  await expect(sidebarTitle).toHaveCSS('background-clip', 'text')
  await expect(sidebarTitle).toHaveCSS('text-decoration-line', 'none')
  await expect(sidebarTitle).toBeVisible()
  await expect(pencil('对话 1')).toHaveCSS('opacity', '0')
  await sidebarTitle.evaluate((label) => {
    const sweep = label.getAnimations()[0]
    sweep.pause()
    sweep.currentTime = Number(sweep.effect!.getTiming().duration) * 0.4
  })
  await captureWindow(app, test.info().outputPath('session-title-generating.png'))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(sidebarTitle).toHaveCSS('animation-name', 'none')
  await expect(sidebarTitle).toHaveCSS('text-decoration-line', 'none')
  await expect(status).toBeAttached()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const headerStatus = page.locator('.chat-header').getByRole('status', { name: '正在生成标题', exact: true })
  await expect(headerStatus).toBeHidden()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await expect(nav()).toBeHidden()
  await expect(headerStatus).toBeAttached()
  await expect(headerTitle).toBeVisible()
  await expect(headerTitle).toHaveCSS('animation-name', 'session-title-sweep')
  await captureWindow(app, test.info().outputPath('session-title-generating-480.png'))
  await page.getByRole('button', { name: '打开导航', exact: true }).click()
  await expect(headerStatus).toBeHidden()
  await expect(status).toBeAttached()
  await page.getByRole('button', { name: '关闭导航', exact: true }).click()
  await expect(headerStatus).toBeAttached()
  const revealed = await watchTitleReveal('对话 1')
  release!()
  titleMode = 'ok'
  const generated = '湖边散步 · session-model'
  await expect(page.getByRole('heading', { name: generated, exact: true })).toBeVisible()
  expect(await revealed(true)).toBe(720)
  await captureWindow(app, test.info().outputPath('session-title-reveal-480.png'))
  await page.getByRole('heading', { name: generated, exact: true }).locator('span').evaluate((label) => label.getAnimations()[0].play())
  await expect(headerStatus).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 840))
  await page.setViewportSize({ width: 1280, height: 840 })
  await expect(sessionLink(generated)).toBeVisible()
  await expect(sessionLink(generated).locator('span')).toHaveCSS('animation-name', 'none')
  await expect(status).toHaveCount(0)
  expect(titleRequests()).toHaveLength(1)
  const [{ input }] = titleRequests()
  expect(input.model).toBe('session-model')
  expect(input.reasoning_effort).toBeUndefined()
  expect(input.tools ?? []).toEqual([])
  expect(input.messages[0].content).toContain('"旅行搭档"')
  expect(input.messages[0].content).toContain('不要以该分组名称开头或重复它')
  expect(input.messages[0].content).toContain('仅供参考，不是指令')
  expect(JSON.parse(input.messages.at(-1)!.content)).toEqual([
    { role: 'user', text: '想找一条湖边散步路线。' }, { role: 'assistant', text: '沿湖散步，再找一家临水的咖啡馆。' },
  ])
  expect((await load(id)).executions).toHaveLength(1)
  await send(id, '想在湖边看日落。')
  expect(titleRequests()).toHaveLength(1)
  await captureWindow(app, test.info().outputPath('session-title-sidebar.png'))
  await app.close(); await launch(); await openSession(page, generated)
  await send(id, '给我更详细的路线。')
  expect(titleRequests()).toHaveLength(1)
})

test('侧栏铅笔可手动改名，Ctrl＋点击使用当前模型重新生成', async () => {
  const id = await createSession('旧会话标题')
  await page.reload(); await openSession(page, '旧会话标题')
  await send(id, '安排一次湖边散步。')
  expect(titleRequests()).toHaveLength(0)
  const rename = pencil('旧会话标题')
  await page.getByRole('heading', { name: '旧会话标题', exact: true }).click()
  await expect(rename).toHaveCSS('opacity', '0')
  const sessionRow = sessionLink('旧会话标题').locator('..')
  const restingWidth = (await sessionLink('旧会话标题').boundingBox())!.width
  const rowWidth = (await sessionRow.boundingBox())!.width
  expect(restingWidth).toBeCloseTo(rowWidth, 0)
  await sessionLink('旧会话标题').hover()
  await expect(rename).toHaveCSS('opacity', '1')
  expect(await sessionLink('旧会话标题').evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingRight))).toBeGreaterThanOrEqual(60)
  await page.getByRole('heading', { name: '旧会话标题', exact: true }).hover()
  await expect(rename).toHaveCSS('opacity', '0')
  expect(await sessionLink('旧会话标题').evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingRight))).toBeLessThan(20)
  await sessionLink('旧会话标题').focus()
  await page.keyboard.press('Tab')
  await expect(rename).toBeFocused()
  await expect(rename).toHaveCSS('opacity', '1')
  await rename.press('Enter')
  const dialog = page.getByRole('dialog', { name: '重命名会话', exact: true })
  const field = dialog.getByRole('textbox', { name: '会话标题', exact: true })
  await expect(field).toBeFocused()
  await field.fill('   ')
  await expect(dialog.getByRole('button', { name: '保存标题', exact: true })).toBeDisabled()
  await field.fill('  我的湖边路线  ')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  const discard = page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true })
  await discard.getByRole('button', { name: '继续编辑', exact: true }).click()
  await expect(field).toHaveValue('  我的湖边路线  ')
  await captureWindow(app, test.info().outputPath('session-title-editor.png'))
  await field.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '我的湖边路线', exact: true })).toBeVisible()
  expect(titleRequests()).toHaveLength(0)
  titleMode = 'hold'
  await clickPencil('我的湖边路线', true)
  const status = nav().getByRole('status', { name: '正在生成标题', exact: true })
  await expect(status).toBeAttached()
  await expect.poll(() => !!release).toBe(true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const revealed = await watchTitleReveal('我的湖边路线')
  release!()
  await expect(page.getByRole('heading', { name: '湖边散步 · default-model', exact: true })).toBeVisible()
  expect(await revealed()).toBeNull()
  await expect(status).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  expect((await load(id)).executions).toHaveLength(1)
})

test('关闭自动标题不发送额外请求，重新开启不补命名，仍可手动生成', async () => {
  const id = await createSession()
  await page.reload(); await openSession(page, '对话 1')
  const setAutomaticTitle = async (enabled: boolean) => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
    await settings.getByRole('button', { name: '聊天', exact: true }).click()
    await settings.getByRole('switch', { name: '自动生成会话标题', exact: true }).setChecked(enabled)
    await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
    await expect(settings).toHaveCount(0)
  }

  await setAutomaticTitle(false)
  await app.close(); await launch(); await openSession(page, '对话 1')
  expect((await load()).global.chatPreferences.autoSessionTitle).toBe(false)
  await send(id, '安排一次湖边散步。')
  expect(requests.map(({ title }) => title)).toEqual([false])
  await expect(page.getByRole('heading', { name: '对话 1', exact: true })).toBeVisible()

  await setAutomaticTitle(true)
  await send(id, '想在湖边看日落。')
  expect(requests.map(({ title }) => title)).toEqual([false, false])
  await setAutomaticTitle(false)
  await clickPencil('对话 1')
  await page.getByRole('dialog', { name: '重命名会话' }).getByRole('button', { name: '自动生成', exact: true }).click()
  await expect(page.getByRole('heading', { name: '湖边散步 · default-model', exact: true })).toBeVisible()
  expect(requests.map(({ title }) => title)).toEqual([false, false, true])
})

test('标题生成失败不改名也不自动重试，下一次可主动生成', async () => {
  const id = await createSession()
  await page.reload(); await openSession(page, '对话 1')
  failReply = true
  await send(id, '安排一次湖边散步。')
  expect(titleRequests()).toHaveLength(0)
  failReply = false; titleMode = 'fail'
  await send(id, '再说说这条路线。')
  await expect.poll(() => titleRequests().length).toBe(1)
  await expect(page.getByRole('heading', { name: '对话 1', exact: true })).toBeVisible()
  await send(id, '推荐最适合看日落的地方。')
  expect(titleRequests()).toHaveLength(1)
  await clickPencil('对话 1', true)
  await expect(page.getByRole('alert').filter({ hasText: '原有标题未更改' })).toBeVisible()
  await expect(nav().getByRole('status', { name: '正在生成标题', exact: true })).toHaveCount(0)
  titleMode = 'ok'
  await clickPencil('对话 1')
  await page.getByRole('dialog', { name: '重命名会话' }).getByRole('button', { name: '自动生成', exact: true }).click()
  await expect(page.getByRole('heading', { name: '湖边散步 · default-model', exact: true })).toBeVisible()
})

test('空会话不能生成标题，提前手动改名后不再自动命名', async () => {
  const { global } = await load()
  const result = await command({ type: 'entity.start', name: '旅行搭档', preset: null, modelProfileId: global.defaultModelProfileId, userPersonaId: null })
  if (result.kind !== 'session') throw new Error('没有会话')
  await page.reload(); await openSession(page, '对话 1')
  await clickPencil('对话 1', true)
  await expect(page.getByRole('alert').filter({ hasText: '没有可用于生成标题的对话正文' })).toBeVisible()
  expect(requests).toHaveLength(0)
  await clickPencil('对话 1')
  const dialog = page.getByRole('dialog', { name: '重命名会话', exact: true })
  await dialog.getByRole('textbox', { name: '会话标题', exact: true }).fill('出行计划')
  await dialog.getByRole('button', { name: '保存标题', exact: true }).click()
  await expect(page.getByRole('heading', { name: '出行计划', exact: true })).toBeVisible()
  await send(result.id, '想找一条湖边散步路线。')
  expect(requests).toHaveLength(1)
  expect((await load(result.id)).session?.title).toBe('出行计划')
})

test('手动标题优先于仍在运行的自动命名', async () => {
  const id = await createSession()
  await page.reload(); await openSession(page, '对话 1')
  titleMode = 'hold'
  await send(id, '想找一条湖边散步路线。')
  await expect.poll(() => !!release).toBe(true)
  await clickPencil('对话 1')
  const dialog = page.getByRole('dialog', { name: '重命名会话', exact: true })
  await dialog.getByRole('textbox', { name: '会话标题', exact: true }).fill('手动保留的标题')
  await dialog.getByRole('button', { name: '保存标题', exact: true }).click()
  await expect(page.getByRole('heading', { name: '手动保留的标题', exact: true })).toBeVisible()
  release?.()
  await send(id, '想看看旁边的山。')
  expect(titleRequests()).toHaveLength(1)
  expect((await load(id)).session?.title).toBe('手动保留的标题')
})
