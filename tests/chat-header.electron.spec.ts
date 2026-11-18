import { _electron as electron, expect, test, type ElectronApplication, type Locator } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { captureWindow } from './fixtures/capture-window'
import { openEntitySettings } from './fixtures/entity-actions'

async function readable(button: Locator) {
  const contrast = await button.evaluate((element) => {
    const luminance = (color: string) => {
      const [r, g, b] = color.match(/\d+/g)!.map((value) => {
        const channel = Number(value) / 255
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4
      })
      return .2126 * r + .7152 * g + .0722 * b
    }
    const style = getComputedStyle(element)
    const layers: number[][] = []
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
      const channels = getComputedStyle(parent).backgroundColor.match(/[\d.]+/g)!.map(Number)
      layers.push(channels)
      if ((channels[3] ?? 1) === 1) break
    }
    const background = layers.reverse().reduce((base, color) => {
      const alpha = color[3] ?? 1
      return base.map((value, index) => Math.round(color[index] * alpha + value * (1 - alpha)))
    }, [250, 247, 242])
    const a = luminance(style.color), b = luminance(`rgb(${background.join(', ')})`)
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
  })
  expect(contrast).toBeGreaterThanOrEqual(4.5)
}

test('宽窄窗口均使用单行图标顶栏，会话设置和操作保持可用', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-header-'))
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
    delete env.ELECTRON_RUN_AS_NODE; delete env.CHATSUPI_ENABLE_PROBE
    const executablePath = process.env.CHATSUPI_PACKAGED_EXE
    app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
    const navigation = page.getByRole('navigation', { name: '实体和会话' })
    expect(await navigation.getByRole('button', { name: '全局搜索服务', exact: true }).count()).toBe(0)
    await expect(navigation.getByRole('button', { name: '全局设置', exact: true })).toBeVisible()
    await expect(page.locator('.chat-header')).toHaveCount(0)
    const models = await page.evaluate(async () => {
      const { global: config } = await window.chatsupiChat.load(null)
      const model = config.models.find((item) => item.id === config.defaultModelProfileId)!
      model.name = '新模型配置'
      const long = { ...model, id: crypto.randomUUID(), name: '长名称模型配置', modelId: 'organisation/assistant-model-with-a-long-deployment-name-and-version-2026-11-16' }
      config.models.push(long)
      const firstPersona = { id: crypto.randomUUID(), name: '阿遥', description: '一起旅行' }
      const secondPersona = { id: crypto.randomUUID(), name: '林间旅人', description: '喜欢散步' }
      config.personas.push(firstPersona, secondPersona)
      config.defaultUserPersonaId = firstPersona.id
      await window.chatsupiChat.command({ type: 'global.save', config })
      return { initialProfileId: model.id, initialModelId: model.modelId, longProfileId: long.id, longModelId: long.modelId, firstPersonaId: firstPersona.id, secondPersonaId: secondPersona.id }
    })
    await page.reload()
    await page.getByRole('button', { name: '创建第一个实体' }).click()
    await page.getByLabel('创建预设').selectOption('assistant')
    await page.getByLabel('实体名称').fill('旅行规划与行程整理助手')
    await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()

    const entityGroup = navigation.locator('.entity-group').filter({ has: page.getByRole('button', { name: '旅行规划与行程整理助手', exact: true }) })
    await expect(entityGroup.getByRole('button', { name: '实体设置', exact: true })).toHaveCount(0)
    await expect(entityGroup.getByRole('button', { name: /^实体操作：/ })).toHaveCount(1)
    await expect(navigation.getByRole('button', { name: '预设库', exact: true })).toBeVisible()
    await expect(navigation.locator('.navigation-entity-actions')).toHaveCount(0)
    await entityGroup.getByRole('button', { name: '新建会话', exact: true }).click()
    await expect(navigation.getByRole('button', { name: '对话 2', exact: true })).toBeVisible()
    await navigation.getByRole('button', { name: '对话 1', exact: true }).click()
    await expect(navigation.getByRole('button', { name: '对话 1', exact: true })).toHaveAttribute('aria-current', 'page')
    const header = page.locator('.chat-header')
    await expect(page.locator('.workspace-header')).toHaveCount(0)
    await expect(navigation.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
    await expect(navigation.locator('.navigation-footer').getByRole('button', { name: '全局设置', exact: true })).toBeVisible()
    await expect(navigation.locator('.session-link svg')).toHaveCount(0)
    const avatarStyle = await entityGroup.locator('.avatar').evaluate((element) => {
      const { backgroundColor, color, fontFamily } = getComputedStyle(element)
      return { backgroundColor, color, fontFamily }
    })
    const headerAvatar = header.locator('.header-avatar')
    await expect(headerAvatar).toHaveCSS('background-color', avatarStyle.backgroundColor)
    await expect(headerAvatar).toHaveCSS('color', avatarStyle.color)
    await expect(headerAvatar).toHaveCSS('font-family', avatarStyle.fontFamily)
    const titleFont = await header.getByRole('heading').evaluate((element) => getComputedStyle(element).fontFamily)
    expect(avatarStyle.fontFamily).not.toBe(titleFont)
    await expect(header.getByText('旅行规划与行程整理助手', { exact: true })).toHaveCSS('font-family', titleFont)
    await expect(entityGroup.getByText('旅行规划与行程整理助手', { exact: true })).toHaveCSS('font-family', titleFont)
    const operations = header.getByRole('group', { name: '会话操作', exact: true })
    const settings = header.getByRole('button', { name: '会话设置', exact: true })
    await expect(header.getByRole('button', { name: '切换模型', exact: true, includeHidden: true })).toHaveCount(0)
    await expect(header.getByRole('combobox', { includeHidden: true })).toHaveCount(0)
    await expect(header.getByRole('button', { name: '编辑本会话工作目录', exact: true, includeHidden: true })).toHaveCount(0)
    await expect(header).not.toContainText('本会话')
    await expect(operations.getByRole('button')).toHaveCount(3)
    await expect(header.getByRole('button', { name: /工具/ })).toHaveCount(0)
    await settings.click()
    const directoryEditor = page.getByRole('dialog', { name: '会话设置', exact: true })
    await expect(directoryEditor.getByRole('combobox', { name: '使用模型', exact: true })).toHaveValue(models.initialProfileId)
    await expect(directoryEditor.getByRole('combobox', { name: '使用用户人设', exact: true })).toHaveValue(models.firstPersonaId)
    await directoryEditor.getByRole('combobox', { name: '使用用户人设', exact: true }).selectOption(models.secondPersonaId)
    await directoryEditor.getByLabel('本会话工作目录', { exact: true }).fill(profile)
    await directoryEditor.getByRole('button', { name: '保存会话设置', exact: true }).click()
    await expect(directoryEditor).toHaveCount(0)
    const catalog = await page.evaluate(() => window.chatsupiChat.load(null))
    const firstSession = catalog.sessions.find((session) => session.title === '对话 1')!
    const saved = await page.evaluate((id) => window.chatsupiChat.load(id), firstSession.id)
    expect(saved.session!.settings.userPersonaId).toBe(models.secondPersonaId)
    expect(saved.session!.settings.workspaceDirectory).toBe(profile)
    expect(saved.session!.settings.modelProfileId).toBe(models.initialProfileId)
    expect(saved.global.defaultUserPersonaId).toBe(models.firstPersonaId)
    await navigation.getByRole('button', { name: '对话 2', exact: true }).click()
    await settings.click()
    await expect(directoryEditor.getByRole('combobox', { name: '使用用户人设', exact: true })).toHaveValue(models.firstPersonaId)
    await expect(directoryEditor.getByLabel('本会话工作目录', { exact: true })).toHaveValue('')
    await directoryEditor.getByRole('button', { name: '取消', exact: true }).click()
    await navigation.getByRole('button', { name: '对话 1', exact: true }).click()
    await settings.click()
    await expect(directoryEditor.getByRole('combobox', { name: '使用用户人设', exact: true })).toHaveValue(models.secondPersonaId)
    await expect(directoryEditor.getByLabel('本会话工作目录', { exact: true })).toHaveValue(profile)
    await directoryEditor.getByRole('button', { name: '取消', exact: true }).click()
    await openEntitySettings(page, '旅行规划与行程整理助手')
    await page.getByRole('button', { name: '添加文件工具', exact: true }).click()
    const fileModule = page.getByTestId('module-instance').filter({ has: page.getByRole('button', { name: '配置文件工具', exact: true }) })
    await fileModule.getByLabel('默认启用', { exact: true }).uncheck()
    await page.getByRole('button', { name: '保存实体', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await settings.count()).toBe(1)
    await expect(header).not.toContainText(models.initialModelId)
    await expect(operations.getByRole('button')).toHaveCount(3)
    await expect(settings).toHaveAttribute('aria-haspopup', 'dialog')
    const context = operations.getByRole('button', { name: '上下文', exact: true })
    const more = operations.getByRole('button', { name: '更多会话操作', exact: true })
    const menu = operations.getByRole('group', { name: '更多会话操作', exact: true })
    const insert = menu.getByRole('button', { name: '手动插入消息', exact: true })
    const history = menu.getByRole('button', { name: '历史请求', exact: true })
    const contextPanel = page.getByRole('complementary', { name: '会话上下文' })
    const tools = contextPanel.getByRole('button', { name: '工具与授权', exact: true })
    await expect(navigation.getByRole('button', { name: /工具|上下文/ })).toHaveCount(0)
    await expect(context).toHaveAttribute('aria-expanded', 'false')
    const iconButtons = [[settings, '会话设置'], [context, '上下文'], [more, '更多会话操作']] as const
    for (const [width, height] of [[1600, 1000], [1280, 800], [800, 720], [480, 640]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height })
      await page.setViewportSize({ width, height })
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
      const headerBox = (await header.boundingBox())!
      expect(headerBox.y).toBe(0)
      expect(headerBox.height).toBeLessThanOrEqual(56)
      expect(headerBox.x + headerBox.width).toBeCloseTo(width, 0)
      const titleStart = (await header.locator('.chat-title-group').boundingBox())!.x
      expect(titleStart - headerBox.x).toBeCloseTo(width >= 1200 ? 32 : width >= 760 ? 20 : 12, 0)
      const heading = header.getByRole('heading', { name: '对话 1', exact: true })
      const headingBox = (await heading.boundingBox())!
      expect(await heading.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
      let previousRight = headingBox.x + headingBox.width
      for (const [button, label] of iconButtons) {
        await expect(button).toBeVisible()
        await expect(button.locator('svg')).toBeVisible()
        await expect(button).toHaveText('')
        await expect(button).toHaveAttribute('title', label)
        await readable(button)
        const box = (await button.boundingBox())!
        expect(Math.abs(box.y + box.height / 2 - headingBox.y - headingBox.height / 2)).toBeLessThanOrEqual(1)
        expect(box.width).toBeGreaterThanOrEqual(36)
        expect(box.height).toBeGreaterThanOrEqual(36)
        expect(box.x).toBeGreaterThanOrEqual(previousRight)
        previousRight = box.x + box.width
      }
      expect(previousRight).toBeLessThanOrEqual(width)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await captureWindow(app, test.info().outputPath(`chat-header-${width}.png`))
      const collapsedBackground = await context.evaluate((element) => getComputedStyle(element).backgroundColor)
      await context.click()
      await page.mouse.move(0, 0)
      await expect(context).toHaveAttribute('aria-expanded', 'true')
      await expect(context).not.toHaveCSS('background-color', collapsedBackground)
      await expect(contextPanel).toBeVisible()
      expect((await contextPanel.boundingBox())!.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
      expect((await header.boundingBox())!.width).toBe(headerBox.width)
      await readable(context)
      if (width === 1280) {
        await page.keyboard.press('Shift+Tab')
        await expect(settings).toBeFocused()
        await expect(settings).toHaveCSS('outline-style', 'solid')
        await captureWindow(app, test.info().outputPath('chat-header-context.png'))
      }
      await page.getByRole('button', { name: '关闭上下文', exact: true }).click()
      await expect(context).toHaveAttribute('aria-expanded', 'false')
      await expect(context).toBeFocused()
    }

    await page.keyboard.press('Tab')
    await settings.focus()
    await expect(settings).toBeFocused()
    await expect(settings).toHaveCSS('outline-style', 'solid')
    await settings.press('Enter')
    const sessionSettings = page.getByRole('dialog', { name: '会话设置', exact: true })
    await expect(sessionSettings.getByRole('combobox', { name: '使用模型', exact: true })).toHaveValue(models.initialProfileId)
    await expect(sessionSettings.getByRole('combobox', { name: '使用用户人设', exact: true })).toBeVisible()
    await expect(sessionSettings.getByLabel('本会话工作目录', { exact: true })).toBeVisible()
    await sessionSettings.getByRole('combobox', { name: '使用模型', exact: true }).selectOption(models.longProfileId)
    await sessionSettings.getByRole('button', { name: '保存会话设置', exact: true }).click()
    await expect(sessionSettings).toHaveCount(0)
    expect((await page.evaluate((id) => window.chatsupiChat.load(id), firstSession.id)).session!.settings.modelProfileId).toBe(models.longProfileId)
    await expect(header).not.toContainText(models.longModelId)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await settings.click()
    await expect(sessionSettings.getByRole('combobox', { name: '使用模型', exact: true })).toHaveValue(models.longProfileId)
    expect(await sessionSettings.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await captureWindow(app, test.info().outputPath('session-settings-long-model-480.png'))
    await sessionSettings.getByRole('button', { name: '取消', exact: true }).click()

    await context.click()
    await tools.click()
    const toolEditor = page.getByRole('dialog', { name: '会话工具与记录', exact: true })
    await expect(toolEditor).toBeVisible()
    await expect(toolEditor.getByRole('button', { name: '撤销会话全部授权并停止', exact: true })).toBeVisible()
    await expect(toolEditor.getByRole('button', { name: '纳入当前会话', exact: true })).toBeVisible()
    await toolEditor.getByRole('button', { name: '纳入当前会话', exact: true }).click()
    await expect(toolEditor.getByRole('combobox', { name: '本会话参与状态', exact: true })).toHaveValue('default')
    await expect(toolEditor).toContainText('跟随实体默认（停用）')
    await toolEditor.getByRole('button', { name: '关闭编辑器', exact: true }).click()
    await expect(tools).toBeFocused()
    await page.getByRole('button', { name: '关闭上下文', exact: true }).click()
    await page.keyboard.press('Tab')
    await expect(more).toBeFocused()
    await more.press('Enter')
    await expect(insert).toBeFocused()
    await expect(insert).toHaveCSS('outline-style', 'solid')
    await expect(insert).toHaveAttribute('aria-haspopup', 'dialog')
    await expect(history).toHaveAttribute('aria-haspopup', 'dialog')
    await page.keyboard.press('Tab')
    await expect(history).toBeFocused()
    const menuBox = (await menu.boundingBox())!
    expect(menuBox.x).toBeGreaterThanOrEqual(0)
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(480)
    expect(menuBox.y).toBeGreaterThan((await more.boundingBox())!.y)
    await captureWindow(app, test.info().outputPath('chat-header-more-480.png'))
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(more).toBeFocused()
    await more.press('Enter')
    await expect(insert).toBeFocused()
    await insert.press('Enter')
    const editor = page.getByRole('dialog', { name: '手动插入消息', exact: true })
    await expect(editor).toBeVisible()
    await editor.getByLabel('消息正文').fill('周末安排一次轻松的近郊散步。')
    await editor.getByRole('button', { name: '保存消息', exact: true }).click()
    await expect(page.getByTestId('chat-message')).toContainText('周末安排一次轻松的近郊散步。')

    await expect(menu).toBeHidden()
    await expect(more).toBeFocused()
    await more.click()
    await history.click()
    const requests = page.getByRole('dialog', { name: '历史请求 · 只读', exact: true })
    await expect(requests).toBeVisible()
    await expect(requests).toContainText('尚无运行记录。')
    await requests.getByRole('button', { name: '关闭编辑器', exact: true }).click()
    await expect(requests).toHaveCount(0)

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 1000))
    await page.setViewportSize({ width: 1600, height: 1000 })
    const independent = await page.evaluate(() => window.chatsupiChat.command({ type: 'entity.create', name: '独立实体', presetId: null }))
    if (independent.kind !== 'entity') throw new Error('未创建独立实体')
    await page.reload()
    await navigation.getByRole('button', { name: '独立实体', exact: true }).click()
    await expect(header).toHaveCount(0)
    await expect(navigation.getByRole('button', { name: '实体设置', exact: true })).toHaveCount(0)
    await openEntitySettings(page, '独立实体')
    const entityEditor = page.getByRole('dialog', { name: '独立实体 · 实体设置', exact: true })
    await expect(entityEditor.getByRole('region', { name: '名称与外观', exact: true })).toBeVisible()
    await expect(entityEditor.getByRole('region', { name: '模块装配', exact: true })).toBeVisible()
    await captureWindow(app, test.info().outputPath('entity-settings-scope.png'))
    await entityEditor.getByLabel('实体名称', { exact: true }).fill('独立实体（已编辑）')
    await entityEditor.getByRole('button', { name: '保存实体', exact: true }).click()
    await expect(entityEditor).toHaveCount(0)
    await navigation.getByRole('button', { name: '新建会话', exact: true }).click()
    const finalState = await page.evaluate(() => window.chatsupiChat.load(null))
    expect(finalState.entities.find((entity) => entity.id === independent.id)!.name).toBe('独立实体（已编辑）')
    expect(finalState.entities.find((entity) => entity.id === saved.session!.entityId)!.name).toBe('旅行规划与行程整理助手')
    expect(finalState.sessions.filter((session) => session.entityId === independent.id)).toHaveLength(1)
    await expect(header).toContainText('独立实体（已编辑）')
    await context.click()
    await expect(contextPanel).toBeVisible()
    await expect(tools).toHaveCount(0)
    await contextPanel.getByRole('button', { name: '关闭上下文', exact: true }).click()
    await navigation.getByRole('button', { name: '旅行规划与行程整理助手', exact: true }).click()
    await openEntitySettings(page, '旅行规划与行程整理助手')
    await fileModule.getByRole('button', { name: '移除实例', exact: true }).click()
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: '保存实体', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await context.click()
    await expect(tools).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
