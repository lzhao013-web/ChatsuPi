import { expect, type ElectronApplication } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

export async function captureWindow(app: ElectronApplication, path: string): Promise<void> {
  const capture = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const image = await window.webContents.capturePage(undefined, { stayHidden: true })
    return { png: image.toPNG().toString('base64'), empty: image.isEmpty(), visible: window.isVisible(), focused: window.isFocused() }
  })
  expect(capture.empty).toBe(false)
  if (process.env.CHATSUPI_TEST_BACKGROUND === '1') {
    expect(capture.visible).toBe(false)
    expect(capture.focused).toBe(false)
  }
  await writeFile(path, Buffer.from(capture.png, 'base64'))
}
