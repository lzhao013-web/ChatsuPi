import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openSession } from './fixtures/session-navigation'
import { openEntitySettings } from './fixtures/entity-actions'

let app: ElectronApplication, page: Page, profile: string, sources: string
let files: { avatar: string; cover: string; background: string }
let server: ReturnType<typeof createServer>, requests: string[]
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE; delete env.CHATSUPI_ENABLE_PROBE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
const load = (id: string | null = null): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), id)
const command = (value: ChatCommand) => page.evaluate((value) => window.chatsupiChat.command(value), value)
async function noCover() {
  expect(await page.getByRole('group', { name: '实体封面', exact: true }).count()).toBe(0)
  await expect(page.locator('.entity-cover, img[alt="实体封面"], img[alt="预设封面"]')).toHaveCount(0)
}
async function create(name: string, preset = '') {
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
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
async function pick(label: string, path: string) {
  await page.getByRole('group', { name: label, exact: true }).locator('input[type="file"]').setInputFiles(path)
}
async function importFile(path: string) {
  return page.evaluate((bytes) => window.chatsupiImages.importImage(new Uint8Array(bytes)), [...await readFile(path)])
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-appearance-')); sources = join(profile, 'originals'); await mkdir(sources)
  requests = []
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    requests.push(Buffer.concat(chunks).toString())
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`data: ${JSON.stringify({ id: 'appearance', choices: [{ index: 0, delta: { role: 'assistant', content: '🐷 图片只用于界面，回复使用文本。' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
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
  await page.getByRole('button', { name: '创建第一个实体', exact: true }).click()
  await page.getByLabel('实体名称', { exact: true }).fill('项目助手')
  await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()
  await expect(page.getByLabel('输入消息')).toBeVisible()
})
test.afterEach(async () => {
  await app.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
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
  await page.getByRole('button', { name: '基本信息', exact: true }).click()
  await noCover()
  await pick('实体头像', files.avatar)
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
  let state = await load(), entity = state.entities[0]
  const session = state.sessions.find((item) => item.entityId === entity.id)!
  expect(entity.instances).toEqual([])
  const appearance = entity.appearance!, background = state.global.appearance!.background!
  expect(requests).toHaveLength(1)
  expect(requests[0]).not.toMatch(/chatsupi-image|data:image|image_url|avatar|cover/)
  expect(appearance.cover).toBeNull()
  for (const id of [appearance.avatar, background]) {
    expect((await readFile(join(profile, 'data', 'assets', 'images', `${id}.png`))).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    expect(requests[0]).not.toContain(id!)
  }
  await captureWindow(app, test.info().outputPath('appearance-workspace.png'))
  const character = state.modules.find((item) => item.moduleId === 'character')!
  const instance = { instanceId: randomUUID(), moduleId: character.moduleId, name: character.name, configVersion: character.configVersion, config: character.defaultConfig, enabled: true }
  await command({ type: 'entity.save', ...entity, instances: [instance], confirmedRemovedIds: [], confirmedSessionIds: [] })
  entity = (await load()).entities[0]
  const { appearance: ignored, ...legacyEntity } = entity; void ignored
  await command({ type: 'entity.save', ...legacyEntity, instances: [], confirmedRemovedIds: [instance.instanceId], confirmedSessionIds: [session.id] })
  const { appearance: ignoredGlobal, ...legacyGlobal } = (await load()).global; void ignoredGlobal
  await command({ type: 'global.save', config: legacyGlobal })
  expect((await load()).entities[0].appearance).toEqual(appearance)
  expect((await load()).global.appearance?.background).toBe(background)

  await rm(sources, { recursive: true })
  await app.close(); await launch(); await openSession(page, '对话 1')
  await decoded('.entity-button .avatar img'); await decoded('.chat-header .avatar img')
  await expect(page.locator('.message-list .avatar, .message-list .message-meta')).toHaveCount(0)
  await expect(page.locator('.workspace')).toHaveClass(/has-background/)
  state = await load()
  expect(state.entities[0].appearance).toEqual(appearance)
  await openEntitySettings(page)
  await page.getByRole('button', { name: '基本信息', exact: true }).click()
  await noCover()
  await page.getByRole('button', { name: '移除实体头像', exact: true }).click()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  const discard = page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true })
  await expect(discard.getByRole('button', { name: '继续编辑', exact: true })).toBeFocused()
  await discard.getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await load()).entities[0].appearance).toEqual(appearance)
  for (const [width, height] of [[800, 720], [480, 640]]) {
    await app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setSize(width, height), [width, height])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await captureWindow(app, test.info().outputPath(`appearance-${width}.png`))
  }
  await page.getByRole('button', { name: '打开导航', exact: true }).click()
  await openEntitySettings(page)
  await page.getByRole('button', { name: '基本信息', exact: true }).click()
  await noCover()
  await captureWindow(app, test.info().outputPath('appearance-editor-480.png'))
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('button', { name: '移除应用背景', exact: true }).click()
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.locator('.workspace')).not.toHaveClass(/has-background/)
})

test('预设头像可编辑、复制和另存，旧封面不显示且修改头像后仍保留数据', async () => {
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByRole('button', { name: '新建空白预设', exact: true }).click()
  await page.getByRole('button', { name: '基本信息', exact: true }).click()
  await page.getByLabel('预设名称', { exact: true }).fill('视觉模板')
  await pick('实体头像', files.avatar); await decoded('img[alt="实体头像预览"]')
  await noCover()
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  const saved = (await load()).presets.find((item) => item.name === '视觉模板')!
  const cover = await importFile(files.cover)
  await command({ type: 'preset.save', id: saved.id, revision: saved.revision, content: { name: saved.name, description: saved.description, modules: saved.modules, appearance: { ...saved.appearance!, cover } } })
  await page.reload()
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  const card = page.getByTestId('preset-item').filter({ hasText: '视觉模板' })
  await card.getByRole('button', { name: '编辑预设：视觉模板', exact: true }).click()
  await page.getByRole('button', { name: '基本信息', exact: true }).click()
  await noCover()
  await pick('实体头像', files.avatar); await decoded('img[alt="实体头像预览"]')
  await captureWindow(app, test.info().outputPath('preset-avatar-editor.png'))
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  await card.getByRole('button', { name: '预设操作：视觉模板', exact: true }).click()
  await page.getByRole('menuitem', { name: '复制预设', exact: true }).click()
  let state = await load()
  const preset = state.presets.find((item) => item.name === '视觉模板')!, copy = state.presets.find((item) => item.name === '视觉模板 副本')!
  expect(preset.appearance?.cover).toBe(cover)
  expect(copy.appearance).toEqual(preset.appearance)
  await page.getByRole('button', { name: '关闭编辑器', exact: true }).click()
  const a = await create('实例 A', preset.id), b = await create('实例 B', preset.id)
  expect(a.appearance).toEqual(preset.appearance); expect(b.appearance).toEqual(preset.appearance)
  await command({ type: 'entity.save', ...a, appearance: { avatar: null, cover: null }, confirmedRemovedIds: [], confirmedSessionIds: [] })
  state = await load()
  expect(state.entities.find((item) => item.id === b.id)!.appearance).toEqual(preset.appearance)
  expect(state.presets.find((item) => item.id === preset.id)!.appearance).toEqual(preset.appearance)
  await command({ type: 'preset.from-entity', entityId: b.id, entityRevision: b.revision, name: '从实体另存', description: '' })
  expect((await load()).presets.find((item) => item.name === '从实体另存')!.appearance).toEqual(b.appearance)
  const legacy = await command({ type: 'entity.create', name: '旧入口', presetId: preset.id })
  if (legacy.kind !== 'entity') throw new Error('实体未创建')
  expect((await load()).entities.find((item) => item.id === legacy.id)!.appearance).toEqual(preset.appearance)
  await page.reload(); await page.getByRole('button', { name: '实例 A', exact: true }).click()
  await openEntitySettings(page, '实例 A')
  await page.getByRole('button', { name: '基本信息', exact: true }).click()
  await expect(page.locator('.entity-cover')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '移除实体头像', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('button', { name: '实例 B', exact: true }).click()
  await openEntitySettings(page, '实例 B')
  await page.getByRole('button', { name: '基本信息', exact: true }).click()
  await noCover()
  await page.getByRole('button', { name: '移除实体头像', exact: true }).click()
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  expect((await load()).entities.find((item) => item.id === b.id)!.appearance).toEqual({ avatar: null, cover })
  expect((await readFile(join(profile, 'data', 'assets', 'images', `${cover}.png`))).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  expect((await load()).presets.find((item) => item.id === preset.id)!.appearance).toEqual(preset.appearance)
  await page.getByRole('button', { name: '全局设置', exact: true }).click(); await page.getByRole('button', { name: '外观', exact: true }).click()
  await pick('应用背景', files.background); await decoded('img[alt="应用背景预览"]')
  await page.getByRole('button', { name: '移除应用背景', exact: true }).click()
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.locator('.workspace')).not.toHaveClass(/has-background/)
})

test('图片导入拒绝伪造格式、超限和非法引用，受限协议不提供任意文件读取', async () => {
  await expect(page.evaluate(() => window.chatsupiImages.importImage(new TextEncoder().encode('<svg onload="alert(1)"/>')))).rejects.toThrow('仅支持')
  await expect(page.evaluate(() => window.chatsupiImages.importImage(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])))).rejects.toThrow('无法解码')
  await expect(page.evaluate(() => window.chatsupiImages.importImage(new Uint8Array(16 * 1024 * 1024 + 1)))).rejects.toThrow('16 MiB')
  const state = await load(), entity = state.entities[0]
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
