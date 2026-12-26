import { createHash } from 'node:crypto'
import { z } from 'zod'
import bundled from '../../../../examples/official/catalog.json'
import { catalogLimit, digest, officialCatalog, officialRepository, officialTag, resourceFilename, resourceId } from '../shared/official-resources'

const release = `https://github.com/${officialRepository}/releases/download/${officialTag}/`
const assetHosts = new Set(['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com', 'https://github-releases.githubusercontent.com'])

// Release 附件会跳转到 GitHub 的签名地址。只跟随到指定的 HTTPS 主机，不带凭据，也不返回签名地址。
async function readAsset(name: string, limit: number, signal: AbortSignal, progress?: (received: number) => void) {
  const request = async (url: string) => {
    try { return await fetch(url, { signal, redirect: 'manual', credentials: 'omit', cache: 'no-store' }) }
    catch { throw new Error('无法连接 GitHub，请检查网络后重试。') }
  }
  let response = await request(release + name)
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel()
    const next = URL.parse(response.headers.get('location') ?? '')
    if (!next || next.username || next.password || !assetHosts.has(next.origin)) throw new Error('已拒绝不受信任的资源下载地址。')
    response = await request(next.href)
  }
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw new Error(response.status === 404 ? 'GitHub 上还没有公开这份资源，请稍后刷新目录。' : `资源下载失败（HTTP ${response.status}）。`)
  }
  const reader = response.body.getReader(), data = new Uint8Array(limit)
  let offset = 0, last = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.byteLength > limit) throw new Error('下载内容超过目录标明的大小或文件上限。')
      data.set(value, offset)
      offset += value.byteLength
      if (offset - last >= 256 * 1024 || offset === limit) { progress?.(offset); last = offset }
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  }
  return data.subarray(0, offset)
}

export class OfficialResources {
  private catalog = officialCatalog.parse(bundled)
  private active?: { id: string; controller: AbortController }

  private async run<T>(job: unknown, task: (signal: AbortSignal) => Promise<T>) {
    const id = z.uuid().parse(job)
    if (this.active) throw new Error('已有官方资源正在下载，请先取消或等它完成。')
    const controller = new AbortController()
    this.active = { id, controller }
    try { return await task(controller.signal) }
    catch (error) {
      if (controller.signal.aborted) throw new Error('已取消下载。')
      throw error
    } finally { this.active = undefined }
  }

  cancel(job: unknown) {
    if (z.uuid().parse(job) === this.active?.id) this.active.controller.abort()
  }

  list(job?: unknown) {
    if (job === undefined) return this.catalog
    return this.run(job, async signal => {
      const bytes = await readAsset('catalog.json', catalogLimit, signal)
      signal.throwIfAborted()
      let json: unknown
      try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
      catch { throw new Error('下载的目录不是有效的 UTF-8 JSON。') }
      const parsed = officialCatalog.safeParse(json)
      if (!parsed.success || parsed.data.items.some(item => !('planned' in item) && !item.cover)) throw new Error('官方资源目录格式不兼容，请检查客户端版本。')
      this.catalog = parsed.data
      return this.catalog
    })
  }

  download(job: unknown, id: unknown, sha256: unknown, progress: (received: number) => void) {
    const key = resourceId.parse(id), expected = digest.parse(sha256)
    const item = this.catalog.items.find(entry => entry.id === key)
    if (!item || 'planned' in item || item.sha256 !== expected) throw new Error('未找到这个版本的官方资源，请刷新目录。')
    return this.run(job, async signal => {
      const bytes = await readAsset(resourceFilename(item), item.bytes, signal, progress)
      signal.throwIfAborted()
      if (bytes.length !== item.bytes || createHash('sha256').update(bytes).digest('hex') !== item.sha256) throw new Error('文件大小或 SHA-256 校验失败，未导入。请刷新目录再试。')
      return bytes
    })
  }
}
