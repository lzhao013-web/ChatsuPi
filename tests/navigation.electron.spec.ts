import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { captureWindow } from './fixtures/capture-window'
import { openEntityMenu } from './fixtures/entity-actions'
import { openSession } from './fixtures/session-navigation'

test('工作区导航：主页和展开相互独立，跨会话操作保留聊天草稿，空实体可新建并删除最后一段对话', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-selected-entity-'))
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
    delete env.ELECTRON_RUN_AS_NODE
    const executablePath = process.env.CHATSUPI_PACKAGED_EXE
    app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
    await page.evaluate(async () => {
      for (const [name, titles] of [['旅行搭档', ['湖边散步', '山顶看星星']], ['项目助手', ['接口讨论', '资料整理']], ['空实体', []]] as const) {
        const entity = await window.chatsupiChat.command({ type: 'entity.create', name, presetId: null })
        if (entity.kind !== 'entity') throw new Error('实体未创建')
        for (const title of titles) await window.chatsupiChat.command({ type: 'session.create', entityId: entity.id, title })
      }
    })
    await page.reload()
    const navigation = page.getByRole('navigation', { name: '实体和会话', exact: true })
    const expanded = navigation.locator('.session-list:not([hidden])')
    const traveler = navigation.getByRole('button', { name: '旅行搭档', exact: true })
    const assistant = navigation.getByRole('button', { name: '项目助手', exact: true })
    const travelerToggle = navigation.getByRole('button', { name: /旅行搭档的会话/ })
    const assistantToggle = navigation.getByRole('button', { name: /项目助手的会话/ })
    await expect(expanded).toHaveCount(0)
    await traveler.focus(); await traveler.press('Enter')
    await expect(travelerToggle).toHaveAttribute('aria-expanded', 'true')
    await expect(assistantToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(navigation.locator('.session-list[hidden] .session-row')).toHaveCount(0)
    await expect(expanded).toHaveCount(1)
    await expect(expanded.getByRole('button', { name: '湖边散步', exact: true })).toBeVisible()
    await expect(navigation.getByRole('button', { name: '资料整理', exact: true })).toHaveCount(0)
    const home = page.getByRole('region', { name: '实体主页' })
    await expect(home.getByRole('button', { name: '湖边散步', exact: true })).toBeVisible()
    const controlled = await travelerToggle.getAttribute('aria-controls')
    await expect(page.locator(`[id="${controlled}"]`)).toBeVisible()
    await navigation.getByRole('button', { name: '山顶看星星', exact: true }).click()
    await expect(navigation.getByRole('button', { name: '山顶看星星', exact: true })).toHaveAttribute('aria-current', 'page')
    await page.getByLabel('输入消息').fill('保留旅行草稿')
    await assistantToggle.click()
    await expect(expanded).toHaveCount(2)
    const menu = navigation.getByRole('button', { name: '会话操作：资料整理' })
    await menu.focus(); await menu.press('Enter')
    await navigation.getByRole('menuitem', { name: '会话设置' }).click()
    const settings = page.getByRole('dialog', { name: '会话设置' })
    await expect(settings.getByRole('heading', { name: '资料整理', exact: true })).toBeVisible()
    await expect(settings.getByRole('button', { name: '实体设置', exact: true })).toContainText('项目助手')
    await settings.getByRole('tab', { name: '上下文与工具' }).click()
    await settings.getByLabel('本会话工作目录').fill(profile)
    await settings.getByRole('button', { name: '保存会话设置' }).click()
    await expect(settings).not.toBeVisible()
    const other = await page.evaluate(async () => {
      const summary = (await window.chatsupiChat.workspace(null)).sessions.find(s => s.title === '资料整理')!
      return { lastVisit: summary.lastOpenedAt, directory: (await window.chatsupiChat.workspace(summary.id)).session?.settings.workspaceDirectory }
    })
    expect(other).toEqual({ lastVisit: null, directory: profile })
    await expect(page.getByLabel('输入消息')).toHaveValue('保留旅行草稿')
    await assistantToggle.click()
    await assistant.focus(); await assistant.press('Space')
    await expect(travelerToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(assistantToggle).toHaveAttribute('aria-expanded', 'true')
    await expect(expanded).toHaveCount(1)
    await expect(navigation.getByRole('button', { name: '山顶看星星', exact: true })).toHaveCount(0)
    await navigation.getByRole('button', { name: '资料整理', exact: true }).click()
    await expect(navigation.getByRole('button', { name: '资料整理', exact: true })).toHaveAttribute('aria-current', 'page')
    await page.getByLabel('输入消息').fill('保留项目草稿')
    await openSession(page, '山顶看星星')
    await expect(page.getByLabel('输入消息')).toHaveValue('保留旅行草稿')
    await expect(travelerToggle).toHaveAttribute('aria-expanded', 'true')
    await expect(expanded).toHaveCount(1)
    const travelerMenu = navigation.getByRole('button', { name: '实体操作：旅行搭档', exact: true })
    const assistantMenu = navigation.getByRole('button', { name: '实体操作：项目助手', exact: true })
    const addSession = navigation.getByRole('button', { name: '为旅行搭档新建会话' })
    const assistantAdd = navigation.getByRole('button', { name: '为项目助手新建会话' })
    const arrow = travelerToggle
    const arrowBox = (await arrow.boundingBox())!
    expect(arrowBox.x + arrowBox.width).toBeLessThan((await traveler.locator('.avatar').boundingBox())!.x)
    expect(arrowBox.x).toBeCloseTo((await assistantToggle.boundingBox())!.x, 0)
    expect((await addSession.boundingBox())!.x).toBeLessThan((await travelerMenu.boundingBox())!.x)
    const assistantMenuBox = (await assistantMenu.boundingBox())!
    expect(assistantMenuBox.x).toBeCloseTo((await travelerMenu.boundingBox())!.x, 0)
    await page.getByLabel('输入消息').focus()
    await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).hover()
    await expect(navigation.getByRole('button', { name: '收起导航', exact: true })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(addSession).toHaveCSS('opacity', '1')
    await expect(assistantAdd).toHaveCSS('opacity', '0')
    await expect(travelerMenu).toHaveCSS('opacity', '1')
    await expect(travelerMenu).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(assistantMenu).toHaveCSS('opacity', '0')
    await captureWindow(app, test.info().outputPath('selected-entity-sessions.png'))
    await assistant.hover()
    await expect(assistantAdd).toHaveCSS('opacity', '1')
    await expect(assistantMenu).toHaveCSS('opacity', '1')
    expect(await assistantMenu.boundingBox()).toEqual(assistantMenuBox)
    await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).hover()
    await assistant.focus(); await page.keyboard.press('Tab')
    await expect(assistantAdd).toBeFocused()
    await expect(assistantAdd).toHaveCSS('opacity', '1')
    await page.keyboard.press('Tab')
    await expect(assistantMenu).toBeFocused()
    await expect(assistantMenu).toHaveCSS('opacity', '1')
    await travelerToggle.click()
    await navigation.getByRole('button', { name: '空实体', exact: true }).click()
    await expect(page.getByLabel('输入消息')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '空实体', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '开始新会话', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: '你的对话，由你组合', exact: true })).toHaveCount(0)
    await expect(expanded).toHaveCount(1)
    await expect(expanded.locator('.session-row')).toHaveCount(0)
    await page.getByRole('button', { name: '开始新会话', exact: true }).click()
    await expect(expanded.getByRole('button', { name: '对话 1', exact: true })).toBeVisible()
    await expanded.getByRole('button', { name: '会话操作：对话 1' }).press('Enter')
    await expanded.getByRole('menuitem', { name: '删除会话' }).click()
    const confirmation = page.getByRole('alertdialog', { name: '删除会话？', exact: true })
    await confirmation.getByRole('button', { name: '删除会话', exact: true }).click()
    await expect(expanded.locator('.session-row')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '开始新会话', exact: true })).toBeVisible()
    await expect(navigation.getByRole('button', { name: '收起空实体的会话', exact: true })).toHaveAttribute('aria-expanded', 'true')
    const collapseButton = navigation.getByRole('button', { name: '收起导航', exact: true })
    await expect(collapseButton).toBeVisible()
    await collapseButton.focus()
    await collapseButton.press('Enter')
    await expect(navigation).toBeHidden()
    const expandWelcome = page.getByRole('button', { name: '展开导航', exact: true })
    await expect(expandWelcome).toBeFocused()
    await expect(page.locator('.welcome-toolbar')).toBeVisible()
    await expandWelcome.press('Enter')
    await expect(navigation).toBeVisible()
    await expect(collapseButton).toBeFocused()
    await openSession(page, '资料整理')
    const headerBeforeCollapse = (await page.locator('.chat-header').boundingBox())!
    await collapseButton.click()
    await expect(navigation).toBeHidden()
    const expandChat = page.getByRole('button', { name: '展开导航', exact: true })
    await expect(expandChat).toBeFocused()
    const headerAfterCollapse = (await page.locator('.chat-header').boundingBox())!
    expect(headerAfterCollapse.width).toBeGreaterThan(headerBeforeCollapse.width + 200)
    await captureWindow(app, test.info().outputPath('navigation-collapsed-1280.png'))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
    await page.setViewportSize({ width: 480, height: 640 })
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(480)
    await expect(expandChat).toBeHidden()
    await expect(navigation).toBeHidden()
    await page.getByRole('button', { name: '打开导航', exact: true }).click()
    await expect(navigation).toBeVisible()
    await expect(expanded).toHaveCount(1)
    await expect(expanded.getByRole('button', { name: '资料整理', exact: true })).toHaveAttribute('aria-current', 'page')
    await captureWindow(app, test.info().outputPath('selected-entity-sessions-480.png'))
    const search = navigation.getByRole('searchbox')
    await search.fill('工作目录')
    await search.press('Enter')
    await expect(settings.getByLabel('本会话工作目录')).toBeFocused()
    await settings.getByRole('button', { name: '设置分类' }).click()
    await settings.getByRole('tab', { name: '模型与人设' }).click()
    await expect(settings.getByRole('combobox', { name: '使用模型', exact: true })).toBeVisible()
    await captureWindow(app, test.info().outputPath('session-model-480.png'))
    await settings.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('button', { name: '关闭导航', exact: true }).click()
    await expect(navigation).toBeHidden()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800))
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)
    await expect(navigation).toBeHidden()
    await expect(expandChat).toBeVisible()
    await expandChat.click()
    await expect(navigation).toBeVisible()
    await expect(page.getByLabel('输入消息')).toHaveValue('保留项目草稿')
    expect((await page.evaluate(() => window.chatsupiChat.load(null))).sessions).toHaveLength(4)
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('导航只滚动实体会话列表，顶部与底部固定，实体设置收进可键盘操作的菜单', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-navigation-'))
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
    delete env.ELECTRON_RUN_AS_NODE
    const executablePath = process.env.CHATSUPI_PACKAGED_EXE
    app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
    await page.evaluate(async () => {
      const state = await window.chatsupiChat.load(null)
      for (let i = 0; i < 24; i++) {
        await window.chatsupiChat.command({ type: 'entity.start', name: i === 0 ? '当前实体' : `对话对象 ${i}`, preset: null, modelProfileId: state.global.defaultModelProfileId, userPersonaId: null })
      }
      const catalog = await window.chatsupiChat.load(null)
      const entity = catalog.entities.find((item) => item.name === '当前实体')!
      const target = catalog.sessions.find((item) => item.entityId === entity.id)!
      for (let i = 0; i < 12; i++) {
        const { session } = await window.chatsupiChat.load(target.id)
        await window.chatsupiChat.command({ type: 'message.insert', sessionId: target.id, version: session!.version, role: i % 2 ? 'assistant' : 'user', text: i % 2 ? '可以沿着河边慢慢走，先去湖边的小镇，再找一家临水的咖啡馆休息。\n\n不用赶路，留一点时间看看沿途的风景。' : '今天想去湖边散步，帮我安排一条轻松的路线。' })
      }
    })
    await page.reload()
    const navigation = page.getByRole('navigation', { name: '实体和会话' })
    await navigation.getByRole('button', { name: '当前实体', exact: true }).click()
    const firstGroup = navigation.locator('.entity-group').filter({ has: page.getByRole('button', { name: '当前实体', exact: true }) })
    await firstGroup.locator('.session-link').click()
    await expect(firstGroup.getByRole('button', { name: '实体设置', exact: true })).toHaveCount(0)
    const list = navigation.locator('.navigation-list')
    const label = navigation.getByRole('searchbox')
    const create = navigation.getByRole('button', { name: '新建实体', exact: true })
    const createMore = navigation.getByRole('button', { name: '更多新建与导入方式', exact: true })
    const library = navigation.getByRole('button', { name: '实体库', exact: true })
    const presets = navigation.getByRole('button', { name: '预设库', exact: true })
    const global = navigation.getByRole('button', { name: '全局设置', exact: true })
    const controls = [label, create, createMore, library, presets, global]
    for (const [width, height] of [[1280, 800], [480, 640]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height })
      await page.setViewportSize({ width, height })
      if (width < 760) await page.getByRole('button', { name: '打开导航', exact: true }).click()
      await expect(list).toBeVisible()
      await expect(navigation.locator('.navigation-footer').getByRole('button')).toHaveText(['全局设置'])
      await expect(list.getByRole('button', { name: 'AI 向导', exact: true })).toBeVisible()
      if (width === 1280) {
        for (const area of [list, page.locator('.message-list')]) {
          await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).hover()
          const style = await area.evaluate((element) => ({
            width: getComputedStyle(element, '::-webkit-scrollbar').width,
            thumb: getComputedStyle(element, '::-webkit-scrollbar-thumb').backgroundColor,
            radius: getComputedStyle(element, '::-webkit-scrollbar-thumb').borderRadius,
            track: getComputedStyle(element, '::-webkit-scrollbar-track').backgroundColor,
            buttons: getComputedStyle(element, '::-webkit-scrollbar-button').display,
          }))
          expect(style).toEqual({ width: '10px', thumb: 'rgb(150, 137, 119)', radius: '999px', track: 'rgba(0, 0, 0, 0)', buttons: 'none' })
          await area.evaluate((element) => { element.scrollTop = 0 })
          const box = (await area.boundingBox())!
          const thumbHeight = await area.evaluate((element) => Math.max(32, element.clientHeight ** 2 / element.scrollHeight))
          await page.mouse.move(box.x + box.width - 5, box.y + thumbHeight / 2)
          await page.mouse.down()
          await page.mouse.move(box.x + box.width - 5, box.y + thumbHeight / 2 + 120, { steps: 8 })
          await page.mouse.up()
          await expect.poll(() => area.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
        }
        await captureWindow(app, test.info().outputPath('warm-scrollbars.png'))
        await list.evaluate((element) => { element.scrollTop = 0 })
      }
      const fixed = await Promise.all(controls.map(async (locator) => (await locator.boundingBox())!))
      const [searchBox, entityBox, moreBox, libraryBox, presetsBox, globalBox] = fixed
      const listBox = (await list.boundingBox())!
      for (const button of [create, createMore, library, presets]) await expect(button).toBeInViewport({ ratio: 1 })
      expect(searchBox.y + searchBox.height).toBeLessThanOrEqual(entityBox.y)
      expect(moreBox.y).toBe(entityBox.y)
      expect(entityBox.x).toBeCloseTo(searchBox.x + 1, 0)
      expect(moreBox.x + moreBox.width).toBeCloseTo(searchBox.x + searchBox.width - 1, 0)
      expect(entityBox.y + entityBox.height).toBeLessThanOrEqual(libraryBox.y)
      expect(libraryBox.y + libraryBox.height).toBeLessThanOrEqual(presetsBox.y)
      expect(listBox.y).toBeGreaterThanOrEqual(presetsBox.y + presetsBox.height)
      expect(listBox.y + listBox.height).toBeLessThanOrEqual(globalBox.y)
      await createMore.focus(); await createMore.press('ArrowDown')
      const createMenu = page.getByRole('menu', { name: '更多新建与导入方式', exact: true })
      const createSceneItem = createMenu.getByRole('menuitem', { name: '新建多人会话', exact: true })
      const importEntityItem = createMenu.getByRole('menuitem', { name: '导入实体', exact: true })
      const importSceneItem = createMenu.getByRole('menuitem', { name: '导入场景', exact: true })
      await expect(createSceneItem).toBeFocused()
      await expect.poll(async () => (await createMenu.boundingBox())!.x).toBeCloseTo(searchBox.x, 1)
      await expect.poll(async () => (await createMenu.boundingBox())!.width).toBeCloseTo(searchBox.width, 1)
      await createSceneItem.press('ArrowDown'); await expect(importEntityItem).toBeFocused()
      await importEntityItem.press('ArrowDown'); await expect(importSceneItem).toBeFocused()
      await importSceneItem.press('Escape'); await expect(createMenu).not.toBeVisible(); await expect(createMore).toBeFocused()
      await list.hover()
      await page.mouse.wheel(0, 1800)
      await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
      for (const [index, locator] of controls.entries()) expect(await locator.boundingBox()).toEqual(fixed[index])
      const position = await list.evaluate((element) => element.scrollTop)
      await create.hover(); await page.mouse.wheel(0, 500)
      expect(await list.evaluate((element) => element.scrollTop)).toBe(position)
      expect(await page.evaluate(() => scrollY)).toBe(0)
      await captureWindow(app, test.info().outputPath(`navigation-scroll-${width}.png`))
      await list.hover(); await page.mouse.wheel(0, -20000)
      await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0)
      const trigger = firstGroup.getByRole('button', { name: '实体操作：当前实体', exact: true })
      await trigger.focus(); await trigger.press('Enter')
      const menu = page.getByRole('menu', { name: '「当前实体」的实体操作', exact: true })
      const edit = menu.getByRole('menuitem', { name: '实体设置', exact: true })
      const pin = menu.getByRole('menuitem', { name: '置顶实体', exact: true })
      const remove = menu.getByRole('menuitem', { name: '删除实体当前实体', exact: true })
      await expect(edit).toBeFocused()
      await edit.press('ArrowDown'); await expect(pin).toBeFocused()
      const download = menu.getByRole('menuitem', { name: '导出实体', exact: true })
      await pin.press('ArrowDown'); await expect(download).toBeFocused()
      const adjust = menu.getByRole('menuitem', { name: '让助手调整此实体', exact: true })
      await download.press('ArrowDown'); await expect(adjust).toBeFocused()
      await adjust.press('ArrowDown'); await expect(remove).toBeFocused()
      await remove.press('Home'); await expect(edit).toBeFocused()
      await edit.press('Escape'); await expect(menu).not.toBeVisible(); await expect(trigger).toBeFocused()
      await trigger.press('ArrowDown'); await expect(edit).toBeFocused(); await edit.press('Enter')
      const editor = page.getByRole('dialog', { name: '当前实体 · 实体设置', exact: true })
      await expect(editor).toBeVisible()
      expect(await editor.evaluate((element) => getComputedStyle(element, '::-webkit-scrollbar').width)).toBe('10px')
      await editor.getByRole('button', { name: '关闭当前实体 · 实体设置' }).click()
      const lastGroup = navigation.locator('.entity-group').filter({ has: page.getByRole('button', { name: '对话对象 23', exact: true }) })
      await lastGroup.hover()
      await lastGroup.getByRole('button', { name: '实体操作：对话对象 23', exact: true }).click()
      const lastMenu = page.getByRole('menu', { name: '「对话对象 23」的实体操作', exact: true })
      await expect(lastMenu).toBeVisible()
      const menuBox = (await lastMenu.boundingBox())!
      expect(menuBox.x).toBeGreaterThanOrEqual(0); expect(menuBox.y).toBeGreaterThanOrEqual(0)
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width); expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(height)
      await captureWindow(app, test.info().outputPath(`entity-menu-${width}.png`))
      await lastMenu.getByRole('menuitem', { name: '实体设置', exact: true }).click()
      const lastEditor = page.getByRole('dialog', { name: '对话对象 23 · 实体设置', exact: true })
      const categories = lastEditor.getByRole('button', { name: '设置分类' })
      if (width < 760) await categories.click()
      await lastEditor.getByRole('tab', { name: '基本信息', exact: true }).click()
      await expect(lastEditor.getByLabel('实体名称', { exact: true })).toHaveValue('对话对象 23')
      if (width < 760) await categories.click()
      await lastEditor.getByRole('tab', { name: '模块装配', exact: true }).click()
      await lastEditor.getByRole('button', { name: '关闭对话对象 23 · 实体设置', exact: true }).click()
    }
    await page.emulateMedia({ forcedColors: 'active' })
    expect(await list.evaluate((element) => getComputedStyle(element, '::-webkit-scrollbar').width)).toBe('auto')
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('实体置顶排序、分隔线、筛选协作、重启持久化且不改写实体配置文件', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-entity-pin-'))
  let app: ElectronApplication | undefined
  const launch = async () => {
    const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
    delete env.ELECTRON_RUN_AS_NODE
    const executablePath = process.env.CHATSUPI_PACKAGED_EXE
    app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
    return page
  }
  try {
    let page = await launch()
    const createdIds = await page.evaluate(async () => {
      const ids: Record<string, string> = {}
      for (const name of ['日常笔记', '代码审阅', '旅途随记', '常用翻译', '灵感草稿', '深度研究']) {
        const entity = await window.chatsupiChat.command({ type: 'entity.create', name, presetId: null })
        if (entity.kind !== 'entity') throw new Error('实体未创建')
        ids[name] = entity.id
        await window.chatsupiChat.command({ type: 'session.create', entityId: entity.id, title: `${name}会话` })
      }
      return ids
    })
    await page.reload()
    const navigation = page.getByRole('navigation', { name: '实体和会话', exact: true })
    const entityNames = () => navigation.locator('.entity-group .entity-button .truncate').allTextContents()
    await expect.poll(entityNames).toEqual(['AI 向导', '日常笔记', '代码审阅', '旅途随记', '常用翻译', '灵感草稿', '深度研究'])
    await expect(navigation.locator('.entity-group[data-pinned="true"]')).toHaveCount(1)
    await expect(navigation.locator('.entity-pin-divider')).toHaveCount(1)
    const guideMenu = await openEntityMenu(page, 'AI 向导')
    await guideMenu.getByRole('menuitem', { name: '取消置顶', exact: true }).click()
    await expect(navigation.locator('.entity-pin-divider')).toHaveCount(0)
    await expect(navigation.locator('.navigation-footer').getByRole('button')).toHaveText(['全局设置'])

    const rawBefore = await readFile(join(profile, 'config', 'entities', `${createdIds['常用翻译']}.json`), 'utf8')

    // 置顶「常用翻译」并展开其会话
    let menu = await openEntityMenu(page, '常用翻译')
    await menu.getByRole('menuitem', { name: '置顶实体', exact: true }).click()
    await expect.poll(entityNames).toEqual(['常用翻译', 'AI 向导', '日常笔记', '代码审阅', '旅途随记', '灵感草稿', '深度研究'])
    await expect(navigation.locator('.entity-group[data-pinned="true"]')).toHaveCount(1)
    await expect(navigation.locator('.entity-pin-divider')).toHaveCount(1)

    // 再置顶「深度研究」，应排在「常用翻译」之前
    menu = await openEntityMenu(page, '深度研究')
    await menu.getByRole('menuitem', { name: '置顶实体', exact: true }).click()
    await expect.poll(entityNames).toEqual(['深度研究', '常用翻译', 'AI 向导', '日常笔记', '代码审阅', '旅途随记', '灵感草稿'])
    await expect(navigation.locator('.entity-group[data-pinned="true"]')).toHaveCount(2)
    await expect(navigation.locator('.entity-pin-divider')).toHaveCount(1)

    // 实体配置文件与 revision 未被改写，另存预设也不会带出置顶字段
    const rawAfter = await readFile(join(profile, 'config', 'entities', `${createdIds['常用翻译']}.json`), 'utf8')
    expect(rawAfter).toBe(rawBefore)
    const stateBeforeRestart = await page.evaluate(async (entityId) => {
      const state = await window.chatsupiChat.load(null)
      const entity = state.entities.find((item) => item.id === entityId)!
      const saved = await window.chatsupiChat.command({ type: 'preset.from-entity', entityId: entity.id, entityRevision: entity.revision, name: '翻译预设', description: '' })
      const updated = await window.chatsupiChat.load(null)
      return {
        revision: entity.revision,
        pinnedEntityIds: state.pinnedEntityIds,
        preset: saved.kind === 'preset' ? updated.presets.find((item) => item.id === saved.id) : null,
      }
    }, createdIds['常用翻译'])
    expect(stateBeforeRestart.revision).toBe(1)
    expect(stateBeforeRestart.pinnedEntityIds).toEqual([createdIds['深度研究'], createdIds['常用翻译']])
    expect(stateBeforeRestart.preset && 'pinned' in stateBeforeRestart.preset).toBe(false)

    // 选中并展开已置顶实体，检查截图与三项实体菜单的键盘导航
    await navigation.getByRole('button', { name: '常用翻译', exact: true }).click()
    await expect(navigation.getByRole('button', { name: '常用翻译会话', exact: true })).toBeVisible()
    await captureWindow(app!, test.info().outputPath('entity-pinned-1280.png'))
    const pinnedTrigger = navigation.getByRole('button', { name: '实体操作：常用翻译', exact: true })
    await pinnedTrigger.focus(); await pinnedTrigger.press('Enter')
    const pinnedMenu = page.getByRole('menu', { name: '「常用翻译」的实体操作', exact: true })
    const editItem = pinnedMenu.getByRole('menuitem', { name: '实体设置', exact: true })
    const unpinItem = pinnedMenu.getByRole('menuitem', { name: '取消置顶', exact: true })
    const deleteItem = pinnedMenu.getByRole('menuitem', { name: '删除实体常用翻译', exact: true })
    await expect(editItem).toBeFocused()
    await editItem.press('ArrowDown'); await expect(unpinItem).toBeFocused()
    await unpinItem.press('End'); await expect(deleteItem).toBeFocused()
    await deleteItem.press('Home'); await expect(editItem).toBeFocused()
    await editItem.press('Escape'); await expect(pinnedMenu).not.toBeVisible(); await expect(pinnedTrigger).toBeFocused()

    // 搜索筛选与置顶分组联动：仅匹配置顶项时不出现多余分隔线
    const filter = navigation.getByRole('searchbox', { name: '筛选实体或会话', exact: true })
    await filter.fill('深度')
    await expect.poll(entityNames).toEqual(['深度研究'])
    await expect(navigation.locator('.entity-pin-divider')).toHaveCount(0)
    await filter.fill('')
    await expect(navigation.locator('.entity-pin-divider')).toHaveCount(1)

    // 窄窗口抽屉验证
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
    await page.setViewportSize({ width: 480, height: 640 })
    await page.getByRole('button', { name: '打开导航', exact: true }).click()
    await expect(navigation.locator('.entity-pin-divider')).toBeVisible()
    await expect(navigation).toHaveCSS('opacity', '1')
    await captureWindow(app!, test.info().outputPath('entity-pinned-480.png'))

    // 重启应用后置顶状态与顺序完整保留
    await app!.close()
    app = undefined
    page = await launch()
    const reloadedNav = page.getByRole('navigation', { name: '实体和会话', exact: true })
    const reloadedNames = () => reloadedNav.locator('.entity-group .entity-button .truncate').allTextContents()
    await expect.poll(reloadedNames).toEqual(['深度研究', '常用翻译', 'AI 向导', '日常笔记', '代码审阅', '旅途随记', '灵感草稿'])
    await expect(reloadedNav.locator('.entity-group[data-pinned="true"]')).toHaveCount(2)
    await expect(reloadedNav.locator('.entity-pin-divider')).toHaveCount(1)

    // 取消置顶两个实体后恢复创建顺序且分隔线消失
    menu = await openEntityMenu(page, '深度研究')
    await expect(menu.getByRole('menuitem', { name: '取消置顶', exact: true })).toBeVisible()
    await menu.getByRole('menuitem', { name: '取消置顶', exact: true }).click()
    await expect.poll(reloadedNames).toEqual(['常用翻译', 'AI 向导', '日常笔记', '代码审阅', '旅途随记', '灵感草稿', '深度研究'])

    menu = await openEntityMenu(page, '常用翻译')
    await menu.getByRole('menuitem', { name: '取消置顶', exact: true }).click()
    await expect.poll(reloadedNames).toEqual(['AI 向导', '日常笔记', '代码审阅', '旅途随记', '常用翻译', '灵感草稿', '深度研究'])
    await expect(reloadedNav.locator('.entity-group[data-pinned="true"]')).toHaveCount(0)
    await expect(reloadedNav.locator('.entity-pin-divider')).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
