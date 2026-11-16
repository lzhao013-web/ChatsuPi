import { randomUUID } from 'node:crypto'
import { WebError } from './http'

export interface WebPage { title: string; url: string; text: string }
interface Snapshot { scope: string; requestedUrl: string; page: WebPage; createdAt: number; bytes: number }

export class WebSnapshots {
  private readonly entries = new Map<string, Snapshot>()
  private bytes = 0
  constructor(private readonly now: () => number = Date.now) {}
  get(id: string, scope: string, requestedUrl: string): WebPage {
    const item = this.entries.get(id)
    if (!item || this.now() - item.createdAt >= 10 * 60 * 1000 || item.scope !== scope || item.requestedUrl !== requestedUrl) {
      if (item && this.now() - item.createdAt >= 10 * 60 * 1000) this.remove(id, item)
      throw new WebError('网页快照已过期、被清理或不属于此会话和网址，请去掉 snapshot/offset 重新读取')
    }
    this.entries.delete(id); this.entries.set(id, item)
    return item.page
  }
  set(scope: string, requestedUrl: string, page: WebPage): string {
    const bytes = Buffer.byteLength(page.text + page.title + page.url, 'utf8')
    if (bytes > 64 * 1024 * 1024) throw new WebError('网页正文超过快照缓存预算，请缩小读取范围')
    for (const [id, item] of this.entries) if (this.now() - item.createdAt >= 10 * 60 * 1000) this.remove(id, item)
    while (this.entries.size >= 32 || this.bytes + bytes > 64 * 1024 * 1024) {
      const first = this.entries.entries().next().value
      if (!first) break
      this.remove(...first)
    }
    const id = randomUUID()
    this.entries.set(id, { scope, requestedUrl, page, createdAt: this.now(), bytes }); this.bytes += bytes
    return id
  }
  private remove(id: string, item: Snapshot): void { this.entries.delete(id); this.bytes -= item.bytes }
}
