import { _electron as electron, expect, test, type ElectronApplication, type Locator } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { captureWindow } from './fixtures/capture-window'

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

test('会话工具保留图标与文字，窄窗口不溢出，支持键盘插入消息和查看历史', async () => {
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
      await window.chatsupiChat.command({ type: 'global.save', config })
      return { initialProfileId: model.id, initialModelId: model.modelId, longProfileId: long.id, longModelId: long.modelId }
    })
    await page.reload()
    await page.getByRole('button', { name: '创建第一个实体' }).click()
    await page.getByLabel('创建预设').selectOption('assistant')
    await page.getByLabel('实体名称').fill('旅行规划与行程整理助手')
    await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()

    await page.getByRole('button', { name: '新建会话', exact: true }).click()
    await expect(navigation.getByRole('button', { name: '对话 2', exact: true })).toBeVisible()
    await navigation.getByRole('button', { name: '对话 1', exact: true }).click()
    await expect(navigation.getByRole('button', { name: '对话 1', exact: true })).toHaveAttribute('aria-current', 'page')
    const header = page.locator('.chat-header')
    await expect(page.locator('.workspace-header')).toHaveCount(0)
    await expect(navigation.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
    await expect(navigation.locator('.navigation-footer').getByRole('button', { name: '全局设置', exact: true })).toBeVisible()
    await expect(navigation.locator('.session-link svg')).toHaveCount(0)
    const settings = header.getByRole('button', { name: '会话设置', exact: true })
    expect(await settings.count()).toBe(1)
    const modelStatus = header.locator('.chat-model')
    await expect(modelStatus).toHaveText(`模型：${models.initialModelId}`)
    await expect(modelStatus).toHaveAttribute('title', models.initialModelId)
    await expect(header).not.toContainText('新模型配置')
    await expect(header.getByRole('group', { name: '会话操作', exact: true }).getByRole('button')).toHaveCount(4)
    await expect(settings).toHaveAttribute('title', '会话设置')
    await expect(settings).toHaveAttribute('aria-haspopup', 'dialog')
    const insert = header.getByRole('button', { name: '插入消息', exact: true })
    const history = header.getByRole('button', { name: '历史请求', exact: true })
    const tools = header.getByRole('button', { name: '工具 · 0', exact: true })
    const context = header.getByRole('button', { name: '上下文', exact: true })
    await expect(navigation.getByRole('button', { name: /工具|上下文/ })).toHaveCount(0)
    for (const button of [insert, history, tools]) await expect(button).toHaveAttribute('aria-haspopup', 'dialog')
    await expect(context).toHaveAttribute('aria-expanded', 'false')
    for (const [width, height] of [[1280, 800], [800, 720], [480, 640]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height })
      await page.setViewportSize({ width, height })
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
      await expect(settings).toBeVisible()
      await expect(settings.locator('svg')).toBeVisible()
      const headerBox = (await header.boundingBox())!
      expect(headerBox.y).toBe(0)
      expect(headerBox.height).toBeLessThanOrEqual(width >= 1200 ? 56 : 104)
      const settingsBox = (await settings.boundingBox())!
      expect(settingsBox.width).toBeGreaterThanOrEqual(32)
      expect(settingsBox.x + settingsBox.width).toBeLessThanOrEqual(width)
      const headingBox = (await header.getByRole('heading', { level: 2 }).boundingBox())!
      expect(Math.abs(settingsBox.y + settingsBox.height / 2 - headingBox.y - headingBox.height / 2)).toBeLessThanOrEqual(1)
      for (const button of [insert, history, tools, context]) {
        await expect(button).toBeVisible()
        await expect(button.locator('svg')).toBeVisible()
        await expect(button.locator('span')).toBeVisible()
        await readable(button)
        const box = (await button.boundingBox())!
        expect(box.height).toBeGreaterThanOrEqual(width < 760 ? 32 : 36)
        expect(await button.locator('svg').evaluate((element) => element.getBoundingClientRect().width)).toBeLessThan(await button.locator('span').evaluate((element) => parseFloat(getComputedStyle(element).fontSize)))
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
        expect(await button.locator('span').evaluate((element) => element.getClientRects().length)).toBe(1)
      }
      const left = (await insert.boundingBox())!, right = (await history.boundingBox())!
      expect(left.y).toBe(right.y)
      expect(left.height).toBe(right.height)
      expect(left.x + left.width).toBeLessThan(right.x)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await captureWindow(app, test.info().outputPath(`chat-header-${width}.png`))
      await context.click()
      await expect(context).toHaveAttribute('aria-expanded', 'true')
      await expect(page.getByRole('complementary', { name: '会话上下文' })).toBeVisible()
      await readable(context)
      if (width === 1280) await captureWindow(app, test.info().outputPath('chat-header-context.png'))
      await page.getByRole('button', { name: '关闭上下文', exact: true }).click()
      await expect(context).toHaveAttribute('aria-expanded', 'false')
    }

    await page.keyboard.press('Tab')
    await settings.focus()
    await expect(settings).toHaveCSS('outline-style', 'solid')
    await settings.press('Enter')
    const sessionSettings = page.getByRole('dialog', { name: '会话设置', exact: true })
    await expect(sessionSettings.getByRole('combobox', { name: '使用模型', exact: true })).toHaveValue(models.initialProfileId)
    await expect(sessionSettings.getByRole('combobox', { name: '使用用户人设', exact: true })).toBeVisible()
    await expect(sessionSettings.getByLabel('本会话工作目录', { exact: true })).toBeVisible()
    await sessionSettings.getByRole('combobox', { name: '使用模型', exact: true }).selectOption(models.longProfileId)
    await sessionSettings.getByRole('button', { name: '保存会话设置', exact: true }).click()
    await expect(sessionSettings).toHaveCount(0)
    await expect(modelStatus).toHaveText(`模型：${models.longModelId}`)
    await expect(modelStatus).toHaveAttribute('title', models.longModelId)
    await expect(modelStatus).toHaveCSS('text-overflow', 'ellipsis')
    expect(await modelStatus.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await captureWindow(app, test.info().outputPath('chat-model-long-480.png'))

    await tools.click()
    const toolEditor = page.getByRole('dialog', { name: '会话工具与记录', exact: true })
    await expect(toolEditor).toBeVisible()
    await toolEditor.getByRole('button', { name: '关闭编辑器', exact: true }).click()
    const background = await history.evaluate((element) => getComputedStyle(element).backgroundColor)
    await history.hover()
    await expect(history).not.toHaveCSS('background-color', background)
    await readable(history)
    await page.mouse.down()
    await readable(history)
    await page.mouse.move(0, 0)
    await page.mouse.up()
    await page.keyboard.press('Tab')
    await insert.focus()
    await expect(insert).toHaveCSS('outline-style', 'solid')
    await expect(insert).toHaveCSS('outline-width', '2px')
    await insert.press('Enter')
    const editor = page.getByRole('dialog', { name: '手动插入消息', exact: true })
    await expect(editor).toBeVisible()
    await editor.getByLabel('消息正文').fill('周末安排一次轻松的近郊散步。')
    await editor.getByRole('button', { name: '保存消息', exact: true }).click()
    await expect(page.getByTestId('chat-message')).toContainText('周末安排一次轻松的近郊散步。')

    await history.click()
    const requests = page.getByRole('dialog', { name: '历史请求 · 只读', exact: true })
    await expect(requests).toBeVisible()
    await expect(requests).toContainText('尚无运行记录。')
    await requests.getByRole('button', { name: '关闭编辑器', exact: true }).click()
    await expect(requests).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
