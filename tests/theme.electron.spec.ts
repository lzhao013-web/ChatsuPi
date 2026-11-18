import { _electron as electron, expect, test, type ElectronApplication, type Locator } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    expect(color).toMatch(/^rgb\(\d+, \d+, \d+\)$/)
    const [r, g, b] = color.match(/\d+/g)!.map((value) => {
      const channel = Number(value) / 255
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4
    })
    return .2126 * r + .7152 * g + .0722 * b
  }
  const a = luminance(foreground), b = luminance(background)
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
}

async function readable(text: Locator, surface: Locator, pseudo: string | null = null) {
  const foreground = await text.evaluate((element, pseudo) => getComputedStyle(element, pseudo).color, pseudo)
  const background = await surface.evaluate((element) => getComputedStyle(element).backgroundColor)
  expect(contrastRatio(foreground, background), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5)
}

async function glassSurface(surface: Locator) {
  await expect(surface).toHaveCSS('backdrop-filter', 'blur(18px) saturate(1.08)')
  await expect(surface).toHaveCSS('opacity', '1')
  const alpha = await surface.evaluate((element) => Number(getComputedStyle(element).backgroundColor.match(/[\d.]+/g)![3]))
  expect(alpha).toBeGreaterThanOrEqual(.45)
  expect(alpha).toBeLessThanOrEqual(.65)
}

async function readableGlass(text: Locator, surface: Locator, minimum = 4.5) {
  const foreground = await text.evaluate((element) => getComputedStyle(element).color)
  const [r, g, b, alpha] = await surface.evaluate((element) => getComputedStyle(element).backgroundColor.match(/[\d.]+/g)!.map(Number))
  // 使用较深暖色和条纹背景端点，检查辅助文字的对比度。
  for (const backdrop of [[205, 165, 119], [255, 248, 236], [216, 163, 101], [200, 178, 154]]) {
    const blended = [r, g, b].map((value, index) => Math.round(value * alpha + backdrop[index] * (1 - alpha)))
    const background = `rgb(${blended.join(', ')})`
    expect(contrastRatio(foreground, background), `${foreground} on ${background}`).toBeGreaterThanOrEqual(minimum)
  }
}

test('奶油金与炭灰主题与局部毛玻璃在三种窗口下可读，减少透明效果时使用实色面板', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-theme-'))
  const reply = '# 阅读与创作\n\n聊天与上下文使用同一套配色。\n\n> 保持清楚、耐看的阅读区。\n\n用 `context` 管理资料。'
  const server = createServer(async (request, response) => {
    for await (const chunk of request) void chunk
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`data: ${JSON.stringify({ id: 'theme', object: 'chat.completion.chunk', model: 'test-model', choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
  let app: ElectronApplication | undefined
  try {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('测试地址不可用')
    const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1', CHATSUPI_ENABLE_PROBE: '1' }
    delete env.ELECTRON_RUN_AS_NODE
    const executablePath = process.env.CHATSUPI_PACKAGED_EXE
    app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(251, 248, 241)')
    expect((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor())).toLowerCase()).toBe('#fbf8f1')
    await readable(page.getByRole('button', { name: '创建第一个实体' }), page.getByRole('button', { name: '创建第一个实体' }))
    await captureWindow(app, test.info().outputPath('warm-welcome.png'))

    await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
    await page.reload()
    await page.getByRole('button', { name: '创建第一个实体' }).click()
    await page.getByLabel('创建预设').selectOption('assistant')
    await page.getByLabel('实体名称').fill('奶油金助手')
    await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()
    await page.getByLabel('输入消息').fill('请帮我整理[配色说明](https://example.com/palette)。')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByTestId('chat-message')).toHaveCount(2)
    await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeEnabled()
    const user = page.locator('.from-user'), assistant = page.locator('.from-assistant')
    const userSurface = user.getByTestId('user-message-bubble')
    await expect(user).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(userSurface).toHaveCSS('background-color', 'rgb(250, 239, 212)')
    await expect(assistant).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(assistant).toHaveCSS('border-width', '0px')
    for (const message of [user, assistant]) {
      if (message === assistant) await readableGlass(message.locator('.markdown-body'), page.locator('.chat-panel'))
      else await readable(message.locator('.markdown-body'), userSurface)
      await message.hover()
      await expect(message.getByTestId('message-info')).toHaveCSS('opacity', '1')
      await readable(message.getByRole('button', { name: '编辑', exact: true }), message.locator('.message-actions'))
      await readableGlass(message.locator('.message-time'), page.locator('.chat-panel'))
      await expect(message.locator('.message-meta')).toHaveCount(0)
      const visibility = message.getByRole('button', { name: '参与上下文', exact: true })
      await visibility.click()
      await expect(message.locator('.message-meta')).toHaveText('已排除')
      await readable(message.locator('.message-meta'), message === user ? userSurface : message)
      await visibility.click()
      await expect(message.locator('.message-meta')).toHaveCount(0)
    }
    await readable(user.getByRole('link', { name: '配色说明' }), userSurface)
    const primary = page.getByRole('button', { name: '生成回复', exact: true })
    await expect(primary).toHaveCSS('background-color', 'rgb(240, 184, 73)')
    await expect(primary).toHaveCSS('color', 'rgb(47, 38, 29)')
    await readable(primary, primary)
    await primary.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(primary).toBeFocused()
    await expect(primary).toHaveCSS('outline-color', 'rgb(89, 76, 63)')
    await expect(primary).toHaveCSS('outline-style', 'solid')
    const secondary = page.getByRole('button', { name: '预设库', exact: true })
    await readableGlass(secondary, page.getByRole('navigation'))
    const composer = page.getByLabel('输入消息')
    const selectedRows: [Locator, Locator][] = [
      [page.getByRole('button', { name: '奶油金助手', exact: true }), page.getByRole('button', { name: '实体操作：奶油金助手', exact: true })],
      [page.getByRole('button', { name: '对话 1', exact: true }), page.getByRole('button', { name: '删除会话对话 1', exact: true })],
    ]
    for (const [label, action] of selectedRows) {
      const row = label.locator('..')
      const entityRow = await row.evaluate((element) => element.classList.contains('entity-row'))
      const rowBackground = entityRow ? 'rgba(0, 0, 0, 0)' : 'rgb(251, 242, 218)'
      await composer.focus()
      await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).hover()
      await expect(action).toHaveCSS('opacity', entityRow ? '1' : '0')
      await expect(action).toHaveCSS('pointer-events', entityRow ? 'auto' : 'none')
      await expect(row).toHaveCSS('background-color', rowBackground)
      await expect(label).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      await label.hover()
      await expect(row).toHaveCSS('background-color', rowBackground)
      await expect(action).toHaveCSS('opacity', '1')
      await expect(action).toHaveCSS('pointer-events', 'auto')
      await expect(action).toHaveCSS('color', entityRow ? 'rgb(90, 79, 67)' : 'rgb(128, 115, 100)')
      await expect(action).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      if (entityRow) await readableGlass(label, page.getByRole('navigation'))
      else await readable(label, row)
      const iconColor = await action.evaluate((element) => getComputedStyle(element).color)
      if (entityRow) await readableGlass(action, page.getByRole('navigation'), 3)
      else expect(contrastRatio(iconColor, rowBackground)).toBeGreaterThanOrEqual(3)
      await action.hover()
      await expect(action).toHaveCSS('color', entityRow ? 'rgb(89, 76, 63)' : 'rgb(160, 53, 46)')
      await expect(action).toHaveCSS('background-color', entityRow ? 'rgb(251, 242, 218)' : 'rgb(255, 241, 237)')
      await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).hover()
      await expect(action).toHaveCSS('opacity', entityRow ? '1' : '0')
      await expect(action).toHaveCSS('pointer-events', entityRow ? 'auto' : 'none')
      await label.focus()
      await page.keyboard.press('Tab')
      await expect(row.getByRole('button', { name: entityRow ? '新建会话' : '重命名会话对话 1', exact: true })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(action).toBeFocused()
      await expect(action).toHaveCSS('opacity', '1')
      await expect(action).toHaveCSS('outline-color', entityRow ? 'rgb(89, 76, 63)' : 'rgb(160, 53, 46)')
      await expect(action).toHaveCSS('outline-style', 'solid')
      if (entityRow) {
        await action.press('Enter')
        const menu = page.getByRole('menu', { name: '「奶油金助手」的实体操作', exact: true })
        await readable(menu.getByRole('menuitem', { name: '实体设置', exact: true }), menu)
        await readable(menu.getByRole('menuitem', { name: '删除实体奶油金助手', exact: true }), menu)
        await page.keyboard.press('Escape')
        await expect(menu).not.toBeVisible()
        await expect(action).toBeFocused()
      } else await expect(action).toHaveCSS('color', 'rgb(160, 53, 46)')
      await composer.focus()
      await expect(action).toHaveCSS('opacity', entityRow ? '1' : '0')
      await expect(action).toHaveCSS('pointer-events', entityRow ? 'auto' : 'none')
    }
    const shell = page.locator('.composer-shell')
    await readable(composer, shell, '::placeholder')
    await expect(composer).toHaveCSS('border-width', '0px')
    await expect(composer).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    const inputColors = await shell.evaluate((element) => {
      const style = getComputedStyle(element)
      return { border: style.borderTopColor, background: style.backgroundColor }
    })
    expect(contrastRatio(inputColors.border, inputColors.background)).toBeGreaterThanOrEqual(3)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800))
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThanOrEqual(1200)
    const navigation = page.getByRole('navigation')
    const context = page.getByRole('complementary', { name: '会话上下文' })
    await glassSurface(navigation)
    const decoration = await page.locator('.workspace').evaluate((element) => {
      const style = getComputedStyle(element, '::before')
      return { pointerEvents: style.pointerEvents, position: style.position, animation: style.animationName }
    })
    expect(decoration).toEqual({ pointerEvents: 'none', position: 'absolute', animation: 'none' })
    await expect(assistant).toHaveCSS('backdrop-filter', 'none')
    await expect(composer).toHaveCSS('backdrop-filter', 'none')
    await captureWindow(app, test.info().outputPath('glass-chat-1280.png'))
    await page.getByRole('button', { name: '上下文', exact: true }).click()
    await expect(context).toBeVisible()
    await glassSurface(context)
    await captureWindow(app, test.info().outputPath('warm-workspace.png'))
    const solid = await page.addStyleTag({ content: '.navigation-panel, .context-panel { background: var(--surface) !important; backdrop-filter: none !important; }' })
    await captureWindow(app, test.info().outputPath('glass-solid-comparison.png'))
    await solid.evaluate((element) => { element.parentNode!.removeChild(element) })

    const pattern = await page.addStyleTag({ content: '.workspace::before { background: repeating-linear-gradient(120deg, #cda577 0 18px, #fff8ec 18px 36px); }' })
    await readableGlass(navigation.getByRole('button', { name: '全局设置', exact: true }), navigation)
    await readableGlass(navigation.getByText('你的对话实体', { exact: true }), navigation)
    await readableGlass(context.locator('.hint').first(), context)
    await captureWindow(app, test.info().outputPath('glass-pattern-1280.png'))
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches)).toBe(true)
    for (const surface of [navigation, context, page.locator('.chat-header'), shell]) {
      await expect(surface).toHaveCSS('backdrop-filter', 'none')
      await expect(surface).toHaveCSS('background-color', 'rgb(255, 253, 249)')
    }
    await captureWindow(app, test.info().outputPath('glass-reduced-transparency.png'))
    await cdp.send('Emulation.setEmulatedMedia', { features: [] })
    await cdp.detach()
    await pattern.evaluate((element) => { element.parentNode!.removeChild(element) })
    await glassSurface(context)
    await page.getByRole('button', { name: '关闭上下文' }).click()

    await user.hover()
    await user.getByRole('button', { name: '编辑', exact: true }).click()
    const editor = page.getByRole('dialog', { name: '编辑消息', exact: true })
    await page.getByLabel('请求用途').selectOption('system')
    const warning = editor.locator('.warning-box')
    await expect(warning).toBeVisible()
    await readable(warning, warning)
    const input = editor.getByLabel('消息正文')
    await input.focus()
    await expect(input).toHaveCSS('outline-color', 'rgb(89, 76, 63)')
    await expect(input).toHaveCSS('outline-style', 'solid')
    await readable(input, input)
    await readable(editor.locator('.hint'), editor)
    await captureWindow(app, test.info().outputPath('warm-editor.png'))
    await page.getByLabel('请求用途').selectOption('user')
    await editor.getByRole('button', { name: '取消', exact: true }).click()

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 720))
    await page.setViewportSize({ width: 800, height: 720 })
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(800)
    await page.getByRole('button', { name: '上下文', exact: true }).click()
    await expect(context).toHaveCSS('position', 'absolute')
    await expect(context).toHaveCSS('backdrop-filter', 'none')
    await expect(context).toHaveCSS('background-color', 'rgb(255, 253, 247)')
    await glassSurface(navigation)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await captureWindow(app, test.info().outputPath('glass-context-800.png'))
    await page.getByRole('button', { name: '关闭上下文' }).click()

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
    await page.setViewportSize({ width: 480, height: 640 })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(480)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.getByRole('button', { name: '打开导航', exact: true }).click()
    await expect(navigation).toHaveCSS('backdrop-filter', 'none')
    await expect(navigation).toHaveCSS('background-color', 'rgb(255, 253, 247)')
    await captureWindow(app, test.info().outputPath('warm-navigation-480.png'))
    await page.getByRole('navigation').getByRole('button', { name: '对话 1', exact: true }).hover()
    await expect(page.getByRole('button', { name: '删除会话对话 1', exact: true })).toHaveCSS('opacity', '1')
    await captureWindow(app, test.info().outputPath('navigation-hover-480.png'))
    await page.getByRole('navigation').getByRole('button', { name: '对话 1', exact: true }).click()
    await page.getByRole('button', { name: '上下文', exact: true }).click()
    await expect(context).toHaveCSS('backdrop-filter', 'none')
    await expect(context).toHaveCSS('background-color', 'rgb(255, 253, 247)')
    await captureWindow(app, test.info().outputPath('warm-context-480.png'))
    await page.getByRole('button', { name: '关闭上下文' }).click()

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 840))
    await page.setViewportSize({ width: 1280, height: 840 })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1200)
    await page.getByRole('button', { name: '技术验证台', exact: true }).click()
    await expect(page.getByRole('heading', { name: '技术验证台', exact: true })).toBeVisible()
    const notice = page.getByText('每次点击仅请求一次响应', { exact: false })
    await expect(notice).toHaveCSS('background-color', 'rgb(251, 242, 218)')
    await readable(notice, notice)
    const save = page.getByRole('button', { name: '保存设置', exact: true })
    await readable(save, save)
    await expect(page.getByRole('checkbox', { name: '启用系统指令', exact: true })).toHaveCSS('accent-color', 'rgb(89, 76, 63)')
    await captureWindow(app, test.info().outputPath('warm-probe.png'))
  } finally {
    await app?.close()
    server.closeAllConnections()
    await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()))
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
