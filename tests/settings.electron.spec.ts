import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join, resolve } from 'node:path'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { tokenizerAsset } from '../apps/desktop/src/main/tokenizer-assets'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openSession } from './fixtures/session-navigation'
import { openEntitySettings } from './fixtures/entity-actions'

let app: ElectronApplication, page: Page, profile: string
const load = (id: string | null = null): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), id)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-settings-'))
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:12345/v1', modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  await page.reload()
})
test.afterEach(async () => {
  await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('设置按应用与模块组织，未创建自己的实体也可配置模块，宽窄窗口保留导航和保存操作', async () => {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const application = settings.getByRole('group', { name: '应用设置', exact: true })
  const modules = settings.getByRole('group', { name: '模块设置', exact: true })
  await expect(application.getByRole('button')).toHaveText(['模型配置', '聊天', '运行预算', '外观', '本地数据', '实验性'])
  await expect(modules.getByRole('button')).toHaveText(['随机源库', '状态面板库', '世界书库', '角色设定库', '语音合成', '用户人设', '网络工具', '绘图预设'])
  const state = await load()
  expect(state.entities.map(item => item.id)).toEqual([state.guideEntityId])
  for (const [width, height] of [[1280, 840], [480, 640]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height })
    await page.setViewportSize({ width, height })
    const navigation = settings.getByRole('navigation', { name: '设置分类' })
    const heading = settings.locator('.settings-page-header h3')
    const sidebar = width === 1280 ? await navigation.boundingBox() : null
    const headingX = width === 1280 ? (await heading.boundingBox())?.x : null
    for (const name of ['模型配置', '世界书库', '随机源库', '状态面板库', '角色设定库', '语音合成', '用户人设', '网络工具', '绘图预设', '聊天', '运行预算', '外观', '本地数据', '实验性']) {
      const categories = settings.getByRole('button', { name: '设置分类', exact: true })
      if (await categories.isVisible()) await categories.press('Enter')
      const trigger = settings.getByRole('button', { name, exact: true })
      await trigger.focus(); await trigger.press('Enter')
      if (width === 480 && name === '模型配置') {
        await expect(settings.getByRole('button', { name: '设置分类' })).toHaveText(name)
        await expect(settings.getByRole('combobox', { name: '选择连接' })).toBeVisible()
      } else {
        if (width === 480) await expect(categories).toHaveAttribute('aria-expanded', 'false')
        else {
          expect(await navigation.boundingBox(), name).toEqual(sidebar)
          expect((await heading.boundingBox())?.x, name).toBe(headingX)
          await expect(trigger).toHaveAttribute('aria-current', 'page')
        }
        await expect(settings.getByRole('heading', { name, exact: true })).toBeVisible()
      }
      expect(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
      await expect(settings.getByRole('button', { name: name === '本地数据' ? '关闭' : '保存全局设置', exact: true })).toBeInViewport()
      await captureWindow(app, test.info().outputPath(`settings-${name}-${width}.png`))
      if (name === '聊天') {
        const notification = settings.getByRole('switch', { name: '后台回复完成', exact: true })
        await notification.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
        await expect(notification).toBeInViewport({ ratio: 1 })
        await expect(notification).toBeChecked()
        await captureWindow(app, test.info().outputPath(`settings-chat-notifications-${width}.png`))
      }
    }
  }
})

test('随机源：窄窗口新建与删除，拒绝全零权重，切页保留草稿', async () => {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置' })
  const library = settings.getByRole('button', { name: '随机源库', exact: true })
  await library.click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 760))
  await page.setViewportSize({ width: 480, height: 760 })
  await settings.getByRole('button', { name: /通用词库/ }).press('Enter')
  await expect(settings.getByRole('button', { name: '复制为自定义源' })).toBeVisible()
  await settings.getByRole('button', { name: '返回随机源库' }).press('Enter')
  await settings.getByRole('button', { name: '新建随机源' }).press('Enter')
  await settings.getByLabel('随机源名称').fill('天气')
  await settings.getByLabel('选项 1', { exact: true }).fill('雨')
  await settings.getByLabel('权重 1', { exact: true }).fill('0')
  await settings.getByRole('button', { name: '保存并继续' }).press('Enter')
  await expect(settings.getByRole('alert')).toContainText('权重须大于 0')
  expect((await load()).global.randomSources).toBeUndefined()
  await settings.getByRole('button', { name: '设置分类', exact: true }).press('Enter')
  await settings.getByRole('button', { name: '聊天', exact: true }).press('Enter')
  await settings.getByRole('button', { name: '设置分类', exact: true }).press('Enter')
  await library.press('Enter')
  await settings.getByRole('button', { name: /天气/ }).press('Enter')
  await settings.getByRole('button', { name: '添加选项' }).press('Enter')
  await settings.getByLabel('选项 2', { exact: true }).fill('晴')
  await settings.getByRole('button', { name: '保存并继续' }).press('Enter')
  await expect.poll(async () => (await load()).global.randomSources?.[0].entries).toEqual([{ text: '雨', weight: 0 }, { text: '晴', weight: 1 }])
  await settings.getByLabel('权重 2', { exact: true }).scrollIntoViewIfNeeded()
  expect(await settings.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('random-narrow.png'))
  await settings.getByRole('button', { name: '删除随机源' }).click()
  await page.getByRole('button', { name: '删除随机源', exact: true }).last().click()
  await settings.getByRole('button', { name: '保存全局设置' }).click()
  await expect.poll(async () => (await load()).global.randomSources).toEqual([])
})

test('角色背景的长摘要在宽窗、窄窗和缩放后都不撑宽内容区，展开仍可编辑全文', async () => {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置' })
  await settings.getByRole('button', { name: '角色设定库', exact: true }).click()
  await settings.getByRole('button', { name: '添加角色设定' }).click()
  const summary = settings.locator('summary').filter({ hasText: '角色背景' })
  const background = settings.getByLabel('角色背景')
  const text = '十年前她在港口长大。'.repeat(20)
  await summary.click(); await background.fill(text)
  for (const [width, zoom] of [[1280, 1], [480, 1], [480, 1.25]]) {
    const viewportWidth = await app.evaluate(({ BrowserWindow }, { width, zoom }) => {
      const window = BrowserWindow.getAllWindows()[0]
      window.setSize(width, 800); window.webContents.setZoomFactor(zoom)
      return Math.round(window.getContentSize()[0] / zoom)
    }, { width, zoom })
    await page.waitForFunction(expected => Math.abs(innerWidth - expected) <= 1, viewportWidth)
    for (const open of [false, true]) {
      await summary.click()
      await expect(background).toBeVisible({ visible: open })
      const content = settings.locator('.settings-content')
      expect(await content.evaluate(el => el.scrollWidth - el.clientWidth), `${width} × ${zoom}，展开：${open}`).toBe(0)
    }
    await expect(background).toHaveValue(text)
  }
})

test('角色详情可直接切换，返回恢复筛选、滚动位置、焦点和草稿', async () => {
  const { global } = await load()
  const characterProfiles = Array.from({ length: 36 }, (_, i) => ({ id: crypto.randomUUID(), config: {
    name: `${i % 2 ? '港口' : '山城'} ${i}`, description: '', personality: '', background: '', opening: '',
  } }))
  await command({ type: 'global.save', config: { ...global, characterProfiles } })
  await page.reload()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置' })
  await settings.getByRole('button', { name: '角色设定库', exact: true }).click()
  const filter = settings.getByRole('searchbox', { name: '筛选角色设定' })
  await filter.fill('港口')
  const item = settings.getByRole('button', { name: /港口 35/ })
  await item.scrollIntoViewIfNeeded()
  const before = await item.boundingBox()
  await item.press('Enter')
  const back = settings.getByRole('button', { name: '返回角色设定库' })
  await expect(back).toBeFocused()
  await settings.getByLabel('身份与人设').fill('修船师')
  const picker = settings.getByRole('combobox', { name: '切换角色设定' })
  await picker.selectOption({ label: '山城 0' })
  await expect(settings.getByLabel('身份与人设')).toHaveValue('')
  await back.press('Enter')
  await expect(filter).toHaveValue('港口')
  await expect(item).toBeFocused(); await expect(item).toBeInViewport()
  expect((await item.boundingBox())?.y).toBe(before?.y)
  await item.press('Enter')
  await expect(settings.getByLabel('身份与人设')).toHaveValue('修船师')
})

test('窄窗口用键盘创建和删除共享角色，切换设置页保留草稿', async () => {
  const { global } = await load()
  await command({ type: 'global.save', config: { ...global, appearance: { ...global.appearance, background: null, theme: 'dark' } } })
  await page.reload(); await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 720))
  await page.setViewportSize({ width: 480, height: 720 })
  await settings.getByRole('button', { name: '设置分类', exact: true }).press('Enter')
  const library = settings.getByRole('button', { name: '角色设定库', exact: true })
  await library.press('Enter')
  await settings.getByRole('button', { name: '添加角色设定' }).press('Enter')
  await settings.getByLabel('角色名称', { exact: true }).fill('冬青')
  await settings.getByLabel('身份与人设').fill('替村里修木船。')
  await settings.getByRole('button', { name: '设置分类', exact: true }).press('Enter')
  await settings.getByRole('button', { name: '聊天', exact: true }).press('Enter')
  await settings.getByRole('button', { name: '设置分类', exact: true }).press('Enter')
  await library.press('Enter')
  await settings.getByRole('button', { name: /冬青/ }).press('Enter')
  await expect(settings.getByLabel('身份与人设')).toHaveValue('替村里修木船。')
  await expect(settings.getByRole('button', { name: '保存全局设置' })).toBeInViewport()
  expect(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('character-library-dark-480.png'))
  await settings.getByRole('button', { name: '保存并继续' }).press('Enter')
  await expect.poll(async () => (await load()).global.characterProfiles?.[0]?.config.name).toBe('冬青')
  await settings.getByRole('button', { name: '删除角色设定' }).press('Enter')
  await page.getByRole('alertdialog').getByRole('button', { name: '删除角色设定' }).press('Enter')
  await expect(settings.getByText('还没有共享角色设定')).toBeVisible()
  await settings.getByRole('button', { name: '保存全局设置' }).press('Enter')
  await expect(settings).toHaveCount(0)
  expect((await load()).global.characterProfiles).toEqual([])
})

test('窄窗口打开已有世界书时，正文已进入首屏，改名和删除按需展开', async () => {
  const { global } = await load()
  const book = await page.evaluate(async (bytes) => window.chatsupiChat.importWorldBook('界面测试.json', new Uint8Array(bytes).buffer),
    [...Buffer.from(JSON.stringify({ entries: { '0': { uid: 0, comment: '港口', content: '涨潮时可以靠岸。', key: ['港口'] } } }))])
  await command({ type: 'global.save', config: { ...global, worldBooks: [book] } })
  await page.reload()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 790))
  await page.setViewportSize({ width: 480, height: 790 })
  await page.getByRole('button', { name: '打开导航', exact: true }).click()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '设置分类', exact: true }).press('Enter')
  await settings.getByRole('button', { name: '世界书库', exact: true }).click()
  const item = settings.getByRole('button', { name: /界面测试/ })
  await item.press('Enter')
  await expect(settings.getByRole('textbox', { name: '正文', exact: true })).toBeInViewport()
  await expect(settings.getByRole('button', { name: '删除世界书', exact: true })).toBeHidden()
  await captureWindow(app, test.info().outputPath('world-book-editor-narrow.png'))
  await settings.locator('.settings-content').evaluate(el => { el.scrollTop = el.scrollHeight })
  const options = settings.getByRole('button', { name: '书籍设置', exact: true })
  await expect(options).toBeInViewport({ ratio: 1 })
  await options.click()
  const bookName = settings.getByRole('textbox', { name: '书名', exact: true })
  await expect(bookName).toBeInViewport({ ratio: 1 })
  await expect(bookName).toHaveValue(book.name)
  await settings.getByRole('button', { name: '删除世界书', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click()
  await expect(settings.getByRole('combobox', { name: '编辑世界书', exact: true })).toHaveValue(book.id)
  await settings.getByRole('button', { name: '返回世界书库' }).press('Enter')
  await expect(item).toBeFocused()
})

test('本地数据按内容归账，共用图片只计一次，清理只删除选中的缓存', async () => {
  const made = await command({ type: 'entity.create', name: '旅行助手', presetId: 'assistant' })
  if (made.kind !== 'entity') throw new Error('没有实体')
  const session = await command({ type: 'session.create', entityId: made.id, title: '行程' })
  if (session.kind !== 'session') throw new Error('没有会话')
  const state = await load(session.id)
  await command({ type: 'message.insert', role: 'user', sessionId: session.id, version: state.session!.version, text: '你好'.repeat(2000) })
  const image = await page.evaluate((bytes) => window.chatsupiImages.importImage(Uint8Array.from(bytes)), [...await readFile('apps/desktop/src/renderer/public/app-icon.png')])
  await command({ type: 'global.save', config: { ...state.global, appearance: { background: image } } })
  await command({ type: 'entity.save', ...state.currentEntity!, appearance: { avatar: image, cover: null }, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const directory = join(profile, 'cache/tokenizers'), file = join(directory, tokenizerAsset('qwen').cacheName)
  await mkdir(directory, { recursive: true }); await writeFile(file, Buffer.alloc(1024 * 1024)); await writeFile(join(directory, 'keep.txt'), 'keep')
  const report = await page.evaluate(() => window.chatsupiChat.storageUsage())
  expect(report.groups.map((g) => g.bytes)).toEqual(report.groups.map((g) => g.bytes).sort((a, b) => b - a))
  expect(report.groups.find((g) => g.id === 'images')?.items).toEqual([{ label: '应用背景、旅行助手 · 头像', bytes: (await stat(join(profile, `data/assets/images/${image}.png`))).size, directory: 'data' }])
  expect(report.groups.find((g) => g.id === 'sessions')?.items.find((item) => item.label === '旅行助手 · 行程')?.bytes).toBeGreaterThanOrEqual(12000)
  const databaseBytes = (await Promise.all(['', '-wal', '-shm'].map((suffix) => stat(join(profile, `data/conversations.sqlite${suffix}`))))).reduce((sum, file) => sum + file.size, 0)
  const attributed = report.groups.flatMap((g) => g.items).filter((item) => item.estimated && item.directory === 'data')
  expect(attributed.reduce((sum, item) => sum + item.bytes, 0)).toBe(databaseBytes)
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '本地数据', exact: true }).click()
  await page.locator('summary').filter({ hasText: '可重建缓存' }).click()
  await app.evaluate(({ shell }, expected) => { shell.openPath = async (path) => path === expected ? '' : '未打开当前应用的缓存目录' }, join(profile, 'cache'))
  await page.getByRole('button', { name: '打开缓存目录', exact: true }).click()
  await expect(page.evaluate(() => window.chatsupiChat.openStorageDirectory('../' as 'data'))).rejects.toThrow('未知的数据目录')
  const clear = page.getByRole('button', { name: '清理分词词表' })
  await clear.click(); await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click()
  expect((await stat(file)).size).toBe(1024 * 1024)
  await captureWindow(app, test.info().outputPath('storage-populated.png'))
  await clear.click(); await page.getByRole('alertdialog').getByRole('button', { name: '清理缓存', exact: true }).click()
  await expect(page.getByText('分词词表清理完成，当前占用 0 B。')).toBeVisible()
  expect(await readFile(join(directory, 'keep.txt'), 'utf8')).toBe('keep')
  expect((await load(session.id)).session?.messages.at(-1)?.text).toBe('你好'.repeat(2000))
  await expect(page.evaluate(() => window.chatsupiChat.clearStorageCache('../data' as 'electron'))).rejects.toThrow('未知的缓存类型')
})

test('实验性模块默认不在添加列表，保存偏好后可添加，再隐藏仍可编辑', async () => {
  const entity = '实验模块测试实体'
  await command({ type: 'entity.create', name: entity, presetId: 'assistant' })
  await page.reload()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const experimentalPage = settings.getByRole('button', { name: '实验性', exact: true })
  const hide = settings.getByRole('switch', { name: '隐藏实验性模块', exact: true })
  const openExperimentalPage = async () => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click()
    await experimentalPage.click()
  }
  const openPresetPicker = async () => {
    await page.getByRole('button', { name: '预设库', exact: true }).click()
    await page.getByRole('button', { name: '新建空白预设', exact: true }).click()
    await page.getByRole('tab', { name: '模块装配', exact: true }).click()
    await page.getByRole('button', { name: '添加模块', exact: true }).click()
  }
  const picker = page.getByRole('dialog', { name: '添加模块', exact: true })
  const search = picker.getByRole('searchbox', { name: '搜索模块', exact: true })
  const addCarrier = picker.getByRole('button', { name: '添加工具正文传输（实验）', exact: true })

  await openPresetPicker()
  await picker.getByRole('button', { name: '工具', exact: true }).click()
  await expect(picker.getByRole('button', { name: '添加文件工具', exact: true })).toBeVisible()
  await search.fill('output-carrier')
  await expect(addCarrier).toHaveCount(0)
  await page.reload()

  await openExperimentalPage()
  await expect(hide).toBeChecked()
  await hide.press('Space')
  await expect(hide).not.toBeChecked()
  await expect(experimentalPage).toHaveAttribute('title', '实验性（有未保存修改）')
  expect((await load()).global.hideExperimentalModules).toBe(true)
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  await page.reload()
  await openPresetPicker()
  await search.fill('output-carrier')
  await expect(addCarrier).toBeVisible()
  await page.reload()

  await openEntitySettings(page, entity)
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await addCarrier.click()
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await openExperimentalPage()
  await expect(hide).not.toBeChecked()
  await hide.click()
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).toHaveCount(0)
  await openEntitySettings(page, entity)
  await expect(page.getByRole('button', { name: '配置工具正文传输（实验）', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await search.fill('output-carrier')
  await expect(addCarrier).toHaveCount(0)
})

test('人设列表按内容筛选，进入详情后返回同一条目，切换到角色库仍可从分类返回', async () => {
  const { global } = await load()
  const personas = Array.from({ length: 36 }, (_, index) => ({ id: crypto.randomUUID(), name: `同事 ${index}`, description: index % 2 ? '写作' : '设计' }))
  await command({ type: 'global.save', config: { ...global, personas, defaultUserPersonaId: personas[0].id } })
  await page.reload()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const categories = settings.getByRole('navigation', { name: '设置分类' })
  await categories.getByRole('button', { name: '用户人设' }).click()
  await expect(settings.getByLabel('用户称呼', { exact: true })).toBeHidden()
  const filter = settings.getByRole('searchbox', { name: '筛选用户人设' })
  await filter.fill('写作')
  const item = settings.getByRole('button', { name: /同事 35/ })
  await item.scrollIntoViewIfNeeded(); await item.press('Enter')
  await settings.getByLabel('用户称呼', { exact: true }).fill('同事 35 号')
  await settings.getByRole('button', { name: '返回用户人设列表' }).press('Enter')
  await expect(item).toBeFocused(); await expect(item).toBeInViewport()
  await expect(item).toContainText('同事 35 号'); await expect(filter).toHaveValue('写作')
  await categories.getByRole('button', { name: '角色设定库' }).press('Enter')
  await expect(categories).toBeVisible()
  await expect(settings.getByRole('complementary', { name: '角色设定列表' })).toBeVisible()
  await categories.getByRole('button', { name: '用户人设' }).press('Enter')
  await expect(item).toContainText('同事 35 号')
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setSize(480, 640)
    window.webContents.setZoomFactor(1.25)
  })
  await item.press('Enter')
  for (const name of ['返回用户人设列表', '保存全局设置']) {
    await expect(settings.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
  }
  await captureWindow(app, test.info().outputPath('persona-detail-zoom.png'))
  expect((await load()).global.personas).toEqual(personas)
})

test('模块人设与应用设置共享普通草稿，切换不丢失，默认选择只影响新会话', async () => {
  const made = await command({ type: 'entity.create', name: '设置助手', presetId: 'assistant' })
  if (made.kind !== 'entity') throw new Error('没有实体')
  const first = await command({ type: 'session.create', entityId: made.id, title: '已有会话' })
  if (first.kind !== 'session') throw new Error('没有会话')
  const before = (await load(first.id)).session!
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '用户人设', exact: true }).click()
  await settings.getByRole('button', { name: '添加用户人设', exact: true }).click()
  await settings.getByLabel('用户称呼', { exact: true }).fill('项目维护者')
  await settings.getByRole('textbox', { name: '用户身份与背景', exact: true }).fill('负责桌面客户端的维护与发布。')
  await settings.getByRole('button', { name: '返回用户人设列表' }).click()
  const [newPersona] = await settings.getByRole('combobox', { name: '新会话默认用户人设', exact: true }).selectOption({ label: '项目维护者' })
  await settings.getByRole('button', { name: '运行预算', exact: true }).click()
  await settings.getByLabel('模型请求上限（次）', { exact: true }).fill('6')
  await settings.getByRole('button', { name: '用户人设', exact: true }).click()
  await settings.getByRole('button', { name: /项目维护者/ }).click()
  await expect(settings.getByLabel('用户称呼', { exact: true })).toHaveValue('项目维护者')
  await expect(settings.getByRole('textbox', { name: '用户身份与背景', exact: true })).toHaveValue('负责桌面客户端的维护与发布。')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(settings.getByRole('status')).toContainText('全局设置已保存')
  const after = await load(first.id)
  expect(after.global.defaultUserPersonaId).toBe(newPersona)
  expect(after.global.runBudget).toEqual({ requests: 6 })
  expect(after.session).toEqual(before)
  const second = await command({ type: 'session.create', entityId: made.id, title: '新会话' })
  if (second.kind !== 'session') throw new Error('没有会话')
  expect((await load(second.id)).session!.settings.userPersonaId).toBe(newPersona)
})

test('从其他全局设置页保存时回到首个无效预算字段，并保留各页的草稿', async () => {
  const before = (await load()).global
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const navigate = (name: string) => settings.getByRole('button', { name, exact: true }).click()
  const requests = settings.getByLabel('模型请求上限（次）', { exact: true })
  const timeout = settings.getByLabel('单工具执行超时（秒）', { exact: true })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await settings.getByRole('button', { name: '设置分类', exact: true }).press('Enter')
  await navigate('运行预算')
  await requests.fill('0')
  await timeout.fill('-1')
  await navigate('设置分类')
  await navigate('用户人设')
  await navigate('添加用户人设')
  await settings.getByLabel('用户称呼', { exact: true }).fill('预算验证员')
  await navigate('设置分类')
  await navigate('外观')
  await navigate('保存全局设置')
  await expect(settings.getByRole('heading', { name: '运行预算', exact: true })).toBeVisible({ timeout: 2000 })
  await expect(requests).toBeFocused()
  await expect(requests).toHaveAccessibleDescription('模型请求上限至少为 1，且必须是整数。如不限制，请留空。')
  await expect(settings.getByRole('alert').filter({ hasText: '模型请求上限' })).toBeInViewport({ ratio: 1 })
  expect((await load()).global).toEqual(before)
  await requests.fill('5')
  await page.keyboard.press('Tab')
  await navigate('保存并继续')
  await expect(timeout).toBeFocused()
  await expect(timeout).toHaveAttribute('aria-invalid', 'true')
  await timeout.fill('')
  await navigate('保存全局设置')
  await expect(settings).toHaveCount(0)
  const after = (await load()).global
  expect(after.runBudget).toEqual({ requests: 5 })
  expect(after.personas.some((persona) => persona.name === '预算验证员')).toBe(true)
})

test('删除未被引用的默认人设后可保存空人设库，并从空状态重新添加', async () => {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '用户人设', exact: true }).click()
  await settings.getByRole('button', { name: /新会话默认/ }).click()
  await settings.getByRole('button', { name: '删除用户人设', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除用户人设？', exact: true }).getByRole('button', { name: '删除用户人设', exact: true }).click()
  await expect(settings.getByText('还没有用户人设', { exact: true })).toBeVisible()
  await expect(settings.getByRole('combobox', { name: '新会话默认用户人设', exact: true })).toHaveValue('')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(settings.getByRole('status')).toContainText('全局设置已保存')
  const empty = (await load()).global
  expect(empty.personas).toEqual([]); expect(empty.defaultUserPersonaId).toBeNull()
  await captureWindow(app, test.info().outputPath('settings-empty-personas.png'))
  await settings.getByRole('button', { name: '添加用户人设', exact: true }).click()
  await settings.getByLabel('用户称呼', { exact: true }).fill('资料整理者')
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  const next = (await load()).global
  expect(next.personas).toMatchObject([{ name: '资料整理者', description: '' }])
  expect(next.defaultUserPersonaId).toBeNull()
})

test('会话内管理全局人设后返回仍保留会话草稿，新增人设可以立即选择并保存', async () => {
  const made = await command({ type: 'entity.create', name: '设置助手', presetId: 'assistant' })
  if (made.kind !== 'entity') throw new Error('没有实体')
  const created = await command({ type: 'session.create', entityId: made.id, title: '快捷配置会话' })
  if (created.kind !== 'session') throw new Error('没有会话')
  await page.reload(); await openSession(page, '快捷配置会话')
  const before = (await load(created.id)).session!
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  const session = page.getByRole('dialog', { name: '会话设置', exact: true })
  await session.getByLabel('本会话工作目录', { exact: true }).fill(profile)
  await session.getByRole('button', { name: '管理用户人设', exact: true }).click()
  const global = page.getByRole('dialog', { name: '全局设置', exact: true })
  await expect(global.getByRole('heading', { name: '用户人设', exact: true })).toBeVisible()
  await global.getByRole('button', { name: '添加用户人设', exact: true }).click()
  await global.getByLabel('用户称呼', { exact: true }).fill('审阅者')
  await global.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(session).toBeVisible()
  await expect(session.getByLabel('本会话工作目录', { exact: true })).toHaveValue(profile)
  expect((await load(created.id)).session).toEqual(before)
  const personaId = (await load()).global.personas.find((persona) => persona.name === '审阅者')!.id
  await session.getByRole('combobox', { name: '使用用户人设', exact: true }).selectOption(personaId)
  await session.getByRole('button', { name: '保存会话设置', exact: true }).click()
  expect((await load(created.id)).session!.settings).toEqual({ ...before.settings, userPersonaId: personaId, workspaceDirectory: profile })
})


test('会话设置支持原生目录选择、缺凭据直达与人设预览，全局各子页支持参数摘要、独立服务凭据、人设快捷默认与预算清空校验', async () => {
  const made = await command({ type: 'entity.create', name: '设置打磨助手', presetId: 'assistant' })
  if (made.kind !== 'entity') throw new Error('没有实体')
  const created = await command({ type: 'session.create', entityId: made.id, title: '打磨验证会话' })
  if (created.kind !== 'session') throw new Error('没有会话')

  // 添加一个未配置 Key 的额外连接和模型，用于验证会话设置缺凭据提示与直达
  const initialGlobal = (await load()).global
  const unconfiguredConnId = '33333333-3333-4333-8333-333333333333'
  const unconfiguredModelId = '44444444-4444-4444-8444-444444444444'
  initialGlobal.connections.push({ id: unconfiguredConnId, name: '未配密钥网关', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:12346/v1', authMode: 'api-key', allowInsecureHttp: false })
  initialGlobal.models.push({ id: unconfiguredModelId, name: '待配密钥模型', connectionId: unconfiguredConnId, modelId: 'keyed-model', maxTokens: 4096, temperature: 0.6 })
  await command({ type: 'global.save', config: initialGlobal })

  await page.reload()
  await openSession(page, '打磨验证会话')

  // 1. 会话设置：原生文件夹选择（stub 主进程 dialog，不弹出可见窗口）、清空、人设预览、缺凭据直达
  await app.evaluate(({ dialog }, targetDir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetDir] })
  }, profile)

  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  const sessionDialog = page.getByRole('dialog', { name: '会话设置', exact: true })
  await sessionDialog.getByRole('button', { name: '选择文件夹', exact: true }).click()
  await expect(sessionDialog.getByLabel('本会话工作目录', { exact: true })).toHaveValue(profile)
  // 仅更新草稿，不自动保存
  expect((await load(created.id)).session!.settings.workspaceDirectory).toBeNull()
  await sessionDialog.getByRole('button', { name: '清空工作目录', exact: true }).click()
  await expect(sessionDialog.getByLabel('本会话工作目录', { exact: true })).toHaveValue('')
  await sessionDialog.getByRole('button', { name: '选择文件夹', exact: true }).click()
  await expect(sessionDialog.getByLabel('本会话工作目录', { exact: true })).toHaveValue(profile)

  // 选择缺 Key 模型后出现提醒，并展示人设简介预览
  await sessionDialog.getByRole('combobox', { name: '使用模型', exact: true }).selectOption(unconfiguredModelId)
  await expect(sessionDialog).toContainText('尚未配置 API Key')
  await expect(sessionDialog.locator('.session-persona-preview')).toBeVisible()
  await sessionDialog.getByLabel('本会话工作目录', { exact: true }).scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('session-settings-directory.png'))
  await sessionDialog.getByRole('combobox', { name: '使用模型', exact: true }).scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('session-settings-polished.png'))

  // 点击「去配置凭据」直达对应连接的展开凭据区
  await sessionDialog.getByRole('button', { name: '去配置凭据', exact: true }).click()
  const globalDialog = page.getByRole('dialog', { name: '全局设置', exact: true })
  await expect(globalDialog.getByRole('heading', { name: '未配密钥网关', exact: true })).toBeVisible()
  await expect(globalDialog.getByLabel('API Key', { exact: true })).toBeVisible()
  await expect(globalDialog.getByText('OpenAI 兼容接口 · http://127.0.0.1:12346/v1', { exact: true })).toBeVisible()
  await expect(globalDialog.getByLabel('接口地址', { exact: true })).toHaveCount(0)
  await expect(globalDialog.getByRole('region', { name: '模型配置 待配密钥模型', exact: true })).toContainText('4K 输出 · 温度 0.6')
  await captureWindow(app, test.info().outputPath('global-models-polished.png'))

  await globalDialog.getByRole('button', { name: '删除连接', exact: true }).click()
  const deleteConnConfirm = page.getByRole('alertdialog', { name: '删除模型连接？', exact: true })
  await expect(deleteConnConfirm.getByRole('list', { name: '一并删除的模型配置' })).toContainText('待配密钥模型')
  await deleteConnConfirm.getByRole('button', { name: '取消', exact: true }).click()

  // 3. 运行预算：概览条、非法值即时校验与一键清空
  await globalDialog.getByRole('button', { name: '运行预算', exact: true }).click()
  await expect(globalDialog).toContainText('当前不限制')
  await globalDialog.getByLabel('模型请求上限（次）', { exact: true }).fill('0')
  await expect(globalDialog.getByRole('alert')).toContainText('模型请求上限至少为 1，且必须是整数。')
  await globalDialog.getByLabel('模型请求上限（次）', { exact: true }).fill('8')
  await expect(globalDialog).toContainText('已启用 1 项限制')
  await captureWindow(app, test.info().outputPath('global-budget-polished.png'))
  await globalDialog.getByRole('button', { name: '清空全部限制', exact: true }).click()
  await expect(globalDialog).toContainText('当前不限制')

  // 4. 用户人设：快捷设为默认与字数提示
  await globalDialog.getByRole('button', { name: '用户人设', exact: true }).click()
  await globalDialog.getByRole('button', { name: '添加用户人设', exact: true }).click()
  await globalDialog.getByLabel('用户称呼', { exact: true }).fill('新默认伙伴')
  await globalDialog.getByRole('button', { name: '设为新会话默认', exact: true }).click()
  await expect(globalDialog).toContainText('当前为新会话默认')

  await globalDialog.getByRole('button', { name: '网络工具', exact: true }).click()
  await expect(globalDialog.getByLabel('Tavily API Key')).toBeVisible()
  await expect(globalDialog.getByLabel('Exa API Key')).toBeVisible()
  await captureWindow(app, test.info().outputPath('global-network-polished.png'))

  // 放弃全局未保存修改并返回会话设置，草稿目录仍在
  await globalDialog.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true }).getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(sessionDialog).toBeVisible()
  await expect(sessionDialog.getByLabel('本会话工作目录', { exact: true })).toHaveValue(profile)
  await sessionDialog.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true }).getByRole('button', { name: '放弃修改', exact: true }).click()
})

test('旧绘图服务从目录选模型：实体覆盖不改全局，ComfyUI 只改指定节点输入', async () => {
  const qwenId = crypto.randomUUID(), comfyId = crypto.randomUUID()
  const workflow = {
    '1': { class_type: 'DualCLIPLoader', inputs: { clip_name1: 'one.safetensors', clip_name2: 'old.safetensors', type: 'flux' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 0], text: '%prompt%' } },
    '3': { class_type: 'SaveImage', inputs: { filename_prefix: 'output' } },
  }
  const { global, modules } = await load()
  await command({ type: 'global.save', config: { ...global, imagePresets: [
    { service: 'qwen', id: qwenId, name: '套餐画室', model: 'my-existing-id' },
    { service: 'comfy', id: comfyId, name: '本机工作流', port: 8211, outputNode: '3', workflow: JSON.stringify(workflow) },
  ] } })
  const made = await command({ type: 'entity.create', name: '旧服务测试', presetId: null }); if (made.kind !== 'entity') throw new Error('未创建实体')
  const entity = (await load()).entities.find(e => e.id === made.id)!, mod = modules.find(m => m.moduleId === 'illustration')!
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [], instances: [
    { instanceId: crypto.randomUUID(), name: mod.name, moduleId: mod.moduleId, configVersion: mod.configVersion, enabled: true, config: { ...mod.defaultConfig, presetId: qwenId } },
  ] })
  await app.evaluate(() => {
    globalThis.fetch = async (url, init) => {
      if (new Headers(init?.headers).has('Authorization') || init?.body) throw new Error('目录不应携带凭据或生成请求')
      if (String(url) === 'https://help.aliyun.com/zh/model-studio/token-plan-image-generation.md') return new Response('## 支持的模型\n| 模型 | 说明 |\n| --- | --- |\n| `qwen-image-3.0-pro` | 千问 |\n| `wan2.7-image` | 万相 |')
      if (String(url) === 'http://127.0.0.1:8211/object_info/DualCLIPLoader') return Response.json({ DualCLIPLoader: { input: { required: { clip_name1: [['one.safetensors']], clip_name2: [['sub/new.safetensors']] } } } })
      throw new Error('非预期接口')
    }
  })
  await page.reload(); await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true }), list = page.getByRole('dialog', { name: / · 模型列表$/ })
  await settings.getByRole('button', { name: '绘图预设', exact: true }).click()
  await settings.getByRole('button', { name: /套餐画室/ }).click(); await settings.getByRole('button', { name: '获取模型列表' }).click()
  await expect(list).toContainText('来自阿里云公开的 Token Plan 图像模型表'); await expect(list).toContainText('my-existing-id'); await list.getByRole('button', { name: /qwen-image-3.0-pro/ }).click()
  await settings.getByRole('button', { name: '返回绘图预设列表' }).click()
  await settings.getByRole('complementary', { name: '绘图预设列表' }).getByRole('button', { name: /本机工作流/ }).click()
  await settings.getByText('工作流模型 · 2 个输入').click()
  await settings.getByRole('group', { name: '节点 1 · clip_name2' }).getByRole('button', { name: '获取模型列表' }).click()
  await expect(list.getByRole('button', { name: 'one.safetensors' })).toHaveCount(0); await list.getByRole('button', { name: 'sub/new.safetensors' }).click()
  expect(JSON.parse(await settings.getByLabel('API 格式工作流').inputValue())).toEqual({ ...workflow, '1': { ...workflow['1'], inputs: { ...workflow['1'].inputs, clip_name2: 'sub/new.safetensors' } } })
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click(); await expect(settings).toBeHidden()
  await openEntitySettings(page, entity.name); await page.getByRole('tab', { name: '模块装配', exact: true }).click(); await page.getByRole('button', { name: '配置对话插画', exact: true }).click()
  const override = page.getByLabel('云端模型覆盖（留空跟随预设）'); await expect(override).toHaveValue('')
  await page.getByRole('button', { name: '获取模型列表' }).click(); await list.getByRole('button', { name: /wan2.7-image/ }).click(); await expect(override).toHaveValue('wan2.7-image')
  await captureWindow(app, test.info().outputPath('entity-model-selection.png'))
  await page.getByRole('button', { name: '保存实体', exact: true }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  const saved = await load(); expect(saved.entities.find(e => e.id === entity.id)?.instances[0].config.model).toBe('wan2.7-image')
  expect(saved.global.imagePresets?.find(p => p.id === qwenId)).toMatchObject({ model: 'qwen-image-3.0-pro' })
})

test('媒体模型发现只在点击时查询：选择、取消和目录失败都不覆盖已有配置', async () => {
  await app.evaluate(() => {
    const state = Object.assign(globalThis, { directoryCalls: [] as string[], cancelledDirectory: false })
    globalThis.fetch = async (url, init) => {
      const address = String(url), headers = new Headers(init?.headers)
      state.directoryCalls.push(address)
      if (init?.body || init?.method && init.method !== 'GET') throw new Error('模型目录只能使用 GET')
      if (address === 'https://api.siliconflow.cn/v1/models?type=image' && headers.get('Authorization') === 'Bearer drawing-example') return Response.json({ data: [{ id: 'Future/New-Image' }, { id: 'Qwen/Qwen-Image-Edit' }] })
      if (address === 'https://api.elevenlabs.io/v1/models' && headers.get('xi-api-key') === 'voice-example') return Response.json([{ model_id: 'voice-next', name: '下一代语音', can_do_text_to_speech: true }])
      if (address === 'https://custom.test/team-a/v1/models' && headers.get('Authorization') === 'Bearer custom-example') return Response.json({ data: [{ id: 'alias-a' }] })
      if (address === 'https://custom.test/team-b/v1/models' && !headers.has('Authorization')) return new Response('private error detail', { status: 404 })
      if (address === 'http://localhost:8110/v1/models') return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => { state.cancelledDirectory = true; reject(new Error('已取消')) }, { once: true })
      })
      throw new Error('地址或凭据不匹配')
    }
  })
  const calls = () => app.evaluate(() => (globalThis as typeof globalThis & { directoryCalls: string[] }).directoryCalls)
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const d = page.getByRole('dialog', { name: '全局设置', exact: true }), discover = d.getByRole('button', { name: '获取模型列表' })
  const dialog = page.getByRole('dialog', { name: / · 模型列表$/ })
  await d.getByRole('button', { name: '绘图预设', exact: true }).click(); await d.getByRole('button', { name: '新建绘图预设' }).click()
  await page.getByRole('dialog', { name: '选择绘图服务' }).getByRole('button', { name: '硅基流动' }).click()
  await d.getByLabel('硅基流动 API Key').fill('drawing-example'); await expect(discover).toBeDisabled()
  await d.getByRole('button', { name: '保存此服务凭据' }).click(); expect(await calls()).toEqual([])
  await d.getByLabel('预设画幅').selectOption('3:2'); await discover.click()
  await expect(dialog.getByRole('button', { name: /Future\/New-Image/ })).toBeDisabled()
  await expect(dialog).toContainText('当前模型 Qwen/Qwen-Image 未在本次结果中列出，已保留。')
  await captureWindow(app, test.info().outputPath('media-model-results.png'))
  await dialog.getByLabel('搜索模型').fill('Edit'); await dialog.getByRole('button', { name: 'Qwen/Qwen-Image-Edit', exact: true }).click()
  await expect(d.getByLabel('预设画幅')).toHaveValue('3:2'); await expect(d).toContainText('该模型不接受画幅'); await d.getByLabel('预设画幅').selectOption('')
  await d.getByRole('button', { name: '语音合成', exact: true }).click(); const provider = d.getByLabel('语音供应商'), model = d.getByLabel('语音模型 ID')
  await d.getByLabel('语音服务地址').fill('http://localhost:8110'); await discover.click(); await expect(dialog).toContainText('正在获取模型列表'); await dialog.press('Escape')
  await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { cancelledDirectory: boolean }).cancelledDirectory)).toBe(true)
  await provider.selectOption('compatible'); const root = d.getByLabel('语音服务根地址'); await root.fill('https://custom.test/team-a/v1')
  await d.getByLabel('自定义 OpenAI Speech 兼容 API Key').fill('custom-example'); await d.getByRole('button', { name: '保存此服务凭据' }).click()
  await discover.click(); await dialog.getByRole('button', { name: 'alias-a' }).click(); await expect(model).toHaveValue('alias-a')
  await root.fill('https://custom.test/team-b/v1'); await discover.click(); await expect(dialog.getByRole('alert')).toContainText('HTTP 404'); await expect(dialog).not.toContainText('private error detail'); await dialog.press('Escape')
  await expect(model).toHaveValue('alias-a'); await provider.selectOption('elevenlabs'); await d.getByLabel('ElevenLabs API Key').fill('voice-example'); await d.getByRole('button', { name: '保存此服务凭据' }).click()
  await discover.click(); await dialog.getByRole('button', { name: /下一代语音/ }).click(); await expect(model).toHaveValue('voice-next')
  expect((await load()).global.speechService?.active).not.toBe('elevenlabs')
  await d.getByRole('button', { name: '保存全局设置', exact: true }).click(); await expect(d).toBeHidden()
  expect((await load()).global.speechService?.elevenlabs?.model).toBe('voice-next'); expect(await calls()).toHaveLength(5)
})

test('Seedream 按所选顺序发送两张参考图，重新打开会话从本机显示插画', async () => {
  const fixtures = await app.evaluate(({ nativeImage }) => {
    const png = (w: number, h: number) => nativeImage.createFromBitmap(Buffer.alloc(w * h * 4, 255), { width: w, height: h }).toPNG()
    globalThis.fetch = async (url, init) => {
      if (String(url) !== 'https://ark.cn-beijing.volces.com/api/v3/images/generations') throw new Error('非预期的生图服务')
      const body = JSON.parse(String(init?.body))
      const widths = body.image.map((item: string) => Buffer.from(item.split(',')[1], 'base64').readUInt32BE(16))
      if (String(widths) !== '7,4' || body.size !== '2496x1664' || body.prompt !== '雨后站台') throw new Error('参考图、画幅或描述不符')
      return Response.json({ data: [{ b64_json: png(30, 20).toString('base64') }] })
    }
    return [4, 7].map(w => Array.from(png(w, 4)))
  })
  const refs = await page.evaluate(async files => Promise.all(files.map(bytes => window.chatsupiImages.importImage(new Uint8Array(bytes)))), fixtures)
  const { global, modules } = await load(), presetId = crypto.randomUUID()
  await command({ type: 'global.save', config: { ...global, imagePresets: [{ id: presetId, name: '云画室', service: 'seedream', model: 'doubao-seedream-5-5-261028' }] } })
  await page.evaluate(() => window.drawing.saveKey('seedream', 'synthetic-key'))
  const created = await command({ type: 'entity.create', name: '画家', presetId: null }); if (created.kind !== 'entity') throw new Error('未创建实体')
  const entity = (await load()).entities.find(e => e.id === created.id)!, mod = modules.find(m => m.moduleId === 'illustration')!
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [], imageLibrary: refs.map((id, i) => ({ id, name: ['发型', '构图'][i] })), instances: [
    { instanceId: crypto.randomUUID(), name: mod.name, moduleId: mod.moduleId, configVersion: mod.configVersion, enabled: true, config: { ...mod.defaultConfig, presetId } },
  ] })
  const session = await command({ type: 'session.create', entityId: entity.id, title: '云画室测试' }); if (session.kind !== 'session') throw new Error('未创建会话')
  await command({ type: 'message.insert', sessionId: session.id, version: (await load(session.id)).session!.version, role: 'user', text: '到站了' })
  await page.reload(); await openSession(page, '云画室测试')
  await page.getByRole('button', { name: '消息操作', exact: true }).press('Enter'); await page.getByRole('button', { name: '画一张', exact: true }).click()
  const panel = page.getByRole('dialog', { name: '画一张' })
  await panel.getByLabel('画面描述', { exact: true }).fill('雨后站台'); await panel.getByLabel('本次画幅').selectOption('3:2')
  for (const name of ['构图', '发型']) await panel.getByRole('checkbox', { name, exact: true }).check()
  await panel.getByRole('button', { name: '生成插画' }).click(); await expect(panel).toBeHidden()
  const [saved] = (await load(session.id)).illustrations!
  expect(saved).toMatchObject({ ratio: '3:2', references: [refs[1], refs[0]] })
  await page.reload(); await openSession(page, '云画室测试')
  const image = page.getByRole('img', { name: '本次对话生成的插画' }); await expect(image).toHaveAttribute('src', `chatsupi-image://local/${saved.id}.png`)
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight])).toEqual([30, 20])
})

test('云媒体按服务和模型显示字段，试听与会话配音只发送已选云端音色', async () => {
  await app.evaluate(() => {
    globalThis.fetch = async (url, init) => {
      if (String(url) !== 'https://api.minimax.cn/v1/t2a_v2') throw new Error('未知测试地址')
      const body = JSON.parse(String(init?.body))
      const expectedVoices: Record<string,string> = { '你好，这是我的声音。':'private-id', '听到啦！':'private-id', '走吧。':'male-qn-qingse' }
      if (!(body.text in expectedVoices) || body.voice_setting.voice_id !== expectedVoices[body.text] || body.voice_ref || body.reference_text || body.voice_setting.emotion !== 'happy' || new Headers(init?.headers).get('Authorization') !== 'Bearer synthetic-key') throw new Error('台词、音色、凭据或请求格式错误')
      return Response.json({ data:{ status:2, audio:'0100'.repeat(2400) }, base_resp:{ status_code:0 } })
    }
  })
  await page.getByRole('button', { name:'全局设置', exact:true }).click()
  const d = page.getByRole('dialog', { name:'全局设置', exact:true })
  await d.getByRole('button', { name:'绘图预设', exact:true }).click()
  await d.getByRole('button', { name:'新建绘图预设' }).click()
  await page.getByRole('dialog', { name:'选择绘图服务' }).getByRole('button', { name:'硅基流动' }).click()
  await expect(d.getByLabel('绘图服务根地址')).toHaveCount(0)
  await d.getByLabel('预设画幅').selectOption('3:2')
  await d.getByRole('combobox',{name:'模型 ID',exact:true}).selectOption('Qwen/Qwen-Image-Edit-2509')
  await expect(d.getByText('该模型不接受画幅，请清除预设画幅。')).toBeVisible()
  await d.getByLabel('预设画幅').selectOption(''); await expect(d.getByLabel('预设画幅')).toHaveCount(0)
  await d.getByRole('button', { name:'新建绘图预设' }).click()
  await page.getByRole('dialog', { name:'选择绘图服务' }).getByRole('button', { name:'自定义 OpenAI Images 兼容' }).click()
  await d.getByLabel('绘图服务根地址').fill('http://127.0.0.1:8101/v1'); await d.getByLabel('模型 ID',{exact:true}).fill('custom/test')
  await d.getByRole('button', { name:'语音合成', exact:true }).click()
  const provider = d.getByLabel('语音供应商')
  await provider.selectOption('compatible'); await d.getByLabel('语音服务根地址').fill('http://127.0.0.1:8102/v1'); await d.getByLabel('语音模型 ID').fill('test-voice')
  for (const id of ['openai','elevenlabs','minimax']) { await provider.selectOption(id); await expect(d.getByLabel('语音服务根地址')).toHaveCount(0); await expect(d.getByLabel('语音服务地址')).toHaveCount(0) }
  await d.getByText('朗读设置',{exact:true}).click(); await d.getByRole('combobox',{name:'情绪',exact:true}).selectOption('happy')
  await d.getByLabel('MiniMax API Key').fill('synthetic-key'); await d.getByRole('button',{ name:'保存此服务凭据' }).click()
  await d.getByRole('button',{ name:'添加音色' }).click(); await d.getByLabel('服务音色 ID').fill('private-id')
  await expect(d.getByLabel('参考逐字稿')).toHaveCount(0); await d.getByRole('button',{ name:'生成试听' }).click(); await expect(d.getByLabel('播放试听')).toBeVisible()
  await captureWindow(app,test.info().outputPath('minimax-voice-library.png'))
  await d.getByRole('button',{ name:'添加音色' }).click(); await d.getByLabel('音色名称').fill('青涩青年')
  await d.getByRole('button',{ name:'保存全局设置',exact:true }).click(); await expect(d).toBeHidden()
  const { global, modules } = await load(), [profileVoice, guestVoice] = global.voiceLibrary!, guest = crypto.randomUUID()
  expect(profileVoice.remote).toMatchObject({ provider:'minimax',voiceId:'private-id' }); expect(profileVoice.reference).toBeNull()
  const created = await command({type:'entity.create',name:'云端演员',presetId:null}); if (created.kind !== 'entity') throw new Error('未创建实体')
  const entity = (await load()).entities.find(e => e.id === created.id)!, mod = modules.find(m => m.moduleId === 'character-speech')!, instanceId = crypto.randomUUID()
  const character = modules.find(m => m.moduleId === 'character')!
  await command({ type:'entity.save',...entity,confirmedRemovedIds:[],confirmedSessionIds:[],instances:[
    { instanceId,moduleId:mod.moduleId,configVersion:mod.configVersion,name:mod.name,enabled:true,config:{ ...mod.defaultConfig,voiceId:profileVoice.id,speakers:[{id:guest,name:'旅客',aliases:'',voiceId:guestVoice.id}] } },
    { instanceId:crypto.randomUUID(),moduleId:character.moduleId,configVersion:character.configVersion,name:character.name,enabled:true,config:{ ...character.defaultConfig,opening:'她答：“听到啦！”\n旅客说：“走吧。”' } },
  ] })
  const s = await command({type:'session.create',entityId:entity.id,title:'云端配音'}); if (s.kind !== 'session') throw new Error('未创建会话')
  await page.reload(); await openSession(page,'云端配音'); const card = page.getByTestId('chat-message').filter({hasText:'听到啦！'})
  await card.getByRole('button',{name:'消息操作',exact:true}).click(); await page.getByRole('button',{name:'生成语音',exact:true}).click()
  const speech = page.getByRole('dialog',{name:'生成语音',exact:true}); await expect(speech.getByText('拟写表演指导',{exact:true})).toHaveCount(0)
  await expect(speech.getByRole('button',{name:'匹配台词说话人'})).toBeVisible()
  await speech.getByLabel('第 1 行说话人').selectOption('primary'); await speech.getByLabel('第 2 行说话人').selectOption(guest)
  await speech.getByRole('button',{name:'生成语音',exact:true}).click()
  const player = card.getByLabel('播放角色语音'); await expect(player).toBeVisible()
  await player.evaluate((el: HTMLAudioElement) => el.load()); await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.duration)).toBeCloseTo(0.2)
})

test('绘图预设的参数共用列线，可用宽度不足时单列展示', async () => {
  const { global } = await load()
  await command({ type: 'global.save', config: { ...global, imagePresets: [{
    id: crypto.randomUUID(), name: 'Qwen Token Plan（北京）', service: 'qwen', model: 'qwen-image-3.0-pro',
  }] } })
  await page.reload()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '全局设置', exact: true })
  await dialog.getByRole('button', { name: '绘图预设', exact: true }).click()
  await dialog.getByRole('button', { name: /Qwen Token Plan/ }).click()
  const parameters = dialog.getByRole('region', { name: '预设参数' })
  const boxes = () => Promise.all([
    parameters.getByLabel('预设名称', { exact: true }),
    parameters.getByRole('combobox', { name: '默认画面描述模型', exact: true }),
    parameters.getByRole('combobox', { name: '预设画幅', exact: true }),
    parameters.getByLabel('模型 ID', { exact: true }),
    parameters.getByRole('button', { name: '获取模型列表', exact: true }),
  ].map(async (field) => (await field.boundingBox())!))

  for (const width of [1280, 1000, 480]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 840), width)
    await page.setViewportSize({ width, height: 840 })
    const [name, draft, ratio, model, discover] = await boxes()
    for (const field of [draft, model]) {
      expect(field.x).toBeCloseTo(name.x, 1)
      expect(field.width).toBeCloseTo(name.width, 1)
    }
    if (width > 480) {
      expect(discover.x).toBeCloseTo(ratio.x, 1)
      expect(discover.width).toBeCloseTo(ratio.width, 1)
      expect(discover.y).toBeCloseTo(model.y, 1)
    } else {
      expect(ratio.x).toBeCloseTo(name.x, 1)
      expect(ratio.y).toBeGreaterThan(draft.y + draft.height)
      expect(discover.y).toBeGreaterThan(model.y + model.height)
      expect(discover.x).toBeCloseTo(name.x, 1)
    }
    await captureWindow(app, test.info().outputPath(`drawing-parameter-columns-${width}.png`))
  }
})

test('绘图预设按名称选择，编辑草稿随预设切换保留，服务凭据不会串入其他预设', async () => {
  const { global } = await load()
  await command({ type: 'global.save', config: { ...global, appearance: { ...global.appearance, background: null, theme: 'dark' } } })
  await page.reload(); await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '全局设置', exact: true })
  await dialog.getByRole('button', { name: '绘图预设', exact: true }).click()
  const list = dialog.getByRole('complementary', { name: '绘图预设列表' })
  const add = list.getByRole('button', { name: '新建绘图预设' })
  const picker = page.getByRole('dialog', { name: '选择绘图服务' })
  await expect(list.getByRole('combobox')).toHaveCount(0)
  await add.click(); await picker.press('Escape'); await expect(add).toBeFocused()
  await expect(dialog.getByText('还没有绘图预设')).toBeVisible()
  await add.click(); await picker.getByRole('button', { name: '本机 ComfyUI' }).click()
  await dialog.getByLabel('预设名称').fill('本机草稿')
  await dialog.getByLabel('API 格式工作流').fill('{"6":{"class_type":"CLIPTextEncode","inputs":{"text":"%prompt%"}},"9":{"class_type":"SaveImage","inputs":{}}}')
  const draftPrompt = dialog.getByRole('textbox', { name: '拟写提示词', exact: true })
  await draftPrompt.fill('为本机模型用英文拟写。')
  await expect(dialog.getByRole('heading', { name: /服务凭据/ })).toHaveCount(0)
  await add.click(); await captureWindow(app, test.info().outputPath('drawing-preset-service-picker.png'))
  await picker.getByRole('button', { name: 'OpenAI Images', exact: true }).click()
  await dialog.getByLabel('预设名称').fill('云端草稿')
  await expect(draftPrompt).toHaveValue('')
  await draftPrompt.fill('为云端模型用中文拟写。')
  const credentials = dialog.getByRole('region', { name: 'OpenAI Images 服务凭据' })
  await expect(credentials.getByText('独立保存')).toBeVisible()
  await expect(dialog.getByRole('region', { name: '预设参数' }).getByLabel('预设名称')).toHaveValue('云端草稿')
  const key = credentials.getByLabel('OpenAI Images API Key')
  const back = list.getByRole('button', { name: '返回绘图预设列表' })
  await key.fill('synthetic-draft'); await expect(back).toBeDisabled()
  await expect(add).toBeDisabled()
  await credentials.getByRole('button', { name: '保存此服务凭据' }).click()
  await expect(key).toHaveValue(''); expect((await load()).global.imagePresets ?? []).toHaveLength(0)
  const vault = new DatabaseSync(join(profile, 'data', 'credentials', 'vault.sqlite'), { readOnly: true })
  try {
    const saved = vault.prepare('SELECT 1 FROM credentials WHERE id = ?')
    const remove = credentials.getByRole('button', { name: '移除此服务凭据' })
    const confirm = page.getByRole('alertdialog', { name: '移除绘图服务凭据？' })
    await remove.click()
    await expect(confirm).toContainText('所有使用 OpenAI Images 的绘图预设')
    await expect(confirm.getByRole('button', { name: '取消', exact: true })).toBeFocused()
    await confirm.press('Escape'); await expect(remove).toBeFocused()
    expect(saved.get('drawing:openai')).toBeDefined()
    await remove.click(); await confirm.getByRole('button', { name: '移除凭据', exact: true }).click()
    await expect(dialog.getByText('绘图凭据已移除', { exact: true })).toBeVisible()
    expect(saved.get('drawing:openai')).toBeUndefined()
  } finally { vault.close() }
  await back.click(); await list.getByRole('button', { name: /本机草稿/ }).click()
  await expect(dialog.getByLabel('预设名称')).toHaveValue('本机草稿'); await expect(key).toHaveCount(0)
  await expect(draftPrompt).toHaveValue('为本机模型用英文拟写。')
  await back.click(); await list.getByRole('button', { name: /云端草稿/ }).click()
  await expect(key).toHaveValue(''); await expect(dialog.getByLabel('预设名称')).toHaveValue('云端草稿')
  await expect(draftPrompt).toHaveValue('为云端模型用中文拟写。')
  await captureWindow(app, test.info().outputPath('drawing-resource-editor-dark.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await back.press('Enter')
  const local = list.getByRole('button', { name: /本机草稿/ })
  await local.focus(); await local.press('Enter')
  await expect(dialog.getByLabel('预设名称')).toHaveValue('本机草稿')
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await expect(dialog.getByRole('button', { name: '保存全局设置' })).toBeInViewport()
  await captureWindow(app, test.info().outputPath('drawing-resource-editor-dark-480.png'))
  await dialog.getByRole('button', { name: '保存并继续' }).click()
  await expect.poll(async () => (await load()).global.imagePresets?.map(preset => preset.draftPrompt)).toEqual([
    '为本机模型用英文拟写。', '为云端模型用中文拟写。',
  ])
  await dialog.getByRole('region', { name: '预设参数' }).getByRole('button', { name: '移除预设' }).click()
  await expect(list.getByRole('button', { name: /本机草稿/ })).toHaveCount(0)
  await list.getByRole('button', { name: /云端草稿/ }).click()
  await expect(dialog.getByLabel('预设名称')).toHaveValue('云端草稿')
  await draftPrompt.clear()
  await dialog.getByRole('button', { name: '保存全局设置' }).click()
  await expect(dialog).toBeHidden()
  expect((await load()).global.imagePresets?.map(preset => ({ name: preset.name, draftPrompt: preset.draftPrompt }))).toEqual([
    { name: '云端草稿', draftPrompt: undefined },
  ])
})
