import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { entityFileSchema, sceneFileSchema } from '@chatsupi/core/exchange'
import { catalogLimit, digest, officialCatalog } from '../shared/official-resources'
import { OfficialResources } from './official-resources'

const body = '测试资源'
const entry = { id: 'demo', kind: 'entity', name: '示例', description: '测试', version: '2.0.0', features: [],
  bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex'),
  cover: 'data:image/webp;base64,' + readFileSync('examples/official/covers/assistant.webp', 'base64') }
const catalog = { version: 1, items: [entry] }
const prefix = 'https://github.com/lzhao013-web/ChatsuPi/releases/download/official-v1/'
function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>()
  vi.stubGlobal('fetch', fetch)
  const resources = new OfficialResources()
  const download = (progress = vi.fn()) => resources.download(randomUUID(), entry.id, entry.sha256, progress)
  return { resources, fetch, download }
}

afterEach(() => vi.unstubAllGlobals())
describe('官方资源', () => {
  it('本地目录和源配置不需要下载素材，源配置不含内嵌媒体，图片引用可以还原', async () => {
    const { resources, fetch } = setup()
    const bundled = await resources.list()
    expect(fetch).not.toHaveBeenCalled()
    for (const item of bundled.items) {
      if ('planned' in item) continue
      const { content, images } = JSON.parse(readFileSync(`examples/official/sources/${item.id}.json`, 'utf8'))
      expect(content.name).toEqual(item.name)
      expect(content.images).toBeUndefined(); expect(content.recordings).toBeUndefined()
      for (const hash of Object.values(images)) digest.parse(hash)
      const schema = item.kind === 'entity' ? entityFileSchema : sceneFileSchema
      schema.parse({ format: `chatsupi.${item.kind}`, version: 1, content: { ...content, images } })
      const cover = readFileSync(`examples/official/covers/${item.id}.webp`)
      expect(cover.toString('ascii', 8, 12)).toBe('WEBP')
    }
  })
  it('只接受固定仓库下的新目录与 GitHub 附件，按清单版本下载并报告进度', async () => {
    const { resources, fetch, download } = setup()
    const signed = 'https://release-assets.githubusercontent.com/asset?temporary=1'
    fetch.mockResolvedValueOnce(Response.json(catalog)).mockResolvedValueOnce(Response.redirect(signed)).mockResolvedValueOnce(new Response(body))
    await resources.list(randomUUID())
    const progress = vi.fn()
    expect(new TextDecoder().decode(await download(progress))).toBe(body)
    expect(progress).toHaveBeenLastCalledWith(entry.bytes)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([prefix + 'catalog.json', prefix + 'demo-2.0.0.chatsupi.entity.json', signed])
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: 'manual', credentials: 'omit' })
  })
  it('拒绝任意地址、重复条目和失效版本，刷新失败保留可用目录', async () => {
    const { resources, fetch } = setup()
    const before = await resources.list()
    expect(officialCatalog.safeParse({ ...catalog, items: [entry, entry] }).success).toBe(false)
    expect(() => resources.download(randomUUID(), '../demo', entry.sha256, vi.fn())).toThrow()
    expect(() => resources.download(randomUUID(), 'assistant', entry.sha256, vi.fn())).toThrow('刷新目录')
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockResolvedValueOnce(Response.json({ ...catalog, items: [{ ...entry, url: 'https://example.com' }] }))
      .mockResolvedValueOnce(Response.redirect('https://release-assets.githubusercontent.com.example.org/file'))
      .mockResolvedValueOnce(new Response(new Uint8Array(catalogLimit + 1)))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
    for (const reason of ['格式不兼容', '不受信任', '超过', '还没有公开']) await expect(resources.list(randomUUID())).rejects.toThrow(reason)
    expect(await resources.list()).toEqual(before)
  })
  it('拒绝长度不符、摘要错误的包，支持取消并重新下载', async () => {
    const { resources, fetch, download } = setup()
    fetch.mockResolvedValueOnce(Response.json(catalog)).mockResolvedValueOnce(new Response(body + '!'))
      .mockResolvedValueOnce(new Response('短')).mockResolvedValueOnce(new Response('篡改内容'))
      .mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error()))))
      .mockResolvedValueOnce(new Response(body))
    await resources.list(randomUUID())
    for (const reason of ['超过', '校验失败', '校验失败']) await expect(download()).rejects.toThrow(reason)
    const job = randomUUID(), pending = resources.download(job, entry.id, entry.sha256, vi.fn())
    resources.cancel(randomUUID())
    await expect(download()).rejects.toThrow('已有官方资源')
    resources.cancel(job)
    await expect(pending).rejects.toThrow('已取消')
    expect(await download()).toHaveLength(entry.bytes)
  })
})
