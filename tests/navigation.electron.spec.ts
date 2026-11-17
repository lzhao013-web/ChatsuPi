import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { captureWindow } from './fixtures/capture-window'

test('导航只滚动实体会话列表，顶部与底部固定，实体设置收进可键盘操作的菜单', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-navigation-'))
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
    delete env.ELECTRON_RUN_AS_NODE; delete env.CHATSUPI_ENABLE_PROBE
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
    await expect(firstGroup.getByRole('button', { name: '实体设置', exact: true })).toHaveCount(0)
    const list = navigation.locator('.navigation-list')
    const create = navigation.getByRole('button', { name: '新建实体', exact: true })
    const presets = navigation.getByRole('button', { name: '预设库', exact: true })
    const global = navigation.getByRole('button', { name: '全局设置', exact: true })
    const label = navigation.getByText('你的对话实体', { exact: true })
    for (const [width, height] of [[1280, 800], [480, 640]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height })
      await page.setViewportSize({ width, height })
      if (width < 760) await page.getByRole('button', { name: '打开导航', exact: true }).click()
      await expect(list).toBeVisible()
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
          expect(style).toEqual({ width: '10px', thumb: 'rgb(145, 140, 128)', radius: '999px', track: 'rgba(0, 0, 0, 0)', buttons: 'none' })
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
      const fixed = await Promise.all([create, presets, label, global].map(async (locator) => (await locator.boundingBox())!))
      const listBox = (await list.boundingBox())!
      expect(listBox.y).toBeGreaterThanOrEqual(fixed[2].y + fixed[2].height)
      expect(listBox.y + listBox.height).toBeLessThanOrEqual(fixed[3].y)
      await list.hover()
      await page.mouse.wheel(0, 1800)
      await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
      for (const [index, locator] of [create, presets, label, global].entries()) expect(await locator.boundingBox()).toEqual(fixed[index])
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
      const remove = menu.getByRole('menuitem', { name: '删除实体当前实体', exact: true })
      await expect(edit).toBeFocused()
      await edit.press('ArrowDown'); await expect(remove).toBeFocused()
      await remove.press('Home'); await expect(edit).toBeFocused()
      await edit.press('Escape'); await expect(menu).not.toBeVisible(); await expect(trigger).toBeFocused()
      await trigger.press('ArrowDown'); await expect(edit).toBeFocused(); await edit.press('Enter')
      const editor = page.getByRole('dialog', { name: '当前实体 · 实体设置', exact: true })
      await expect(editor).toBeVisible()
      expect(await editor.evaluate((element) => getComputedStyle(element, '::-webkit-scrollbar').width)).toBe('10px')
      await editor.getByRole('button', { name: '关闭编辑器', exact: true }).click()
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
      await expect(lastEditor.getByLabel('实体名称', { exact: true })).toHaveValue('对话对象 23')
      await lastEditor.getByRole('button', { name: '关闭编辑器', exact: true }).click()
    }
    await page.emulateMedia({ forcedColors: 'active' })
    expect(await list.evaluate((element) => getComputedStyle(element, '::-webkit-scrollbar').width)).toBe('auto')
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
