import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { captureWindow } from './fixtures/capture-window'

let app: ElectronApplication, page: Page, profile: string

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-icon-'))
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
})
test.afterEach(async () => { await app.close(); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

test('导航和页面使用应用图标，窗口图标与欢迎插图均可解码', async () => {
  const image = page.getByRole('img', { name: 'ChatsuPi 图标', exact: true })
  await expect(image).toBeVisible()
  const markSize = { width: 36, height: 36 }
  expect(await image.boundingBox()).toMatchObject(markSize)
  expect((await page.locator('.navigation-header').boundingBox())!.height).toBe(56)
  expect(await image.evaluate((element: HTMLImageElement) => ({ loaded: element.complete, width: element.naturalWidth, height: element.naturalHeight }))).toEqual({ loaded: true, width: 256, height: 256 })
  await expect(image).toHaveAttribute('src', './app-icon.png')
  const welcome = page.getByRole('region', { name: '快速上手' }).locator('img[src="./guide-welcome.svg"]')
  await expect(welcome).toBeVisible()
  await welcome.evaluate((element: HTMLImageElement) => element.decode())
  await expect(page).toHaveTitle('ChatsuPi')
  expect(await page.locator('link[rel="icon"]').getAttribute('href')).toBe('./app-icon.png')
  const native = await app.evaluate(({ app, BrowserWindow, nativeImage }) => {
    const image = nativeImage.createFromPath(`${app.getAppPath()}/${app.isPackaged ? 'out/renderer' : 'src/renderer/public'}/app-icon.png`)
    const window = BrowserWindow.getAllWindows()[0]
    const bitmap = image.toBitmap()
    let goldPixels = 0, green = 0
    for (let offset = 0; offset < bitmap.length; offset += 4) {
      if (bitmap[offset + 2] > 180 && bitmap[offset] < 150 && bitmap[offset + 3] > 200) {
        goldPixels++; green += bitmap[offset + 1]
      }
    }
    return { empty: image.isEmpty(), size: image.getSize(), visible: window.isVisible(), focused: window.isFocused(), goldPixels, goldGreen: green / goldPixels }
  })
  expect(native.empty).toBe(false); expect(native.size).toEqual({ width: 256, height: 256 })
  expect(native.visible).toBe(false); expect(native.focused).toBe(false)
  expect(native.goldPixels).toBeGreaterThan(5000)
  expect(native.goldGreen).toBeGreaterThan(170)
  await captureWindow(app, test.info().outputPath('app-icon-welcome.png'))
  await page.setViewportSize({ width: 480, height: 760 })
  await expect(page.locator('.welcome-toolbar')).toBeVisible()
  expect(await image.boundingBox()).toMatchObject(markSize)
  expect((await page.locator('.welcome-toolbar').boundingBox())!.height).toBe(56)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('发布图标包含透明 PNG 和 Windows 多尺寸 ICO', async () => {
  const png = await readFile(resolve('apps/desktop/build/icon.png'))
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  expect([png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([1024, 1024, 6])
  const ico = await readFile(resolve('apps/desktop/build/icon.ico'))
  expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1])
  const sizes: number[] = []
  for (let index = 0; index < ico.readUInt16LE(4); index++) {
    const entry = 6 + index * 16, size = ico[entry] || 256
    expect(ico[entry + 1] || 256).toBe(size)
    expect(ico.readUInt32LE(entry + 8) + ico.readUInt32LE(entry + 12)).toBeLessThanOrEqual(ico.length)
    sizes.push(size)
  }
  expect(sizes).toEqual([16, 24, 32, 48, 64, 128, 256])
  const frames = await app.evaluate(({ nativeImage }, encoded) => {
    const ico = Buffer.from(encoded, 'base64')
    return Array.from({ length: ico.readUInt16LE(4) }, (_, index) => {
      const entry = 6 + index * 16
      const offset = ico.readUInt32LE(entry + 12), length = ico.readUInt32LE(entry + 8)
      const image = nativeImage.createFromBuffer(ico.subarray(offset, offset + length))
      return { empty: image.isEmpty(), size: image.getSize() }
    })
  }, ico.toString('base64'))
  expect(frames).toEqual(sizes.map((size) => ({ empty: false, size: { width: size, height: size } })))
})
