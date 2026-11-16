import { describe, expect, it, vi } from 'vitest'
import { fetchWeb } from './read'
import { WebSnapshots } from './snapshots'
import { type HttpRequest } from './http'
import { OUTPUT_BYTES } from '../text-window'

const signal = () => new AbortController().signal
const url = 'https://example.com/article'

describe('网页快照续读与查找', () => {
  it('24k 是默认页大小，续读完整正文只请求一次且不会拼接更新后的页面', async () => {
    const text = '正文🧭'.repeat(30000) + 'END', snapshots = new WebSnapshots()
    const request = vi.fn<HttpRequest>(async () => ({ status: 200, contentType: 'text/plain', url, text }))
    let page = await fetchWeb(url, signal(), request, snapshots, 'session-a'), combined = page.text
    expect(page.totalCharacters).toBe(text.length); expect(page.next).not.toBeNull()
    request.mockImplementation(async () => ({ status: 200, contentType: 'text/plain', url, text: 'CHANGED' }))
    while (page.next) {
      page = await fetchWeb(page.next, signal(), request, snapshots, 'session-a')
      expect(Buffer.from(page.text, 'utf8').toString('utf8')).toBe(page.text)
      expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(OUTPUT_BYTES)
      combined += page.text
    }
    expect(combined).toBe(text); expect(request).toHaveBeenCalledTimes(1)
  })
  it('可直接请求更大的页，Unicode 边界仍保证续读前进', async () => {
    const request: HttpRequest = async () => ({ status: 200, contentType: 'text/plain', url, text: '🧭中文' })
    const snapshots = new WebSnapshots(), first = await fetchWeb({ url, limit: 1 }, signal(), request, snapshots)
    expect(first.text).toBe('🧭'); expect(first.next?.offset).toBe(2)
    const rest = await fetchWeb({ ...first.next!, limit: 100000 }, signal(), request, snapshots)
    expect(first.text + rest.text).toBe('🧭中文'); expect(rest.next).toBeNull()
  })
  it('查找后半部的字面量，返回原文坐标并能按同一快照继续查找', async () => {
    const text = 'prefix '.repeat(10000) + 'Literal[1]' + '\n'.repeat(1000) + 'LITERAL[1]' + '\n'.repeat(1000) + 'literal[1]'
    const snapshots = new WebSnapshots(), request = vi.fn<HttpRequest>(async () => ({ status: 200, contentType: 'text/plain', url, text }))
    const first = await fetchWeb({ url, find: 'literal[1]', limit: 200 }, signal(), request, snapshots, 'a')
    expect(first.text).toContain('Literal[1]'); expect(first.next).not.toBeNull()
    expect(first.passages?.[0].start).toBeGreaterThan(24000)
    const second = await fetchWeb(first.next!, signal(), request, snapshots, 'a')
    expect(second.text).toContain('LITERAL[1]'); expect(second.start).toBe(first.next!.offset)
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('过期、被淘汰、跨会话和不同网址的快照明确拒绝，不偷偷重抓', async () => {
    let now = 0
    const snapshots = new WebSnapshots(() => now), request = vi.fn<HttpRequest>(async () => ({ status: 200, contentType: 'text/plain', url, text: 'x'.repeat(30000) }))
    const first = await fetchWeb(url, signal(), request, snapshots, 'a')
    await expect(fetchWeb(first.next!, signal(), request, snapshots, 'b')).rejects.toThrow('不属于')
    await expect(fetchWeb({ ...first.next!, url: 'https://example.com/other' }, signal(), request, snapshots, 'a')).rejects.toThrow('不属于')
    now = 10 * 60 * 1000
    await expect(fetchWeb(first.next!, signal(), request, snapshots, 'a')).rejects.toThrow('过期')
    const old = await fetchWeb(url, signal(), request, snapshots, 'a')
    for (let i = 0; i < 32; i++) snapshots.set('a', url, { url, title: '', text: String(i) })
    await expect(fetchWeb(old.next!, signal(), request, snapshots, 'a')).rejects.toThrow('被清理')
    expect(request).toHaveBeenCalledTimes(2)
  })
  it('续读必须携带快照，取消仍有效，不会返回空页假装成功', async () => {
    const request = vi.fn<HttpRequest>()
    await expect(fetchWeb({ url, offset: 24000 }, signal(), request)).rejects.toThrow('snapshot')
    const controller = new AbortController(); controller.abort()
    await expect(fetchWeb(url, controller.signal, request)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
})
