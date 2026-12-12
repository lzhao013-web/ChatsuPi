import { BrowserWindow } from 'electron'
import type { ImageContent } from '@earendil-works/pi-ai'
import type { StatusPanel, StatusPreviewSurface, StatusPreviewTheme } from '@chatsupi/core/status-panel'

const maxPreviewAspectRatio = 200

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
    const { surfaces: rendered, viewport }: { surfaces: StatusPreviewSurface[]; viewport: Electron.Size } =
      await preview.webContents.executeJavaScript(`window.previewStatusPanel(${JSON.stringify(design)}, ${JSON.stringify(theme)}, ${useImages})`)
    const regions = rendered.map(({ x, y, width, height, visibleHeight, overflowPixels }) => {
      const clipHeight = Math.max(1, Math.min(Math.ceil(visibleHeight), viewport.height - Math.ceil(y)))
      return { clip: { x, y, width, height: clipHeight }, surface: { width, height, visibleHeight: Math.min(clipHeight, height), overflowPixels } }
    })
    const surfaces = regions.map(({ surface }) => surface)
    if (!useImages) return { surfaces, images: [] }

    const frame = await preview.webContents.capturePage(undefined, { stayHidden: true })
    if (frame.isEmpty()) throw new Error('预览截图为空')
    // 宽窄图共用同一帧。裁切使用位图像素，不能直接使用页面的 CSS 像素。
    const bitmap = frame.getSize()
    const scaleX = bitmap.width / viewport.width, scaleY = bitmap.height / viewport.height
    const images: ImageContent[] = regions.map(({ clip: { x, y, width, height } }) => {
      const left = Math.floor(x * scaleX), top = Math.floor(y * scaleY)
      const right = Math.ceil((x + width) * scaleX), bottom = Math.ceil((y + height) * scaleY)
      const pixelWidth = right - left, pixelHeight = bottom - top
      // 用预览页已有的背景留白补足短边，避免超过 200:1。不缩放面板，也不改变上报的布局尺寸。
      const minSide = Math.ceil(Math.max(pixelWidth, pixelHeight) / maxPreviewAspectRatio)
      const image = frame.crop({ x: left, y: top, width: Math.max(pixelWidth, minSide), height: Math.max(pixelHeight, minSide) })
      if (image.isEmpty()) throw new Error('未能裁出面板截图')
      return { type: 'image', mimeType: 'image/png', data: image.toPNG().toString('base64') }
    })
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
