import { describe, expect, it, vi } from 'vitest'
import { importRemoteImage } from './remote-image'

const signal = new AbortController().signal
const bytes = Uint8Array.from([137, 80, 78, 71])
function deps(download: ReturnType<typeof vi.fn>, importImage = vi.fn(() => 'asset-id')) {
  return { download: download as never, import: importImage }
}

describe('从地址导入配置用图', () => {
  it('下载后交给本机素材导入，并沿用 16 MiB 上限', async () => {
    const download = vi.fn().mockResolvedValue({ status: 200, url: 'https://example.com/a.png', contentType: 'image/png; charset=binary', bytes })
    const importImage = vi.fn(() => 'asset-id')
    expect(await importRemoteImage('https://example.com/a.png', signal, deps(download, importImage))).toBe('asset-id')
    expect(download).toHaveBeenCalledWith({ url: 'https://example.com/a.png', signal, maxBytes: 16 * 1024 * 1024 })
    expect(importImage).toHaveBeenCalledWith(bytes)
  })
  it('非成功状态或非 PNG、JPEG 类型不导入', async () => {
    const importImage = vi.fn(() => 'asset-id')
    const failed = vi.fn().mockResolvedValue({ status: 404, url: 'https://example.com/a.png', contentType: 'image/png', bytes })
    await expect(importRemoteImage('https://example.com/a.png', signal, deps(failed, importImage))).rejects.toThrow('HTTP 404')
    for (const contentType of ['text/html', 'image/webp', 'image/svg+xml']) {
      const wrong = vi.fn().mockResolvedValue({ status: 200, url: 'https://example.com/a', contentType, bytes })
      await expect(importRemoteImage('https://example.com/a', signal, deps(wrong, importImage))).rejects.toThrow('不是 PNG 或 JPEG')
    }
    expect(importImage).not.toHaveBeenCalled()
  })
})
