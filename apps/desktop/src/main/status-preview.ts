import { BrowserWindow } from 'electron'
import type { ImageContent } from '@earendil-works/pi-ai'
import type { StatusPanel, StatusPreviewSurface, StatusPreviewTheme } from '@chatsupi/core/status-panel'

export async function renderStatusPreview(url: string, design: StatusPanel, theme: StatusPreviewTheme, useImages: boolean, signal: AbortSignal) {
  signal.throwIfAborted()
  const width = 1000, height = 820
  const preview = new BrowserWindow({ show: false, width, height, useContentSize: true, focusable: false,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  const destroy = () => { if (!preview.isDestroyed()) preview.destroy() }
  signal.addEventListener('abort', destroy, { once: true })
  try {
    await preview.loadURL(url)
    // 参数经 JSON 编码交给受信任的预览页，不将模板插入文档或脚本源。
    const rendered: StatusPreviewSurface[] = await preview.webContents.executeJavaScript(`window.previewStatusPanel(${JSON.stringify(design)}, ${JSON.stringify(theme)})`)
    const images: ImageContent[] = []
    const surfaces = []
    for (const { x, y, width, height: panelHeight, visibleHeight, overflowPixels } of rendered) {
      const clipHeight = Math.max(1, Math.min(Math.ceil(visibleHeight), height - Math.ceil(y)))
      surfaces.push({ width, height: panelHeight, visibleHeight: Math.min(clipHeight, panelHeight), overflowPixels })
      if (useImages) {
        const image = await preview.webContents.capturePage({ x: Math.floor(x), y: Math.floor(y), width, height: clipHeight }, { stayHidden: true })
        if (image.isEmpty()) throw new Error('预览截图为空')
        images.push({ type: 'image', mimeType: 'image/png', data: image.toPNG().toString('base64') })
      }
    }
    return { surfaces, images }
  } catch (cause) {
    if (signal.aborted) throw new Error(signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
      ? '达到已配置的状态面板设计超时，原草稿未改动。' : '状态面板设计已停止，原草稿未改动。')
    throw new Error('未能生成状态面板的复核预览。可关闭预览复核后重试，原草稿未改动。', { cause })
  } finally {
    signal.removeEventListener('abort', destroy)
    destroy()
  }
}
