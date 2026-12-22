import { _electron as electron, expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { captureWindow } from './fixtures/capture-window'
import { configureModel } from './fixtures/global-config'
import { openSession } from './fixtures/session-navigation'

test('后台绘图不阻塞聊天，重启后只取已有任务，原图按原始字节导出', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-drawing-jobs-'))
  const promptId = randomUUID(), failedId = randomUUID(), title = '后台绘图验收'
  let downloads = 0, ready = false, failSecond = false, original: Buffer
  const drafts: ((text: string) => void)[] = [], prompts: string[] = [], steps: number[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req.setEncoding('utf8')) body += chunk
    if (req.url === '/prompt') {
      prompts.push(JSON.parse(body).prompt['1'].inputs.text)
      steps.push(JSON.parse(body).prompt['1'].inputs.steps)
      res.end(JSON.stringify({ prompt_id: prompts.length === 1 ? promptId : prompts.length === 2 ? failedId : randomUUID() }))
    } else if (failSecond && req.url === `/history/${failedId}`) {
      res.end(JSON.stringify({ [failedId]: { status: { status_str: 'error' }, outputs: {} } }))
    } else if (req.url?.startsWith('/history/')) {
      const images = [{ type: 'output', filename: 'art.jpg', subfolder: '' }]
      res.end(JSON.stringify(ready && req.url === `/history/${promptId}` ? { [promptId]: { outputs: { '9': { images } } } } : {}))
    } else if (req.url?.startsWith('/view?')) {
      downloads++
      res.end(original)
    } else if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const reply = (content: string) => res.end(`data: ${JSON.stringify({ id: 'reply', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
      if (JSON.parse(body).model === 'scene-writer') drafts.push(reply)
      else reply('可以继续聊天')
    } else { res.writeHead(404); res.end() }
  })
  server.on('upgrade', (_req, socket) => socket.destroy())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试端口无效')
  const env = { ...process.env, CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  const launch = () => electron.launch({ args: [resolve('apps/desktop')], env: Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined)) })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    await expect(page.getByRole('navigation', { name: '实体和会话', exact: true })).toBeVisible()
    await page.waitForLoadState('load')
    original = Buffer.from(await app.evaluate(({ nativeImage }) => {
      const size = { width: 6144, height: 512 }
      return nativeImage.createFromBitmap(Buffer.alloc(size.width * size.height * 4, 255), size).toJPEG(96).toString('base64')
    }), 'base64')
    await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: 'test', authMode: 'none' }, maxTokens: 256, temperature: null })
    const sessionId = await page.evaluate(async ({ port, title }) => {
      const api = window.chatsupiChat
      const { global, modules } = await api.load(null)
      const presetId = crypto.randomUUID(), draftModelProfileId = crypto.randomUUID()
      const writer = { ...global.models.find(m => m.modelId === 'test')!, id: draftModelProfileId, name: '画面描述', modelId: 'scene-writer' }
      const workflow = JSON.stringify({ 1: { class_type: 'Test', inputs: { text: '%prompt%', steps: 10 } }, 9: { class_type: 'SaveImage', inputs: {} } })
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#302a41'; ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = '#df8765'
      for (let x = 0; x < canvas.width; x += 48) ctx.fillRect(x, 0, 14, canvas.height)
      const background = await window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
      await api.command({ type: 'global.save', config: { ...global, models: [...global.models, writer], appearance: { ...global.appearance, background, backgroundWash: 0.15, backgroundBlur: 0 }, chatPreferences: { ...global.chatPreferences, autoSessionTitle: false }, imagePresets: [
        { id: presetId, name: '本机画室', port, service: 'comfy', workflow, outputNode: '9', draftModelProfileId,
          controls: [{ nodeId: '1', field: 'steps', key: 'steps', kind: 'integer', label: '采样步数', min: 1, max: 60 }], params: { steps: 15 },
          variants: [{ name: '精绘', params: { steps: 32 } }] },
      ] } })
      const created = await api.command({ type: 'entity.create', name: '画师', presetId: null })
      if (created.kind !== 'entity') throw new Error('未创建实体')
      const entity = (await api.load(null)).entities.find(e => e.id === created.id)!
      const mod = modules.find(m => m.moduleId === 'illustration')!
      await api.command({ ...entity, type: 'entity.save', instances: [{ instanceId: crypto.randomUUID(), moduleId: mod.moduleId, name: mod.name, enabled: true,
        configVersion: mod.configVersion, config: { ...mod.defaultConfig, presetId, permanent: '水彩', params: { steps: 21 } } }], confirmedRemovedIds: [], confirmedSessionIds: [] })
      const result = await api.command({ type: 'session.create', title, entityId: created.id })
      if (result.kind !== 'session') throw new Error('未创建会话')
      await api.command({ type: 'message.insert', sessionId: result.id, version: (await api.load(result.id)).session!.version, role: 'assistant', text: '雪中车站' })
      return result.id
    }, { port: address.port, title })
    await page.reload()
    await expect(page.getByRole('navigation', { name: '实体和会话', exact: true })).toBeVisible()
    await openSession(page, title)
    const card = () => page.getByTestId('chat-message').filter({ hasText: '雪中车站' })
    const draw = async (scene = '雪景', override?: number) => {
      await card().getByRole('button', { name: '消息操作', exact: true }).press('Enter')
      await page.getByRole('button', { name: '画一张', exact: true }).click()
      if (override) {
        await page.getByText('本次绘图参数', { exact: true }).press('Enter')
        const field = page.getByRole('spinbutton', { name: '采样步数' })
        await expect(field).toHaveAttribute('placeholder', '跟随 · 21')
        await page.getByRole('button', { name: '精绘', exact: true }).press('Enter')
        await expect(field).toHaveValue('32')
        if (override !== 32) await field.fill(String(override))
        await expect(page.getByRole('dialog', { name: '画一张' })).toHaveCSS('opacity', '1')
        await captureWindow(app, test.info().outputPath(`drawing-options-${override}.png`))
      }
      if (scene) await page.getByRole('textbox', { name: '画面描述', exact: true }).fill(scene)
      else {
        await page.getByText('拟写设置与上下文', { exact: true }).press('Enter')
        await page.getByLabel('本次补充').fill('逆光')
      }
      await page.getByRole('button', { name: scene ? '生成插画' : '拟写并生成', exact: true }).click()
    }
    await draw('')
    await expect.poll(() => drafts.length).toBe(1)
    await expect(page.getByRole('dialog', { name: '画一张' })).not.toBeVisible()
    const drafting = card().getByRole('button', { name: /拟写画面描述.*秒/ })
    await expect(drafting).toBeVisible()
    await drafting.press('Enter')
    await expect(card().getByText('拟写模型：画面描述')).toBeVisible()
    await expect(card().getByText(/停止后不会提交绘图/)).toBeVisible()
    await captureWindow(app, test.info().outputPath('drafting-expanded.png'))
    await card().getByRole('button', { name: '停止拟写' }).press('Enter')
    await expect(card().getByRole('alert')).toContainText('未提交绘图')
    drafts[0]('已停止的描述')
    await card().getByRole('button', { name: '移除任务' }).click()
    await draw('')
    await expect.poll(() => drafts.length).toBe(2)
    drafts[1]('')
    await expect(card().getByRole('alert')).toContainText('未能拟写画面描述')
    await card().getByRole('button', { name: '移除任务' }).click()
    await draw('', 32)
    await expect.poll(() => drafts.length).toBe(3)
    await expect(drafting).toBeVisible()
    await page.getByRole('textbox', { name: '输入消息', exact: true }).fill('还在吗')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByTestId('chat-message').filter({ hasText: '可以继续聊天' })).toBeVisible()
    await expect(drafting).toBeVisible()
    expect(prompts).toEqual([])
    drafts[2]('落雪的站台')
    await expect.poll(() => prompts).toEqual(['水彩\n\n落雪的站台'])
    const progress = card().getByRole('button', { name: /绘图中.*秒/ })
    const stop = card().getByRole('button', { name: '停止等待', exact: true })
    const service = card().getByText(/本机 ComfyUI.*本机画室/)
    await expect(progress).toHaveAttribute('aria-expanded', 'false')
    await expect(progress).toHaveCSS('color-scheme', 'dark')
    await expect(progress).toHaveCSS('backdrop-filter', /^blur\(/)
    await expect(service).not.toBeVisible()
    await expect(stop).toBeVisible()
    await captureWindow(app, test.info().outputPath('drawing-collapsed.png'))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(420, 720))
    await page.setViewportSize({ width: 420, height: 720 })
    await progress.press('Enter')
    await expect(service).toBeVisible()
    await expect(card().getByText('等待工作流出图')).toBeVisible()
    const conversation = page.getByRole('region', { name: '当前会话' })
    expect(await conversation.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await captureWindow(app, test.info().outputPath('drawing-expanded-narrow.png'))
    await progress.press('Space')
    await expect(service).not.toBeVisible()
    await page.keyboard.press('Tab')
    await expect(stop).toBeFocused()
    await expect(stop).toHaveAccessibleDescription(/计费/)
    await stop.press('Enter')
    await expect(card().getByRole('alert')).toContainText('已停止等待')
    await expect(service).not.toBeVisible()
    await captureWindow(app, test.info().outputPath('drawing-interrupted-narrow.png'))
    await card().getByRole('button', { name: '继续取图' }).click()
    await progress.click()
    await expect(card().getByText('等待工作流出图')).toBeVisible()
    expect(prompts).toHaveLength(1)
    const media = await page.context().newCDPSession(page)
    await media.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
    await expect(progress).toHaveCSS('color-scheme', 'light')
    await expect(progress).toHaveCSS('backdrop-filter', 'none')
    await expect(stop).toHaveCSS('background-color', 'rgb(255, 254, 252)')
    await captureWindow(app, test.info().outputPath('drawing-light-no-background.png'))
    await draw('', 25)
    await expect.poll(() => drafts.length).toBe(4)
    await expect(drafting).toHaveCSS('color-scheme', 'light')
    await drafting.press('Space')
    await expect(card().getByText(/停止后不会提交绘图/)).toBeVisible()
    expect(await conversation.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await captureWindow(app, test.info().outputPath('drafting-narrow-light.png'))
    await media.detach()
    await page.getByRole('textbox', { name: '输入消息', exact: true }).fill('还要多久')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByTestId('chat-message').filter({ hasText: '可以继续聊天' })).toHaveCount(2)
    await app.close()
    ready = true
    app = await launch()
    page = await app.firstWindow()
    await expect(page.getByRole('navigation', { name: '实体和会话', exact: true })).toBeVisible()
    await openSession(page, title)
    const resume = card().getByRole('button', { name: '继续取图' })
    await expect(resume).toBeVisible()
    expect(downloads).toBe(0)
    await expect(card().getByRole('alert').filter({ hasText: '拟写已中断' })).toBeVisible()
    await card().getByRole('region', { name: '绘图任务' }).filter({ hasText: '拟写已中断' }).getByRole('button', { name: '移除任务' }).click()
    await resume.click()
    const thumb = card().getByRole('button', { name: '查看大图：本次对话生成的插画' })
    await expect(thumb).toBeVisible()
    expect(prompts).toHaveLength(1)
    expect(downloads).toBe(1)
    const details = card().getByRole('button', { name: /^手动绘图 · / })
    await details.press('Enter')
    await expect(card().locator('.picture-details-meta')).toContainText('steps：32')
    await details.press('Enter')
    expect(await page.evaluate(id => window.drawing.jobs(id), sessionId)).toEqual([])
    await expect.poll(() => thumb.getByRole('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(4096)
    const output = join(profile, '原图.jpg')
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, output)
    await thumb.click()
    await page.getByRole('button', { name: '保存原图…' }).click()
    await expect(page.getByRole('dialog').getByText('已保存')).toBeVisible()
    expect(await readFile(output)).toEqual(original)
    await page.keyboard.press('Escape')
    ready = false
    await draw()
    await draw()
    await expect(card().getByRole('button', { name: /绘图中.*秒/ })).toHaveCount(2)
    await draw()
    await card().getByRole('button', { name: '取消排队' }).click()
    await card().getByRole('button', { name: '移除任务' }).click()
    await expect.poll(() => page.evaluate(id => window.drawing.jobs(id), sessionId)).toHaveLength(2)
    expect(prompts).toEqual(['水彩\n\n落雪的站台', '水彩\n\n雪景', '水彩\n\n雪景'])
    expect(drafts).toHaveLength(4)
    expect(steps).toEqual([32, 21, 21])
    failSecond = true
    await expect(card().getByRole('alert')).toContainText('ComfyUI 工作流执行失败')
    await expect(card().getByRole('button', { name: '停止等待' })).toHaveCount(1)
    await captureWindow(app, test.info().outputPath('drawing-failed-and-running.png'))
    const remaining = await page.evaluate(async id => {
      const { session } = await window.chatsupiChat.load(id)
      await window.chatsupiChat.command({ type: 'message.delete', sessionId: id, version: session!.version, messageId: session!.messages[0].id })
      return (await window.chatsupiChat.load(id)).illustrations
    }, sessionId)
    expect(remaining).toEqual([])
    expect(await page.evaluate(id => window.drawing.jobs(id), sessionId)).toEqual([])
    expect(downloads).toBe(1)
  } finally {
    await app.close()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
