import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { changeDefaultPersona, configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openSession } from './fixtures/session-navigation'
import { openEntitySettings } from './fixtures/entity-actions'

let app: ElectronApplication, page: Page, profile: string, sources: string
let files: { avatar: string; cover: string; background: string }
let server: ReturnType<typeof createServer>, requests: string[], replyText: string
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
const load = (id: string | null = null): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), id)
const projectEntity = (state: ChatState) => state.entities.find(item => item.name === '项目助手')!
const command = (value: ChatCommand) => page.evaluate((value) => window.chatsupiChat.command(value), value)
async function noCover() {
  expect(await page.getByRole('group', { name: '实体封面', exact: true }).count()).toBe(0)
  await expect(page.locator('.entity-cover, img[alt="实体封面"], img[alt="预设封面"]')).toHaveCount(0)
}
async function create(name: string, preset = '') {
  await page.getByRole('navigation', { name: '实体和会话' }).getByRole('button', { name: '新建实体', exact: true }).click()
  await page.locator(`[role="radio"][data-preset-id="${preset}"]`).click()
  if (preset) await expect(page.getByRole('dialog', { name: '新建实体', exact: true }).getByTestId('create-preset-preview').locator('strong')).toBeVisible()
  await noCover()
  if (preset) await captureWindow(app, test.info().outputPath(`preset-preview-${name}.png`))
  await page.getByLabel('实体名称', { exact: true }).fill(name)
  await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '新建实体', exact: true })).toHaveCount(0)
  const state = await load()
  return state.entities.find((item) => item.name === name)!
}
async function decoded(selector: string) {
  await expect.poll(() => page.locator(selector).evaluateAll((images) => images.length > 0 && images.every((image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0))).toBe(true)
}
async function selectImage(label: string, path: string) {
  await page.getByRole('group', { name: label, exact: true }).locator('input[type="file"]').setInputFiles(path)
  return page.getByRole('dialog', { name: `编辑${label}`, exact: true })
}
async function pick(label: string, path: string) {
  const editor = await selectImage(label, path)
  await editor.getByRole('button', { name: '使用原图', exact: true }).click()
  await expect(editor).toHaveCount(0)
}
async function importFile(path: string) {
  return page.evaluate((bytes) => window.chatsupiImages.importImage(new Uint8Array(bytes)), [...await readFile(path)])
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-appearance-')); sources = join(profile, 'originals'); await mkdir(sources)
  requests = []
  replyText = '🐷 图片只用于界面，回复使用文本。'
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    requests.push(Buffer.concat(chunks).toString())
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`data: ${JSON.stringify({ id: 'appearance', choices: [{ index: 0, delta: { role: 'assistant', content: replyText }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('测试地址不可用')
  await launch()
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  const images = await page.evaluate(() => {
    const image = (kind: string) => {
      const canvas = document.createElement('canvas'); canvas.width = kind === 'avatar' ? 256 : 1200; canvas.height = kind === 'avatar' ? 256 : 600
      const ctx = canvas.getContext('2d')!, gradient = ctx.createLinearGradient(0, 0, canvas.width, canvas.height)
      gradient.addColorStop(0, kind === 'avatar' ? '#cc8139' : '#d1d5bf'); gradient.addColorStop(1, kind === 'avatar' ? '#6d4933' : '#f4dfbc')
      ctx.fillStyle = gradient; ctx.fillRect(0, 0, canvas.width, canvas.height)
      if (kind === 'avatar') { ctx.fillStyle = '#fff2db'; ctx.font = 'bold 140px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('林', 128, 140) }
      else {
        for (const [y, color] of [[260, '#bbc7b4'], [380, '#8baca2'], [500, '#658d88']] as const) {
          ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(0, y)
          ctx.bezierCurveTo(300, y - 150, 600, y + 80, 1200, y - 110); ctx.lineTo(1200, 600); ctx.lineTo(0, 600); ctx.fill()
        }
      }
      return canvas.toDataURL('image/png').split(',')[1]
    }
    return { avatar: image('avatar'), cover: image('cover'), background: image('background') }
  })
  files = { avatar: join(sources, 'avatar.png'), cover: join(sources, 'cover.png'), background: join(sources, 'background.png') }
  for (const key of ['avatar', 'cover', 'background'] as const) await writeFile(files[key], Buffer.from(images[key], 'base64'))
  await page.reload()
  await page.getByRole('button', { name: '空白实体', exact: true }).click()
  await page.getByLabel('实体名称', { exact: true }).fill('项目助手')
  await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()
  await expect(page.getByLabel('输入消息')).toBeVisible()
})
test.afterEach(async () => {
  await app.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('外观调色独立于明暗，浅深色实时预览，保存后覆盖工作区、暗图及启动底色', async () => {
  const open = async () => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
    await settings.getByRole('button', { name: '外观', exact: true }).click()
    return settings
  }
  replyText = '她说：“按 *原计划* 出发。”\n\n<font color="#8068AD">内容指定颜色</font>'
  await page.getByLabel('输入消息').fill('现在出发吗？')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const reply = page.locator('.from-assistant[data-message-id] .markdown-body')
  await expect(reply.locator('.reply-font-color')).toHaveCSS('color', 'rgb(128, 104, 173)')
  const entity = projectEntity(await load())
  await command({ type: 'entity.pin', id: entity.id, pinned: true })
  await page.reload()
  await openSession(page, '对话 1')
  let settings = await open()
  let root = page.locator('html')
  const defaultAccent = 'rgb(234, 179, 75)'
  const lightPreview = () => settings.locator('.palette-previews [data-theme="light"]')
  const darkPreview = () => settings.locator('.palette-previews [data-theme="dark"]')
  const buttonFill = (target: ReturnType<typeof lightPreview>) => target.locator('.palette-sample-submit').evaluate((element) => getComputedStyle(element).backgroundColor)
  const dialogueStyle = (target: typeof root) => target.locator('.dialogue-text em').evaluate((element) => {
    const emphasis = getComputedStyle(element)
    return { dialogue: getComputedStyle(element.parentElement!).color, color: emphasis.color, underline: emphasis.textDecorationColor }
  })
  await expect(settings.getByRole('button', { name: '暖金', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const warmLightDialogue = await dialogueStyle(lightPreview())
  const warmDarkDialogue = await dialogueStyle(darkPreview())
  await captureWindow(app, test.info().outputPath('palette-default-wide.png'))
  await settings.getByRole('button', { name: '月影紫藤', exact: true }).click()
  await expect(settings.getByRole('button', { name: '月影紫藤', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(settings.getByLabel('强调色', { exact: true })).toHaveValue('#655687')
  await expect(settings.getByLabel('底色基调', { exact: true })).toHaveValue('#dad5e8')
  await captureWindow(app, test.info().outputPath('palette-wisteria.png'))
  await settings.getByRole('button', { name: '天青汝窑', exact: true }).press('Space')
  await expect(settings.getByRole('button', { name: '天青汝窑', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(settings.getByLabel('强调色', { exact: true })).toHaveValue('#3b7368')
  await expect(settings.getByLabel('底色基调', { exact: true })).toHaveValue('#cfe0da')
  const celadonLightFill = await buttonFill(lightPreview())
  for (const [preview, warm] of [[lightPreview(), warmLightDialogue], [darkPreview(), warmDarkDialogue]] as const) {
    const celadon = await dialogueStyle(preview)
    expect(celadon.dialogue).not.toBe(warm.dialogue)
    expect(celadon.color).not.toBe(warm.color)
    expect(celadon.underline).not.toBe(warm.underline)
  }
  expect(celadonLightFill).not.toBe(defaultAccent)
  await expect(lightPreview()).not.toHaveCSS('background-color', 'rgb(250, 249, 246)')
  await expect(darkPreview()).not.toHaveCSS('background-color', 'rgb(24, 21, 18)')
  await captureWindow(app, test.info().outputPath('palette-celadon.png'))

  await settings.getByLabel('强调色', { exact: true }).fill('#8b4e90')
  await expect(settings.getByText('自定义', { exact: true })).toBeVisible()
  const customLightFill = await buttonFill(lightPreview())
  const customDarkFill = await buttonFill(darkPreview())
  const customLightDialogue = await dialogueStyle(lightPreview())
  const customDarkDialogue = await dialogueStyle(darkPreview())
  expect(customLightFill).not.toBe(celadonLightFill)
  expect(customDarkFill).not.toBe(defaultAccent)
  await expect(settings.getByLabel('底色基调', { exact: true })).toHaveValue('#cfe0da')
  const previewBase = await lightPreview().evaluate((element) => getComputedStyle(element).backgroundColor)
  await settings.getByRole('button', { name: '恢复暖色底色', exact: true }).click()
  await expect(lightPreview()).toHaveCSS('background-color', 'rgb(250, 249, 246)')
  await expect(settings.getByLabel('强调色', { exact: true })).toHaveValue('#8b4e90')
  await settings.getByLabel('底色基调', { exact: true }).fill('#cfe0da')
  await expect(lightPreview()).toHaveCSS('background-color', previewBase)
  await expect(root).toHaveCSS('background-color', 'rgb(250, 249, 246)')
  expect((await load()).global.appearance?.palette).toBeUndefined()

  await settings.getByRole('button', { name: '聊天', exact: true }).click()
  await settings.getByRole('button', { name: '外观', exact: true }).click()
  await expect(settings.getByLabel('强调色', { exact: true })).toHaveValue('#8b4e90')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 720))
  await page.setViewportSize({ width: 480, height: 720 })
  await settings.locator('.palette-previews').evaluate((element) => element.scrollIntoView({ block: 'nearest' }))
  expect(await settings.locator('.palette-workbench').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('palette-custom-narrow.png'))
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  await expect(root).toHaveCSS('background-color', previewBase)
  const generate = page.getByRole('button', { name: '生成回复', exact: true })
  await expect(generate).toHaveCSS('background-color', customLightFill)
  expect(await dialogueStyle(reply)).toEqual(customLightDialogue)
  await expect(reply.locator('.reply-font-color')).toHaveCSS('color', 'rgb(128, 104, 173)')
  const nav = page.getByRole('navigation', { name: '实体和会话', exact: true })
  await page.getByRole('button', { name: '打开导航', exact: true }).click()
  const pin = nav.locator('.entity-pin-mark')
  await expect(pin).toBeVisible()
  const interfaceAccent = await nav.evaluate((element) => {
    const swatch = document.createElement('i')
    swatch.style.color = 'var(--primary)'
    element.append(swatch)
    const color = getComputedStyle(swatch).color
    swatch.remove()
    return color
  })
  await expect(pin).toHaveCSS('color', interfaceAccent)
  await page.keyboard.press('Escape')
  expect((await load()).global.appearance?.palette).toEqual({ accent: '#8b4e90', base: '#cfe0da' })
  const darkWallpaper = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64
    const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#141828'; ctx.fillRect(0, 0, 64, 64)
    const bytes = Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]), (char) => char.charCodeAt(0))
    return window.chatsupiImages.importImage(bytes)
  })
  const { global } = await load()
  await command({ type: 'global.save', config: { ...global, appearance: { ...global.appearance, background: darkWallpaper } } })
  await page.reload()
  await openSession(page, '对话 1')
  const workspace = page.locator('.workspace')
  await expect(workspace).toHaveAttribute('data-bg-tone', 'dark')
  await expect(generate).toHaveCSS('background-color', customDarkFill)
  const wallpaperDialogue = await dialogueStyle(reply)
  expect(wallpaperDialogue.dialogue).not.toBe(customLightDialogue.dialogue)
  expect(wallpaperDialogue.color).not.toBe(warmDarkDialogue.color)
  await expect(reply.locator('.reply-font-color')).toHaveCSS('color', 'rgb(128, 104, 173)')
  const focusColor = (target: typeof root) => target.evaluate((element) => getComputedStyle(element).getPropertyValue('--primary'))
  const lightFocus = await focusColor(root)
  const wallpaperBody = workspace.locator('.workspace-body')
  expect(await focusColor(wallpaperBody)).not.toBe(lightFocus)
  await expect(root).toHaveCSS('background-color', previewBase)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
  await expect(generate).toHaveCSS('background-color', customLightFill)
  await expect.poll(() => focusColor(wallpaperBody)).toBe(lightFocus)
  await cdp.detach()

  await app.close(); await launch()
  root = page.locator('html')
  await expect(root).toHaveCSS('background-color', previewBase)
  const rgbHex = '#' + previewBase.match(/\d+/g)!.map((value) => Number(value).toString(16).padStart(2, '0')).join('')
  expect((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor())).toLowerCase()).toBe(rgbHex)
  settings = await open()
  const darkBase = await darkPreview().evaluate((element) => getComputedStyle(element).backgroundColor)
  await settings.getByRole('combobox', { name: '界面主题', exact: true }).selectOption('dark')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(root).toHaveCSS('background-color', darkBase)
  expect(await dialogueStyle(darkPreview())).toEqual(customDarkDialogue)
  await expect(settings.getByLabel('底色基调', { exact: true })).toHaveValue('#cfe0da')
  await expect(settings.getByText('修改后保存生效', { exact: true })).toBeVisible()
  await expect(settings.getByRole('button', { name: '外观', exact: true })).toHaveAttribute('title', '外观')
  await expect(settings.getByRole('button', { name: '保存全局设置', exact: true })).toHaveCSS('background-color', customDarkFill)
  await captureWindow(app, test.info().outputPath('palette-custom-dark.png'))
  await settings.getByRole('button', { name: '暖金', exact: true }).click()
  expect(await buttonFill(lightPreview())).toBe(defaultAccent)
  expect(await dialogueStyle(lightPreview())).toEqual(warmLightDialogue)
  expect(await dialogueStyle(darkPreview())).toEqual(warmDarkDialogue)
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(root).toHaveCSS('background-color', 'rgb(24, 21, 18)')
  const saved = (await load()).global.appearance
  expect(saved?.palette).toBeUndefined()
  expect(saved?.background).toBe(darkWallpaper)
  expect(saved?.theme).toBe('dark')
})

test('上下文色带区分对话与草稿，分类色只随明暗切换', async () => {
  const { global, sessions: [session] } = await load()
  const model = global.models.find(({ id }) => id === session.modelProfileId)!
  model.capabilities = { ...model.capabilities, contextWindow: 256 }
  const stored = (await load(session.id)).session!
  await command({ type: 'message.insert', sessionId: stored.id, version: stored.version, role: 'user', text: '已经保存的对话' })

  const previewColors = async () => {
    await page.reload()
    await openSession(page, '对话 1')
    await page.getByLabel('输入消息').fill('下一条草稿')
    const usage = page.getByTestId('context-usage')
    await usage.locator('.context-usage-trigger').click()
    await usage.getByRole('button', { name: '查看上下文预览 含草稿', exact: true }).click()
    const preview = page.getByRole('dialog', { name: '上下文预览', exact: true })
    const colors = await Promise.all(['history', 'draft'].map(async (source) => {
      const segment = preview.locator(`.input-preview-rail > [data-source='${source}']`)
      const color = await segment.evaluate((element) => getComputedStyle(element).backgroundColor)
      await expect(preview.locator(`button[data-source='${source}'] > i`)).toHaveCSS('background-color', color)
      return color
    }))
    expect(colors[0]).not.toBe(colors[1])
    return colors
  }
  await command({ type: 'global.save', config: global })
  const light = await previewColors()
  const { global: updated } = await load()
  const palette = { accent: '#3b7368', base: '#cfe0da' }
  await command({ type: 'global.save', config: { ...updated, appearance: { background: null, palette } } })
  expect(await previewColors()).toEqual(light)
  const { global: celadon } = await load()
  await command({ type: 'global.save', config: { ...celadon, appearance: { background: null, palette, theme: 'dark' } } })
  const dark = await previewColors()
  expect(dark[0]).not.toBe(light[0])
  expect(dark[1]).not.toBe(light[1])
  await captureWindow(app, test.info().outputPath('context-source-colors-dark.png'))
})

test('空白实体复用素材，单聊独立配色与排版按项继承，常驻立绘让出侧栏和窄窗口', async () => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const select = (name: string) => page.getByRole('combobox', { name, exact: true })
  const appearance = page.getByRole('tab', { name: '外观', exact: true })
  const workspace = page.locator('.session-workspace')
  const layer = workspace.locator('.portrait-layer')
  const accent = () => workspace.evaluate(el => getComputedStyle(el).getPropertyValue('--brand-accent'))
  const original = await accent()
  const initial = await load()
  const target = projectEntity(initial)
  const session = initial.sessions.find(s => s.entityId === target.id)!
  await openEntitySettings(page)
  await appearance.click()
  await page.getByText('图片素材 · 0 张').click()
  const webp = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 300; canvas.height = 630
    const pen = canvas.getContext('2d')!
    pen.fillStyle = '#467a76'; pen.beginPath(); pen.arc(150, 138, 82, 0, 2 * Math.PI); pen.fill()
    pen.beginPath(); pen.ellipse(150, 502, 138, 283, 0, 0, 2 * Math.PI); pen.fill()
    return canvas.toDataURL('image/webp').split(',')[1]
  })
  await page.getByLabel('导入图片素材', { exact: true }).setInputFiles({ name: '立绘.webp', mimeType: 'image/webp', buffer: Buffer.from(webp, 'base64') })
  await page.getByRole('dialog', { name: '编辑图片素材' }).getByRole('button', { name: '使用原图' }).click()
  const assetName = page.getByLabel('素材名称')
  await expect(assetName).toHaveValue('立绘.webp')
  await assetName.fill(' ')
  await expect(button('保存实体')).toBeDisabled()
  await expect(page.getByRole('alert')).toContainText('填写空缺的素材名称')
  await assetName.fill('冬装')
  await button('用作立绘').click()
  await button('用作背景').click()
  const portraitUrl = await page.getByRole('img', { name: '实体立绘预览' }).getAttribute('src')
  await expect(page.getByRole('img', { name: '背景原图' })).toHaveAttribute('src', portraitUrl!)
  await pick('实体氛围背景', files.background)
  await select('立绘展示').selectOption('pinned')
  await select('立绘位置').selectOption('left')
  await page.getByRole('slider', { name: '立绘宽度' }).fill('24')
  await page.getByRole('slider', { name: '立绘不透明度' }).fill('80')
  await button('天青汝窑').click()
  await select('阅读列宽').selectOption('compact')
  await select('对白字体').selectOption('match-body')
  await select('立绘展示').scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('entity-style.png'))
  expect(await accent()).toBe(original)
  await button('保存实体').click()
  await expect(layer).toBeVisible()
  const saved = projectEntity(await load())
  expect(saved.appearance).toMatchObject({ portrait: saved.imageLibrary![0].id, portraitLayout: { side: 'left', mode: 'pinned', width: 24, opacity: 80 } })
  expect(saved.appearance?.typography).toEqual({ readingWidth: 'compact', dialogueFont: 'match-body' })
  expect(saved.imageLibrary![0].name).toBe('冬装')
  expect(await accent()).not.toBe(original)
  expect(await page.locator('.navigation-panel').evaluate(el => getComputedStyle(el).getPropertyValue('--brand-accent'))).toBe(original)
  await expect(layer).toHaveCSS('opacity', '0.8')
  await expect(workspace).toHaveAttribute('data-reading-width', 'compact')
  expect((await layer.boundingBox())!.x).toBeLessThan((await page.getByLabel('输入消息').boundingBox())!.x)
  await captureWindow(app, test.info().outputPath('chat-pinned-portrait.png'))
  await button('查看实体侧卡').click()
  await expect(layer).toBeHidden()
  await button('关闭实体侧卡').click()
  await expect(layer).toBeVisible()
  await button('上下文').click()
  await expect(layer).toBeHidden()
  await button('关闭上下文').click()
  await create('另一实体')
  expect(await accent()).toBe(original)
  await expect(layer).toBeHidden()
  await expect(workspace).toHaveAttribute('data-reading-width', 'wide')
  await command({ type: 'global.save', config: { ...initial.global, appearance: { background: null, typography: { fontSize: 17 } } } })
  await page.reload()
  await button(target.name).click()
  await page.getByRole('navigation').getByRole('button', { name: session.title, exact: true }).click()
  await expect(layer).toBeVisible()
  expect(await workspace.evaluate(el => getComputedStyle(el).getPropertyValue('--reading-font-size'))).toBe('17px')
  await openEntitySettings(page)
  await appearance.click()
  await select('立绘展示').selectOption('blend')
  await button('移除实体氛围背景').click()
  await button('全部跟随全局排版').click()
  await button('强调色跟随全局').click()
  await button('底色跟随全局').click()
  await page.getByText('图片素材 · 1 张').click()
  await button('移除素材').click()
  await button('保存实体').click()
  await expect(layer).toHaveAttribute('data-mode', 'blend')
  await expect(layer).toHaveCSS('pointer-events', 'none')
  await expect(layer).toBeVisible()
  await captureWindow(app, test.info().outputPath('chat-blended-portrait.png'))
  const media = await page.context().newCDPSession(page)
  await media.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
  await expect(layer).toBeHidden()
  await media.send('Emulation.setEmulatedMedia', { features: [] })
  await media.detach()
  await expect(layer).toBeVisible()
  expect(await accent()).toBe(original)
  expect(projectEntity(await load()).appearance?.portrait).toBe(saved.appearance!.portrait)
  await expect(workspace).toHaveAttribute('data-reading-width', 'wide')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 680))
  await expect(layer).toBeHidden()
  await expect(button('实体侧卡')).toBeVisible()
  await button('打开导航').click()
  await openEntitySettings(page)
  await appearance.click()
  const panel = page.getByRole('tabpanel', { name: '外观' })
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await expect(button('保存实体')).toBeInViewport()
  await captureWindow(app, test.info().outputPath('entity-style-narrow.png'))
})

test('多人会话不随发言者套用单聊外观，阅读布局只覆盖本场', async () => {
  const entity = projectEntity(await load())
  const portrait = await importFile(files.avatar)
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [], appearance: {
    avatar: null, cover: null, portrait, background: await importFile(files.background),
    portraitLayout: { mode: 'pinned', side: 'right', width: 30, opacity: 85 },
    palette: { accent: '#574299' }, typography: { readingWidth: 'compact' }, readingLayout: 'continuous',
  } })
  const other = await command({ type: 'entity.create', name: '同行者', presetId: null })
  if (other.kind !== 'entity') throw new Error('未创建第二位成员')
  await page.reload()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('新建多人会话').click()
  for (const name of [entity.name, '同行者']) await page.getByRole('checkbox', { name, exact: true }).check()
  await button('开始聊天').click()
  const workspace = page.locator('.session-workspace')
  const expectSharedStyle = async () => {
    await expect(workspace).not.toHaveAttribute('data-entity-palette')
    await expect(workspace).toHaveAttribute('data-reading-width', 'wide')
    await expect(workspace.locator('.portrait-layer')).toHaveCount(0)
    await expect(page.locator('.workspace')).not.toHaveClass(/has-background/)
  }
  await expect(page.getByText(`下一位：${entity.name}`, { exact: true })).toBeVisible()
  await expectSharedStyle()
  await expect(workspace).toHaveAttribute('data-reading-layout', 'chat')
  await button('会话设置').click()
  await page.getByRole('combobox', { name: '阅读布局' }).selectOption('continuous')
  await button('保存会话设置').click()
  await page.getByLabel('输入消息').fill('请你们轮流说说。')
  await button('发送').click()
  await expect(page.getByText('下一位：同行者', { exact: true })).toBeVisible()
  await expectSharedStyle()
  await expect(workspace).toHaveAttribute('data-reading-layout', 'continuous')
  expect((await load()).entities.find(item => item.id === other.id)?.appearance?.readingLayout).toBeUndefined()
})

test('连续阅读与生成过程展示独立，沉浸阅读保留草稿和可操作的对话并恢复侧栏', async () => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const layout = page.getByRole('combobox', { name: '阅读布局', exact: true })
  const input = page.getByLabel('输入消息')
  const sessionId = (await load()).sessions[0].id
  await openEntitySettings(page)
  await page.getByRole('tab', { name: '外观', exact: true }).click()
  await layout.selectOption('continuous')
  await button('保存实体').click()
  await button('上下文').click()
  await input.fill('沿河走走吧。')
  await button('更多会话操作').click()
  await button('沉浸阅读').click()
  await expect(page.locator('.chat-header')).toBeHidden()
  await expect(page.locator('.navigation-panel')).toBeHidden()
  await expect(page.locator('.context-panel')).toBeHidden()
  await expect(input).toHaveValue('沿河走走吧。')
  await button('发送').click()
  await expect(page.locator('.reading-user-text')).toHaveText('沿河走走吧。')
  expect(requests.map(body => JSON.parse(body).messages)).toContainEqual(expect.arrayContaining([{ role: 'user', content: '沿河走走吧。' }]))
  for (const body of requests) expect(body).not.toMatch(/readingLayout|continuous|immersive|portraitLayout/)
  await expect(page.getByTestId('user-message-bubble')).toHaveCount(0)
  await expect(page.getByTestId('chat-message').getByText(replyText, { exact: true })).toBeVisible()
  await input.fill('这一条不发送')
  await captureWindow(app, test.info().outputPath('continuous-immersive.png'))
  await input.press('Escape')
  await expect(page.locator('.chat-header')).toBeVisible()
  await expect(page.locator('.context-panel')).toBeVisible()
  await expect(page.locator('.navigation-panel')).toBeVisible()
  await expect(input).toHaveValue('这一条不发送')
  await button('关闭上下文').click()
  await button('会话设置').click()
  await layout.selectOption('chat')
  await page.getByRole('combobox', { name: '回复展示' }).selectOption('compact')
  await button('保存会话设置').click()
  await expect(page.getByTestId('user-message-bubble')).toHaveText('沿河走走吧。')
  const after = (await load(sessionId)).session!
  expect(after.settings).toMatchObject({ readingLayout: 'chat', replyDisplayMode: 'compact' })
  await button('会话设置').click()
  await layout.selectOption('')
  await button('保存会话设置').click()
  await expect(page.locator('.reading-user-text')).toBeVisible()
  await input.press('Control+Shift+L')
  await button('退出沉浸阅读').click()
  await expect(button('会话设置')).toBeVisible()
  const restored = (await load(sessionId)).session!
  expect(restored.settings.readingLayout).toBeUndefined()
  expect(restored.settings.replyDisplayMode).toBe('compact')
  expect(restored.messages).toEqual(after.messages)
})

test('无角色模块也能设置背景和头像，封面入口移除，图片独立保存且不进入模型请求', async () => {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await pick('应用背景', files.background)
  await decoded('img[alt="应用背景预览"]')
  await expect(page.locator('.workspace')).not.toHaveClass(/has-background/)
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.locator('.workspace')).toHaveClass(/has-background/)
  await openEntitySettings(page)
  await page.getByRole('tab', { name: '基本信息', exact: true }).click()
  await noCover()
  await pick('实体头像', files.avatar)
  await decoded('img[alt="实体头像预览"]')
  await page.getByRole('tab', { name: '模块装配', exact: true }).click()
  await page.getByRole('tab', { name: '基本信息', exact: true }).click()
  await decoded('img[alt="实体头像预览"]')
  await captureWindow(app, test.info().outputPath('entity-appearance-editor.png'))
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await decoded('.entity-button .avatar img')
  await decoded('.chat-header .avatar img')
  await page.getByLabel('输入消息').fill('请仅用文字回复。')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeEnabled()
  await expect(page.locator('.message-list .avatar, .message-list .message-meta')).toHaveCount(0)
  await expect(page.getByTestId('chat-message').last().locator('.markdown-body')).toHaveText('🐷 图片只用于界面，回复使用文本。')
  let state = await load(), entity = projectEntity(state)
  const session = state.sessions.find((item) => item.entityId === entity.id)!
  expect(entity.instances).toEqual([])
  const appearance = entity.appearance!, background = state.global.appearance!.background!
  expect(requests.map((body) => JSON.parse(body).messages)).toContainEqual(expect.arrayContaining([{ role: 'user', content: '请仅用文字回复。' }]))
  for (const body of requests) expect(body).not.toMatch(/chatsupi-image|data:image|image_url|avatar|cover/)
  expect(appearance.cover).toBeNull()
  for (const id of [appearance.avatar, background]) {
    expect((await readFile(join(profile, 'data', 'assets', 'images', `${id}.png`))).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    for (const body of requests) expect(body).not.toContain(id!)
  }
  await captureWindow(app, test.info().outputPath('appearance-workspace.png'))
  const character = state.modules.find((item) => item.moduleId === 'character')!
  const instance = { instanceId: randomUUID(), moduleId: character.moduleId, name: character.name, configVersion: character.configVersion, config: character.defaultConfig, enabled: true }
  await command({ type: 'entity.save', ...entity, instances: [instance], confirmedRemovedIds: [], confirmedSessionIds: [] })
  entity = (await load(session.id)).currentEntity!
  const { appearance: ignored, ...legacyEntity } = entity; void ignored
  await command({ type: 'entity.save', ...legacyEntity, instances: [], confirmedRemovedIds: [instance.instanceId], confirmedSessionIds: [session.id] })
  const { appearance: ignoredGlobal, ...legacyGlobal } = (await load()).global; void ignoredGlobal
  await command({ type: 'global.save', config: legacyGlobal })
  expect((await load(session.id)).currentEntity!.appearance).toEqual(appearance)
  expect((await load()).global.appearance?.background).toBe(background)

  await rm(sources, { recursive: true })
  await app.close(); await launch()
  await openSession(page, (await load(session.id)).session!.title)
  await decoded('.entity-button .avatar img'); await decoded('.chat-header .avatar img')
  await expect(page.locator('.message-list .avatar, .message-list .message-meta')).toHaveCount(0)
  await expect(page.locator('.workspace')).toHaveClass(/has-background/)
  state = await load()
  expect(projectEntity(state).appearance).toEqual(appearance)
  await openEntitySettings(page)
  await page.getByRole('tab', { name: '基本信息', exact: true }).click()
  await noCover()
  await page.getByRole('button', { name: '移除实体头像', exact: true }).click()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  const discard = page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true })
  await expect(discard.getByRole('button', { name: '继续编辑', exact: true })).toBeFocused()
  await discard.getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await load(session.id)).currentEntity!.appearance).toEqual(appearance)
  for (const [width, height] of [[800, 720], [480, 640]]) {
    await app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setSize(width, height), [width, height])
    await page.setViewportSize({ width, height })
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await captureWindow(app, test.info().outputPath(`appearance-${width}.png`))
  }
  await page.getByRole('button', { name: '打开导航', exact: true }).click()
  await openEntitySettings(page)
  await page.getByRole('tab', { name: '基本信息', exact: true }).click()
  await noCover()
  await captureWindow(app, test.info().outputPath('appearance-editor-480.png'))
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '设置分类', exact: true }).click()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('button', { name: '移除应用背景', exact: true }).click()
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.locator('.workspace')).not.toHaveClass(/has-background/)
})

test('选择图片后可拖动、缩放和裁剪，取消重新选择时不写入素材或替换头像', async () => {
  const splitImage = join(sources, 'split.png')
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1200; canvas.height = 600
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#f00'; ctx.fillRect(0, 0, 600, 600)
    ctx.fillStyle = '#00f'; ctx.fillRect(600, 0, 600, 600)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await writeFile(splitImage, Buffer.from(encoded, 'base64'))
  await openEntitySettings(page)
  await page.getByRole('tab', { name: '基本信息', exact: true }).click()
  const editor = await selectImage('实体头像', splitImage)
  const zoom = editor.getByRole('slider', { name: '缩放', exact: true })
  await zoom.fill('2')
  await expect(zoom).toHaveAttribute('aria-valuetext', '200%')
  const cropBox = await editor.getByRole('group', { name: '裁剪框', exact: true }).boundingBox()
  expect(cropBox).not.toBeNull()
  const { x, y, width, height } = cropBox!
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width, y + height / 2, { steps: 6 })
  await page.mouse.up()
  await captureWindow(app, test.info().outputPath('image-crop-editor.png'))
  await editor.getByRole('button', { name: '应用裁剪', exact: true }).click()
  await expect(editor).toHaveCount(0)

  const preview = page.getByRole('img', { name: '实体头像预览', exact: true })
  await expect.poll(() => preview.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([300, 300])
  const centerColor = await preview.evaluate(async (img: HTMLImageElement) => {
    const imported = new Image()
    imported.crossOrigin = 'anonymous'
    imported.src = img.src
    await imported.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(imported, 150, 150, 1, 1, 0, 0, 1, 1)
    return [...ctx.getImageData(0, 0, 1, 1).data]
  })
  expect(centerColor).toEqual([255, 0, 0, 255])
  const croppedSrc = await preview.getAttribute('src')
  const assets = join(profile, 'data', 'assets', 'images')
  const before = await readdir(assets)
  await selectImage('实体头像', files.avatar)
  await expect(editor.getByRole('button', { name: '使用原图', exact: true })).toBeEnabled()
  await zoom.fill('1.5')
  await page.keyboard.press('Escape')
  const discard = page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true })
  await discard.getByRole('button', { name: '继续编辑', exact: true }).click()
  await expect(zoom).toHaveValue('1.5')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await discard.getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(preview).toHaveAttribute('src', croppedSrc!)
  expect(await readdir(assets)).toEqual(before)

  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.locator('.chat-header .avatar img')).toHaveAttribute('src', croppedSrc!)
})

test('旧预设不再编辑、显示或复制外观，保留已有实体头像和图片文件', async () => {
  const state = await load(), entity = projectEntity(state), [preset, other] = state.presets
  const appearance = { avatar: await importFile(files.avatar), cover: await importFile(files.cover) }
  await command({ type: 'entity.save', ...entity, appearance, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await app.close()
  const path = join(profile, 'config', 'global', 'presets.json')
  const library = JSON.parse(await readFile(path, 'utf8'))
  const legacyFile = JSON.stringify({ ...library, presets: [{ ...preset, appearance }, other] })
  await writeFile(path, legacyFile)
  await launch()
  expect((await load()).presets).toEqual([preset, other])
  expect(await readFile(path, 'utf8')).toBe(legacyFile)

  await page.getByRole('button', { name: '预设库', exact: true }).click()
  const card = page.getByTestId('preset-item').filter({ hasText: preset.name })
  await expect(card.getByRole('img')).toHaveCount(0)
  await card.getByRole('button', { name: `编辑预设：${preset.name}`, exact: true }).click()
  await page.getByRole('tab', { name: '基本信息', exact: true }).click()
  const basic = page.getByRole('tabpanel', { name: '基本信息', exact: true })
  await expect(basic.getByRole('textbox')).toHaveCount(2)
  await expect(basic.getByRole('button', { name: /头像|图片/ })).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('preset-basic-without-avatar.png'))
  await page.getByRole('button', { name: '返回预设列表', exact: true }).click()
  await page.getByRole('button', { name: '关闭编辑器' }).click()

  const created = await create('来自旧预设', preset.id)
  expect(created.instances.map((item) => item.moduleId)).toEqual(preset.modules.map((item) => item.moduleId))
  expect(created).not.toHaveProperty('appearance')
  const legacy = await command({ type: 'entity.create', name: '旧入口', presetId: preset.id })
  if (legacy.kind !== 'entity') throw new Error('实体未创建')
  expect((await load()).entities.find((item) => item.id === legacy.id)).not.toHaveProperty('appearance')

  await command({ type: 'preset.copy', id: preset.id, revision: preset.revision, name: '预设副本' })
  const existing = (await load()).entities.find((item) => item.id === entity.id)!
  expect(existing.appearance).toEqual(appearance)
  await command({ type: 'preset.from-entity', entityId: existing.id, entityRevision: existing.revision, name: '从实体另存', description: '' })
  const persisted = JSON.parse(await readFile(path, 'utf8'))
  expect(persisted.presets.map((item: { name: string }) => item.name)).toEqual([preset.name, other.name, '预设副本', '从实体另存'])
  for (const item of persisted.presets) expect(item).not.toHaveProperty('appearance')
  for (const id of Object.values(appearance)) {
    expect((await readFile(join(profile, 'data', 'assets', 'images', `${id}.png`))).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  }
  await openEntitySettings(page, entity.name)
  await page.getByRole('tab', { name: '基本信息', exact: true }).click()
  await decoded('img[alt="实体头像预览"]')
  await noCover()
  await page.getByRole('button', { name: '移除实体头像', exact: true }).click()
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  expect((await load()).entities.find((item) => item.id === entity.id)!.appearance).toEqual({ ...appearance, avatar: null })
})

test('图片另存为拒绝路径、缺失素材和写入失败', async () => {
  const destination = join(sources, '不存在的目录', '图片.png')
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, destination)
  const save = (id: string) => page.evaluate(id => window.chatsupiImages.saveImageAs(id), id)
  await expect(save(files.avatar)).rejects.toThrow('图片素材 ID 无效')
  await expect(save(randomUUID())).rejects.toThrow('图片素材不存在')
  await expect(save(await importFile(files.avatar))).rejects.toThrow('ENOENT')
})

test('图片导入拒绝伪造格式、超限和非法引用，受限协议不提供任意文件读取', async () => {
  await expect(page.evaluate(() => window.chatsupiImages.importImage(new TextEncoder().encode('<svg onload="alert(1)"/>')))).rejects.toThrow('仅支持')
  await expect(page.evaluate(() => window.chatsupiImages.importImage(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])))).rejects.toThrow('无法解码')
  await expect(page.evaluate(() => window.chatsupiImages.importImage(new Uint8Array(16 * 1024 * 1024 + 1)))).rejects.toThrow('16 MiB')
  const state = await load(), entity = projectEntity(state)
  await expect(command({ type: 'entity.save', ...entity, appearance: { avatar: randomUUID(), cover: null }, confirmedRemovedIds: [], confirmedSessionIds: [] })).rejects.toThrow('素材不存在')
  const id = await importFile(files.avatar)
  for (const url of [`chatsupi-image://local/not-an-image.png`, `chatsupi-image://other/${id}.png`, `chatsupi-image://local/%2e%2e%2fconfig.json`, `chatsupi-image://local/${id}.png?file=secret`, `chatsupi-image://local/${randomUUID()}.png`]) {
    expect(await app.evaluate(async ({ net }, url) => (await net.fetch(url)).status, url)).toBe(404)
  }
  expect(await app.evaluate(async ({ net }, id) => { const response = await net.fetch(`chatsupi-image://local/${id}.png`); return [response.status, response.headers.get('content-type')] }, id)).toEqual([200, 'image/png'])
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  for (const format of ['image/jpeg', 'image/webp']) {
    const encoded = await page.evaluate((format) => {
      const canvas = document.createElement('canvas'); canvas.width = 30; canvas.height = 20
      return canvas.toDataURL(format).split(',')[1]
    }, format)
    const path = join(sources, `format.${format.split('/')[1]}`)
    await writeFile(path, Buffer.from(encoded, 'base64'))
    const preview = page.locator('img[alt="应用背景预览"]')
    const previous = await preview.evaluateAll((images) => images[0]?.getAttribute('src') ?? null)
    await pick('应用背景', path)
    await expect.poll(() => preview.getAttribute('src')).not.toBe(previous)
    await decoded('img[alt="应用背景预览"]')
    await expect(page.getByRole('alert')).toHaveCount(0)
  }
})

test('背景随遮罩浓度呈现磨砂渐变，实体可覆盖或恢复跟随全局', async () => {
  const workspace = page.locator('.workspace')
  const readWash = () => workspace.evaluate((el) => {
    const image = getComputedStyle(el, '::before')
    const tint = getComputedStyle(el, '::after').backgroundImage
    const alphas = Array.from(tint.matchAll(/rgb(a)?\(\d+, \d+, \d+(?:, ([\d.]+))?\)/g), (match) => match[1] ? Number(match[2]) : 1)
    return { blur: Number(image.filter.match(/^blur\(([\d.]+)px\)$/)?.[1]), alphas }
  })

  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await pick('应用背景', files.background)
  await decoded('img[alt="应用背景预览"]')
  const globalWash = page.locator('label').filter({ hasText: '背景遮罩浓度' }).locator('input[type="range"]')
  await globalWash.press('Home')
  await expect(globalWash).toHaveValue('0')
  await globalWash.press('End')
  await expect(globalWash).toHaveValue('100')
  await globalWash.fill('64')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(workspace).toHaveClass(/has-background/)
  const global = await readWash()
  const [focus, middle, edge] = global.alphas
  expect(global.blur).toBeGreaterThan(0)
  expect(global.blur).toBeLessThan(6)
  expect(focus).toBeGreaterThan(middle)
  expect(middle).toBeGreaterThan(edge)
  expect(edge).toBeGreaterThan(0)
  expect(focus).toBeLessThan(1)
  const navigation = page.getByRole('navigation', { name: '实体和会话' })
  await expect(navigation).toHaveCSS('backdrop-filter', 'blur(14px) saturate(1.08)')
  await expect(navigation).toHaveCSS('background-image', /^linear-gradient\(to right,/)
  await expect(navigation).toHaveCSS('background-repeat', 'no-repeat')
  const header = page.locator('.chat-header')
  await expect(header).toHaveCSS('border-bottom-color', 'rgba(0, 0, 0, 0)')
  await expect(header).toHaveCSS('background-image', 'none')
  const topScrim = await page.locator('.workspace-body').evaluate((el) => getComputedStyle(el, '::before').backgroundImage)
  expect(topScrim).toMatch(/^linear-gradient\(/)
  await captureWindow(app, test.info().outputPath('frosted-background.png'))

  const editEntityAppearance = async () => {
    await openEntitySettings(page)
    await page.getByRole('tab', { name: '外观', exact: true }).click()
  }
  const saveEntityAppearance = async () => {
    await page.getByRole('button', { name: '保存实体', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await editEntityAppearance()
  await pick('实体氛围背景', files.cover)
  await decoded('img[alt="实体氛围背景预览"]')
  const entityWash = page.locator('label').filter({ hasText: '此实体背景遮罩浓度' }).locator('input[type="range"]')
  await entityWash.press('End')
  await saveEntityAppearance()
  await expect.poll(readWash).toMatchObject({ alphas: [1, 1, 1] })

  await editEntityAppearance()
  await entityWash.press('Home')
  await saveEntityAppearance()
  await expect.poll(readWash).toEqual({ blur: 0, alphas: [0, 0, 0] })

  await editEntityAppearance()
  await page.getByRole('button', { name: '恢复跟随全局遮罩', exact: true }).click()
  await saveEntityAppearance()
  await expect.poll(readWash).toEqual(global)

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
  const decorations = await workspace.evaluate((el) => ['::before', '::after'].map((pseudo) => {
    const style = getComputedStyle(el, pseudo)
    return [style.backgroundImage, style.filter]
  }))
  expect(decorations).toEqual([['none', 'none'], ['none', 'none']])
  expect(await page.locator('.workspace-body').evaluate((el) => getComputedStyle(el, '::before').backgroundImage)).toBe('none')
  await expect(page.locator('.composer-shell')).toHaveCSS('background-color', 'rgb(255, 254, 252)')
  await cdp.detach()
})

test('背景模糊与遮罩独立保存，实体可关闭模糊或恢复跟随全局', async () => {
  const workspace = page.locator('.workspace')
  const imageFilter = () => workspace.evaluate((el) => getComputedStyle(el, '::before').filter)
  const openGlobal = async () => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click()
    await page.getByRole('button', { name: '外观', exact: true }).click()
  }
  const openEntity = async () => {
    await openEntitySettings(page)
    await page.getByRole('tab', { name: '外观', exact: true }).click()
  }
  const save = async (name: string) => {
    await page.getByRole('button', { name, exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }

  await openGlobal()
  await pick('应用背景', files.background)
  await decoded('img[alt="应用背景预览"]')
  const globalBlur = page.getByRole('slider', { name: '背景模糊强度', exact: true })
  await expect(globalBlur).toHaveAttribute('aria-valuetext', '自动 · 4.16 px')
  await globalBlur.press('End')
  await globalBlur.press('ArrowLeft')
  await expect(globalBlur).toHaveAttribute('aria-valuetext', '19.9 px')
  const globalPreview = page.getByRole('img', { name: '应用背景预览', exact: true })
  await expect(globalPreview).toHaveCSS('filter', 'blur(19.9px)')
  expect(await imageFilter()).toBe('none')
  await save('保存全局设置')
  await expect.poll(imageFilter).toBe('blur(19.9px)')

  await openGlobal()
  await expect(globalBlur).toHaveValue('19.9')
  const globalWash = page.locator('label').filter({ hasText: '背景遮罩浓度' }).locator('input[type="range"]')
  const overlay = (label: string) => page.getByRole('img', { name: label, exact: true })
    .evaluate((image) => getComputedStyle(image.parentElement!, '::after').backgroundImage)
  const savedWash = await overlay('应用背景预览')
  await globalWash.press('Home')
  const transparentWash = await overlay('应用背景预览')
  expect(transparentWash).toContain('rgba(253, 249, 240, 0)')
  expect(transparentWash).not.toBe(savedWash)
  expect(await workspace.evaluate((el) => getComputedStyle(el, '::after').backgroundImage)).toBe(savedWash)
  await save('保存全局设置')
  await expect.poll(imageFilter).toBe('blur(19.9px)')
  expect((await load()).global.appearance).toMatchObject({ backgroundWash: 0, backgroundBlur: 19.9 })
  await expect(page.getByRole('navigation', { name: '实体和会话' })).toHaveCSS('backdrop-filter', 'blur(14px) saturate(1.08)')

  await openEntity()
  const entityPreview = page.getByRole('img', { name: '实体氛围背景预览', exact: true })
  const inherited = (await load()).global.appearance!.background
  await expect(entityPreview).toHaveAttribute('src', `chatsupi-image://local/${inherited}.png`)
  await expect(entityPreview).toHaveCSS('filter', 'blur(19.9px)')
  expect(await overlay('实体氛围背景预览')).toBe(transparentWash)
  await pick('实体氛围背景', files.cover)
  await expect(entityPreview).not.toHaveAttribute('src', `chatsupi-image://local/${inherited}.png`)
  await decoded('img[alt="实体氛围背景预览"]')
  const entityBlur = page.getByRole('slider', { name: '此实体背景模糊强度', exact: true })
  await expect(entityBlur).toHaveAttribute('aria-valuetext', '跟随全局 · 19.9 px')
  const entityWash = page.locator('label').filter({ hasText: '此实体背景遮罩浓度' }).locator('input[type="range"]')
  await entityWash.fill('40')
  await entityBlur.press('Home')
  await entityBlur.press('ArrowRight')
  await expect(entityBlur).toHaveAttribute('aria-valuetext', '0.1 px')
  await expect(entityPreview).toHaveCSS('filter', 'blur(0.1px)')
  expect(await overlay('实体氛围背景预览')).not.toBe(transparentWash)
  expect(await imageFilter()).toBe('blur(19.9px)')
  await save('保存实体')
  await expect.poll(imageFilter).toBe('blur(0.1px)')

  const sessionTitle = (await load()).sessions[0].title
  await page.reload()
  await openSession(page, sessionTitle)
  await expect.poll(imageFilter).toBe('blur(0.1px)')
  await openEntity()
  await expect(entityBlur).toHaveValue('0.1')
  await entityBlur.press('Home')
  await save('保存实体')
  await expect.poll(imageFilter).toBe('blur(0px)')
  await openEntity()
  await page.getByRole('button', { name: '恢复跟随全局模糊', exact: true }).click()
  await save('保存实体')
  await expect.poll(imageFilter).toBe('blur(19.9px)')

  await openGlobal()
  await page.getByRole('button', { name: '恢复自动模糊', exact: true }).click()
  await save('保存全局设置')
  await expect.poll(imageFilter).toBe('blur(2.6px)')
})

test('暗色背景在浅色主题下自动切换暗幕与亮字，正文柔晕与通体顶部柔幕完整生效', async () => {
  const darkImageBase64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1200; canvas.height = 750
    const ctx = canvas.getContext('2d')!
    const bg = ctx.createLinearGradient(0, 0, 1200, 750)
    bg.addColorStop(0, '#2c313c'); bg.addColorStop(0.55, '#212530'); bg.addColorStop(1, '#151820')
    ctx.fillStyle = bg; ctx.fillRect(0, 0, 1200, 750)
    // 右侧高反差亮银白发丝波浪，测试无框柔晕在亮暗交界处的保护效果
    ctx.strokeStyle = 'rgba(232, 238, 248, 0.72)'; ctx.lineWidth = 14
    for (const y of [190, 250, 315, 375]) {
      ctx.beginPath(); ctx.moveTo(410, y + 60); ctx.bezierCurveTo(560, y - 90, 720, y + 70, 960, y - 40); ctx.stroke()
    }
    ctx.fillStyle = '#14171f'; ctx.fillRect(260, 480, 940, 270)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  const darkBackgroundPath = join(sources, 'dark-background.png')
  await writeFile(darkBackgroundPath, Buffer.from(darkImageBase64, 'base64'))

  replyText = '林抬起头：“阿遥，你来了。”\n\n*风从窗檐掠过，她轻轻把地图折好。* “按原路往北走，别回头。”'
  await page.getByLabel('输入消息').fill('你好啊，这次画面清楚多了。')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.locator('.workspace-brand').first().hover()

  const headerActions = page.getByRole('group', { name: '会话操作', exact: true })
  const replyActions = page.locator('.is-latest-reply').getByRole('group', { name: '消息操作', exact: true })
  const headerIcon = headerActions.getByRole('button', { name: '会话设置', exact: true }).locator('svg')
  const copy = replyActions.getByRole('button', { name: '复制', exact: true })
  const copyIcon = copy.locator('svg')
  const assistant = page.locator('.from-assistant').first()
  const messageScrim = () => assistant.locator('.message-text').evaluate((el) => {
    const style = getComputedStyle(el, '::before')
    return { image: style.backgroundImage, blur: style.backdropFilter }
  })
  const bubble = page.getByTestId('user-message-bubble').first()
  const expectPlainBubble = async () => {
    await expect(bubble).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(bubble).toHaveCSS('background-image', 'none')
    await expect(bubble).toHaveCSS('box-shadow', 'none')
    await expect(bubble).toHaveCSS('border-top-width', '0px')
  }
  await expectPlainBubble()
  await expect.poll(messageScrim).toEqual({ image: 'none', blur: 'none' })
  await expect(copyIcon).toHaveCSS('filter', 'none')
  await expect(replyActions).toHaveCSS('opacity', '0.72')

  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await pick('应用背景', darkBackgroundPath)
  await decoded('img[alt="应用背景预览"]')
  await expect.poll(() => page.getByRole('img', { name: '应用背景预览', exact: true })
    .evaluate((image) => getComputedStyle(image.parentElement!, '::after').backgroundImage)).toContain('rgba(20, 17, 15,')
  const globalWash = page.locator('label').filter({ hasText: '背景遮罩浓度' }).locator('input[type="range"]')
  await globalWash.fill('28')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const workspace = page.locator('.workspace')
  await expect(workspace).toHaveClass(/has-background/)
  await expect(workspace).toHaveAttribute('data-bg-tone', 'dark')
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light')

  const tintColor = await workspace.evaluate((el) => getComputedStyle(el, '::after').backgroundImage)
  expect(tintColor).toContain('rgba(20, 17, 15,')
  await expect.poll(async () => (await messageScrim()).image).toContain('rgba(20, 17, 15,')
  await expect.poll(async () => (await messageScrim()).blur).toMatch(/^blur\([\d.]+px\)$/)
  await expect(assistant.locator('.message-text')).toHaveCSS('color', 'rgb(239, 232, 220)')
  await expect(assistant.locator('.message-text')).toHaveCSS('text-shadow', /rgba\(14, 12, 11,/)
  await expect(assistant.locator('.dialogue-text').first()).toHaveCSS('color', 'rgb(246, 216, 156)')
  await expect(bubble).toHaveCSS('backdrop-filter', 'blur(14px) saturate(1.1)')
  await expect(bubble).toHaveCSS('background-image', /linear-gradient/)
  await expect(bubble).toHaveCSS('border-top-width', '1px')
  await expect(bubble).not.toHaveCSS('box-shadow', 'none')
  await expect(page.locator('.message-date-divider > span').first()).toHaveCSS('backdrop-filter', /^blur\(/)
  for (const toolbar of [headerActions, replyActions]) {
    await expect(toolbar).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(toolbar).toHaveCSS('backdrop-filter', /^blur\(/)
  }
  await expect(replyActions).toHaveCSS('opacity', '1')
  await expect(copy).toHaveCSS('color', 'rgb(239, 232, 220)')
  for (const icon of [headerIcon, copyIcon]) await expect(icon).toHaveCSS('filter', /^drop-shadow\(rgba\(14, 12, 11,/)
  await captureWindow(app, test.info().outputPath('dark-background-1c2b3c.png'))

  const contextToggle = headerActions.getByRole('button', { name: '上下文', exact: true })
  await contextToggle.click()
  await page.getByRole('complementary', { name: '会话上下文' }).getByRole('button', { name: /^上下文预览/ }).click()
  const preview = page.getByRole('dialog', { name: '上下文预览', exact: true })
  const estimate = preview.getByRole('region', { name: '上下文窗口占用' })
  await expect(preview).toHaveCSS('background-color', 'rgb(36, 32, 27)')
  await expect(estimate).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(estimate.locator('.input-preview-values > p strong')).toHaveCSS('color', 'rgb(231, 223, 211)')
  await expect(preview.getByRole('button', { name: /^对话消息/ }).locator('i')).toHaveCSS('background-color', 'rgb(118, 186, 167)')
  await captureWindow(app, test.info().outputPath('context-from-sidebar-dark.png'))
  await preview.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '关闭上下文', exact: true }).click()
  const usage = page.getByTestId('context-usage')
  await usage.getByRole('button', { name: /^上下文：/ }).click()
  await usage.getByRole('button', { name: '查看上下文预览', exact: true }).click()
  await expect(preview).toHaveCSS('background-color', 'rgb(36, 32, 27)')
  await expect(estimate).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(estimate.locator('.input-preview-values > p strong')).toHaveCSS('color', 'rgb(231, 223, 211)')
  await expect(preview.getByRole('button', { name: /^对话消息/ }).locator('i')).toHaveCSS('background-color', 'rgb(118, 186, 167)')
  await captureWindow(app, test.info().outputPath('context-from-composer-dark.png'))
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  await headerActions.getByRole('button', { name: '会话设置', exact: true }).click()
  const sessionSettings = page.getByRole('dialog', { name: '会话设置', exact: true })
  const sessionSave = sessionSettings.getByRole('button', { name: '保存会话设置', exact: true })
  const buttonSize = (element: HTMLElement) => {
    const { fontSize, borderRadius } = getComputedStyle(element)
    return { fontSize, borderRadius, height: element.offsetHeight }
  }
  const sessionButtonSize = await sessionSave.evaluate(buttonSize)
  await expect(sessionSettings).toHaveCSS('color-scheme', 'dark')
  await sessionSettings.getByLabel('本会话工作目录', { exact: true }).fill(sources)
  await page.keyboard.press('Escape')
  const discard = page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true })
  await expect(discard).toHaveCSS('background-color', 'rgb(36, 32, 27)')
  await expect(discard.getByRole('button', { name: '继续编辑', exact: true })).toBeFocused()
  await captureWindow(app, test.info().outputPath('discard-on-dark-chat.png'))
  await discard.getByRole('button', { name: '放弃修改', exact: true }).click()

  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await expect(settings).toHaveCSS('background-color', 'rgb(36, 32, 27)')
  expect(await settings.getByRole('button', { name: '保存全局设置', exact: true }).evaluate(buttonSize)).toEqual(sessionButtonSize)
  const media = await page.context().newCDPSession(page)
  await media.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
  await expect(settings).toHaveCSS('background-color', 'rgb(255, 254, 252)')
  await expectPlainBubble()
  await media.send('Emulation.setEmulatedMedia', { features: [] })
  await media.detach()
  await expect(settings).toHaveCSS('background-color', 'rgb(36, 32, 27)')
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await pick('应用背景', files.background)
  await decoded('img[alt="应用背景预览"]')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(workspace).toHaveAttribute('data-bg-tone', 'light')
  await expect.poll(async () => (await messageScrim()).image).toContain('rgba(253, 249, 240,')
  await expect(copy).toHaveCSS('color', 'rgb(48, 45, 40)')
  for (const icon of [headerIcon, copyIcon]) await expect(icon).toHaveCSS('filter', /^drop-shadow\(rgba\(253, 249, 240,/)
  await captureWindow(app, test.info().outputPath('light-background-actions.png'))

  const scrimBefore = await messageScrim()
  const participation = assistant.getByRole('button', { name: '参与上下文', exact: true })
  await participation.click()
  await expect(assistant.locator('.message-meta')).toContainText('已排除')
  await expect(assistant).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  expect(await messageScrim()).toEqual(scrimBefore)
  await captureWindow(app, test.info().outputPath('excluded-assistant-on-image.png'))
  await participation.click()
  await expect(participation).toHaveAttribute('aria-pressed', 'true')

  await copy.hover()
  await expect(copy).toHaveCSS('background-color', 'rgb(247, 238, 217)')
  await copy.press('Tab')
  const edit = replyActions.getByRole('button', { name: '编辑', exact: true })
  await expect(edit).toBeFocused()
  await expect(edit).toHaveCSS('outline-style', 'solid')
})

test('聊天代码字体默认内置 JetBrains Mono，独立修改后可保存和恢复', async () => {
  const openAppearance = async () => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click()
    await page.getByRole('button', { name: '外观', exact: true }).click()
  }
  await page.getByLabel('输入消息').fill('路线 `O1`\n\n```js\ngo(10)\n```')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const bubble = page.getByTestId('user-message-bubble')
  const jetbrains = /^"JetBrains Mono",/
  await expect(bubble.locator('p code')).toHaveCSS('font-family', jetbrains)
  await expect(bubble.locator('pre code')).toHaveCSS('font-family', jetbrains)
  expect(await page.evaluate(async () => (await document.fonts.load('13px "JetBrains Mono"')).map((font) => font.status))).toEqual(['loaded'])
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeEnabled()
  await openAppearance()
  const field = page.getByRole('combobox', { name: '代码字体', exact: true })
  await expect(field).toHaveValue('jetbrains-mono')
  await page.getByRole('button', { name: '读取系统字体', exact: true }).click()
  const systemFont = field.locator('optgroup option').first()
  await expect(systemFont).toBeAttached()
  const family = await systemFont.innerText()
  await field.selectOption({ label: family })
  const preview = () => page.getByLabel('阅读排版预览')
  const selectedStack = await preview().locator('p code').evaluate((el) => getComputedStyle(el).fontFamily)
  expect(selectedStack.replaceAll('"', '').split(',')[0]).toBe(family)
  await expect(preview().locator('pre code')).toHaveCSS('font-family', selectedStack)
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(bubble.locator('pre code')).toHaveCSS('font-family', selectedStack)
  await app.close(); await launch()
  await openSession(page, (await load()).sessions[0].title)
  await expect(page.getByTestId('user-message-bubble').locator('p code')).toHaveCSS('font-family', selectedStack)
  await openAppearance()
  await page.getByRole('button', { name: '恢复默认排版', exact: true }).click()
  await expect(preview().locator('pre code')).toHaveCSS('font-family', jetbrains)
  await preview().scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('code-font-preview.png'))
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByTestId('user-message-bubble').locator('pre code')).toHaveCSS('font-family', jetbrains)
})

test('默认的界面、正文与对白使用随应用加载的中文字体', async () => {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  const preview = page.getByLabel('阅读排版预览', { exact: true })
  await expect(page.getByRole('heading', { name: '外观', exact: true })).toHaveCSS('font-family', /^"ChatsuPi MiSans",/)
  await expect(preview.locator('.message-text')).toHaveCSS('font-family', /^"ChatsuPi MiSans",/)
  await expect(preview.locator('.dialogue-text').first()).toHaveCSS('font-family', /^"ChatsuPi WenKai",/)
  await preview.scrollIntoViewIfNeeded()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  const loaded = await page.evaluate(() => [...document.fonts].filter((face) => face.status === 'loaded').map((face) => face.family.replaceAll('"', '')))
  expect(loaded).toEqual(expect.arrayContaining(['ChatsuPi MiSans', 'ChatsuPi WenKai']))
  await captureWindow(app, test.info().outputPath('bundled-reading-fonts.png'))
})

test('系统字体可搜索、分别应用到正文与对白，并在重启后保留', async () => {
  const openAppearance = async () => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click()
    await page.getByRole('button', { name: '外观', exact: true }).click()
  }
  await openAppearance()
  const search = page.getByRole('searchbox', { name: '搜索系统字体', exact: true })
  await expect(search).toHaveCount(0)
  await page.getByRole('button', { name: '读取系统字体', exact: true }).click()
  await expect(search).toBeVisible()

  const bodyField = () => page.getByRole('combobox', { name: '正文字体', exact: true })
  const dialogueField = () => page.getByRole('combobox', { name: '对白字体', exact: true })
  const bodySelect = bodyField()
  const dialogueSelect = dialogueField()
  const systemOptions = bodySelect.locator('optgroup[label="系统字体"] option')
  const families = await systemOptions.allTextContents()
  expect(new Set(families).size).toBe(families.length)
  const [body, dialogue] = families.filter((name) => /^[a-z][a-z0-9 ]*$/i.test(name)).slice(0, 2)
  expect([body, dialogue]).toEqual([expect.any(String), expect.any(String)])

  await search.fill(body.toUpperCase())
  await expect(systemOptions).toHaveText(families.filter((name) => name.toLowerCase().includes(body.toLowerCase())))
  await bodySelect.selectOption({ label: body })
  await search.fill(dialogue)
  await dialogueSelect.selectOption({ label: dialogue })
  await search.fill('未安装的测试字体123')
  await expect(page.getByText('没有匹配的系统字体。')).toBeVisible()
  await expect(systemOptions).toHaveText([body])

  const startsWithFont = (family: string) => new RegExp(`^"?${family}"?,`)
  const preview = page.getByLabel('阅读排版预览', { exact: true })
  await expect(preview.locator('.message-text')).toHaveCSS('font-family', startsWithFont(body))
  await expect(preview.locator('.dialogue-text').first()).toHaveCSS('font-family', startsWithFont(dialogue))
  await dialogueSelect.selectOption('match-body')
  await expect(preview.locator('.dialogue-text').first()).toHaveCSS('font-family', startsWithFont(body))
  await search.fill(dialogue)
  await dialogueSelect.selectOption({ label: dialogue })
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await page.getByLabel('输入消息').fill('She paused. "Wait for me."')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const message = page.getByTestId('user-message-bubble')
  await expect(message.locator('.message-text')).toHaveCSS('font-family', startsWithFont(body))
  await expect(message.locator('.dialogue-text')).toHaveText('"Wait for me."')
  await expect(message.locator('.dialogue-text')).toHaveCSS('font-family', startsWithFont(dialogue))
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeEnabled()
  await captureWindow(app, test.info().outputPath('dialogue-font.png'))

  await app.close(); await launch()
  expect((await load()).global.appearance?.typography).toMatchObject({ bodyFont: { family: body }, dialogueFont: { family: dialogue } })
  await openAppearance()
  await expect(bodyField().locator('option:checked')).toHaveText(body)
  await expect(dialogueField().locator('option:checked')).toHaveText(dialogue)
})

test('实体侧卡预览长文、保留全文，并按所选正文定位同名条目', async () => {
  const state = await load(), entity = projectEntity(state), [session] = state.sessions
  const portrait = await importFile(files.cover)
  await command({ type: 'entity.save', ...entity, appearance: { avatar: null, cover: null, portrait }, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const persona = '阿遥替镇上的邮局送信。\n她记得每条街的旧名字。\n出门前先去桥边看水位。\n遇到涨水就绕道山口。\n信袋里一直放着一张手绘地图。'
  await changeDefaultPersona(page, '阿遥', persona)
  const itinerary = [
    '傍晚沿河返程。过了最后一座石桥，山路便向西拐进树荫里。桥头有一间收得很早的茶铺，出发前记得在那里装满水。',
    '从茶铺到渡口大约要走四十分钟。路过磨坊时可以听见水声，外墙上的白线是去年春天留下的水位。不要把磨坊后面那条运木头的小道当成近路，它只通到旧仓库。',
    '到了芦苇滩，沿岸找系着蓝绳的木桩。船家把当天的渡船时刻写在桩旁的木牌上。遇上雨天，就去桥下等送信的客车，不在河滩上等。',
    '河对岸是一排旧货栈。下船后先沿石阶向上走，不要穿过低处的芦苇。涨潮时水会漫过小径，卖鱼的摊贩早已把扁担和秤一并搬回街上。',
    '回来时请把借来的油布还给渡口看守。他的房门朝北，窗台上放着一只缺口的白碗。如果屋里没人，就把油布叠好放在门边的长凳上。',
    '末班船在天黑前靠岸。',
  ].join('\n\n')
  for (const [text, enabled] of [['清晨抵达山口。', true], [itinerary, true], ['已取消的行程。', false]] as const) {
    await command({ type: 'custom.create', sessionId: session.id, version: (await load(session.id)).session!.version, name: '行程', text, enabled, mode: { kind: 'history', position: 'end', role: 'user' } })
  }
  await page.reload()
  await openSession(page, session.title)
  await page.getByRole('button', { name: '实体侧卡', exact: true }).click()
  const card = page.getByRole('complementary', { name: '实体侧卡' })
  const trips = card.locator('details').filter({ has: page.getByText('行程', { exact: true }) })
  await expect(trips).toHaveCount(2)
  await expect(card).not.toContainText('已取消的行程。')
  await expect(trips.filter({ hasText: '清晨抵达山口。' }).getByRole('button', { name: '阅读全文' })).toHaveCount(0)
  const personaRegion = card.getByRole('region', { name: '当前用户人设' })
  await personaRegion.getByRole('button', { name: '阅读全文' }).click()
  const personaReader = page.getByRole('dialog', { name: '阿遥 · 用户人设' })
  await expect(personaReader.getByRole('paragraph')).toHaveJSProperty('textContent', persona)
  await personaReader.getByRole('button', { name: '关闭全文' }).click()

  const returning = trips.filter({ hasText: '傍晚沿河返程。' })
  await returning.locator('summary').click()
  const excerpt = returning.getByRole('paragraph')
  expect(await excerpt.evaluate(p => p.clientHeight <= Math.ceil(4 * parseFloat(getComputedStyle(p).lineHeight)) && p.scrollHeight > p.clientHeight)).toBe(true)
  const readFull = returning.getByRole('button', { name: '阅读全文' })
  await readFull.scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('appearance-portrait-light.png'))
  await readFull.press('Enter')
  const reader = page.getByRole('dialog', { name: '行程', exact: true })
  await expect(reader.getByRole('paragraph')).toHaveJSProperty('textContent', itinerary)
  expect((await reader.boundingBox())!.width).toBeGreaterThan((await card.boundingBox())!.width)
  await captureWindow(app, test.info().outputPath('appearance-portrait-reader.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 520))
  await page.setViewportSize({ width: 480, height: 520 })
  const body = reader.locator('.app-dialog-body')
  const overflow = await body.evaluate(el => {
    el.scrollTop = el.scrollHeight
    return { across: el.scrollWidth - el.clientWidth, scrolled: el.scrollTop, remaining: el.scrollHeight - el.clientHeight - el.scrollTop }
  })
  expect(overflow.across).toBe(0)
  expect(overflow.scrolled).toBeGreaterThan(0)
  expect(overflow.remaining).toBeLessThanOrEqual(1)
  await captureWindow(app, test.info().outputPath('appearance-portrait-reader-narrow.png'))
  await page.keyboard.press('Escape')
  await expect(reader).toHaveCount(0)
  await expect(readFull).toBeFocused()
  await returning.getByRole('button', { name: '在会话上下文中查看：行程' }).click()
  const target = page.getByTestId('context-entry').filter({ hasText: '傍晚沿河返程。' })
  await expect(target.locator('summary').first()).toBeFocused()
  await expect(target.getByRole('button', { name: '编辑自定义条目' })).toBeVisible()
})

test('暖墨暗色主题、阅读排版、实体氛围背景与可折叠实体侧卡完整生效', async () => {
  await create('夜读角色', 'rp')
  // 未设置立绘时，顶栏隐藏侧卡切换按钮
  await expect(page.getByRole('button', { name: '实体侧卡', exact: true })).toHaveCount(0)

  // 全局设置：切换暖墨夜读主题 + 调整阅读排版
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('combobox', { name: '界面主题', exact: true }).selectOption('dark')
  await page.getByRole('combobox', { name: '阅读列宽', exact: true }).selectOption('balanced')
  await page.getByRole('combobox', { name: '动作与心声（*斜体*）', exact: true }).selectOption('soft-kai')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
  await expect(page.locator('.session-workspace')).toHaveAttribute('data-reading-width', 'balanced')
  await expect(page.locator('.session-workspace')).toHaveAttribute('data-emphasis', 'soft-kai')
  const darkWindowBg = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor())
  expect(darkWindowBg.toLowerCase()).toBe('#181512')
  await captureWindow(app, test.info().outputPath('appearance-dark-theme.png'))

  // 实体设置：设置实体立绘与实体氛围背景
  await openEntitySettings(page, '夜读角色')
  await page.getByRole('tab', { name: '外观', exact: true }).click()
  await pick('实体立绘', files.avatar)
  await decoded('img[alt="实体立绘预览"]')
  await pick('实体氛围背景', files.background)
  await decoded('img[alt="实体氛围背景预览"]')
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // 顶栏显示侧卡入口，展示立绘、身份人设与设定资料速览，并与上下文侧栏联动互斥
  await expect(page.locator('.workspace')).toHaveClass(/has-background/)
  const portraitToggle = page.getByRole('button', { name: '实体侧卡', exact: true })
  await expect(portraitToggle).toBeVisible()
  const portraitPanel = page.getByRole('complementary', { name: '实体侧卡', exact: true })
  const toolbar = page.getByRole('group', { name: '会话操作', exact: true })
  const toolbarBackground = await toolbar.evaluate((element) => getComputedStyle(element).backgroundColor)
  const expectInsetSidebar = async (panel: typeof portraitPanel) => {
    await expect(panel).toBeVisible()
    const { x, y, width, height } = (await panel.boundingBox())!
    const viewport = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    const header = (await page.locator('.chat-header').boundingBox())!
    expect(y).toBeGreaterThan(header.y + header.height)
    expect(x + width).toBeLessThan(viewport.width)
    expect(y + height).toBeLessThan(viewport.height)
    await expect(panel).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(toolbar).toHaveCSS('background-color', toolbarBackground)
  }
  await portraitToggle.click()
  await expectInsetSidebar(portraitPanel)
  await decoded('.portrait-frame-image')
  await expect(portraitPanel.getByText('角色称呼：林', { exact: true })).toBeVisible()
  await expect(portraitPanel.getByRole('region', { name: '当前用户人设' })).toContainText('阿遥')
  const loreRegion = portraitPanel.getByRole('region', { name: '设定与资料', exact: true })
  await expect(loreRegion).toContainText('角色设定 · 角色指令')
  await captureWindow(app, test.info().outputPath('appearance-portrait-sidebar.png'))

  // 立绘可以放大，正文只能跳转到当前会话的对应条目。
  await portraitPanel.getByRole('button', { name: '查看大图：夜读角色', exact: true }).click()
  const zoomDialog = page.getByRole('dialog', { name: '夜读角色 · 立绘', exact: true })
  await expect(zoomDialog).toBeVisible()
  await decoded('.portrait-zoom-image')
  await zoomDialog.getByRole('button', { name: '关闭立绘预览', exact: true }).click()
  await expect(zoomDialog).toHaveCount(0)

  const roleLabel = '角色设定 · 角色指令'
  const jumpToRole = loreRegion.getByRole('button', { name: `在会话上下文中查看：${roleLabel}`, exact: true })
  await jumpToRole.click()
  const contextPanel = page.getByRole('complementary', { name: '会话上下文', exact: true })
  await expectInsetSidebar(contextPanel)
  await expect(portraitPanel).toHaveCount(0)
  const roleEntry = contextPanel.getByTestId('context-entry').filter({ hasText: roleLabel })
  await expect(roleEntry.locator('summary').first()).toBeFocused()
  await roleEntry.getByRole('button', { name: '编辑贡献', exact: true }).click()
  const editRole = page.getByRole('dialog', { name: '编辑会话贡献' })
  await editRole.getByRole('button', { name: '启用覆盖并编辑' }).click()
  await editRole.getByLabel('贡献正文', { exact: true }).fill('{{char}}是夜班列车长。')
  await editRole.getByRole('button', { name: '保存贡献' }).click()
  await expect(roleEntry).toContainText('林是夜班列车长。')
  await captureWindow(app, test.info().outputPath('appearance-context-sidebar.png'))

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
  await expect(contextPanel).toHaveCSS('backdrop-filter', 'none')
  await expect(contextPanel).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await cdp.send('Emulation.setEmulatedMedia', { features: [] })
  await cdp.detach()

  await portraitToggle.click()
  await expect(loreRegion.getByText('林是夜班列车长。', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await expect(page.getByRole('complementary', { name: '会话上下文', exact: true })).toBeVisible()
  await expect(portraitPanel).toHaveCount(0)

  // 窄窗口抽屉模式下侧卡无横向溢出，按 Escape 收起并恢复顶栏焦点
  await page.getByRole('button', { name: '关闭上下文', exact: true }).click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 720))
  await page.setViewportSize({ width: 800, height: 720 })
  await portraitToggle.click()
  const portraitDialog = page.getByRole('dialog', { name: '实体侧卡', exact: true })
  await expect(portraitDialog).toHaveAttribute('aria-modal', 'true')
  await expect(portraitPanel).toHaveCSS('backdrop-filter', 'none')
  await expect(portraitPanel).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(await portraitPanel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await portraitPanel.getByRole('button', { name: '查看大图：夜读角色', exact: true }).click()
  await expect(zoomDialog).toBeVisible()
  await zoomDialog.getByRole('button', { name: '关闭立绘预览', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(portraitDialog).toHaveCount(0)
  await expect(portraitToggle).toBeFocused()

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 720))
  await page.setViewportSize({ width: 480, height: 720 })
  const contextToggle = page.getByRole('button', { name: '上下文', exact: true })
  await portraitToggle.click()
  await captureWindow(app, test.info().outputPath('appearance-portrait-drawer.png'))
  await jumpToRole.press('Enter')
  await expect(roleEntry.locator('summary').first()).toBeFocused()
  await contextPanel.getByRole('button', { name: /上下文预览/ }).click()
  const preview = page.getByRole('dialog', { name: '上下文预览', exact: true })
  await preview.getByRole('button', { name: '关闭上下文预览', exact: true }).click()
  await expect(contextPanel).toBeVisible()
  await captureWindow(app, test.info().outputPath('appearance-context-drawer.png'))
  const drawer = (await contextPanel.boundingBox())!
  await page.mouse.click(drawer.x / 2, drawer.y + drawer.height / 2)
  await expect(contextPanel).toHaveCount(0)
  await expect(contextToggle).toBeFocused()

  // 重启后仍保留暗色主题、排版与侧卡入口
  await app.close(); await launch()
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
  await expect(page.locator('.session-workspace')).toHaveAttribute('data-reading-width', 'balanced')
  await page.getByRole('navigation').getByRole('button', { name: '夜读角色', exact: true }).click()
  await expect(page.getByRole('button', { name: '实体侧卡', exact: true })).toBeVisible()
})
