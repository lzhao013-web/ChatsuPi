import { readFile, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { privateTokenizerBase, type GlobalConnection } from '@chatsupi/core/configuration'
import { builtinTextCounter, memoizeTextCount, type CountText, type SelectTokenCounter } from '@chatsupi/core/context-token-count'
import { loadFamilyCounter, tokenizerAsset, tokenizerFamily } from './tokenizer-assets'
import { modelProxyFetch } from './model-proxy'

type Family = NonNullable<ReturnType<typeof tokenizerFamily>>
type Method = 'llama.cpp' | 'vllm' | 'compatible'
const methods: Method[] = ['llama.cpp', 'vllm', 'compatible']
const retryDelay = 60_000
const maxServiceBytes = 2 * 1024 * 1024
const maxServiceReply = 16 * 1024 * 1024

async function readLimited(body: ReadableStream<Uint8Array>, limit: number): Promise<Buffer> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      size += value.length
      if (size > limit) throw new Error('分词资源超过大小限制')
      chunks.push(value)
    }
  } finally { await reader.cancel() }
}

function responseCount(data: unknown): number | undefined {
  if (!data || typeof data !== 'object') return
  if ('tokens' in data && Array.isArray(data.tokens) && data.tokens.every((id: unknown) => typeof id === 'number' && Number.isSafeInteger(id) && id >= 0)) return data.tokens.length
  const fields = data as Record<string, unknown>
  for (const key of ['count', 'token_count', 'input_tokens', 'num_tokens', 'length']) {
    const value = fields[key]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maxServiceReply) return value
  }
}

interface ServiceEntry { key: string; text: string; tokens?: number; pending: boolean }
interface ServiceEndpoint { method?: Method; retryAt?: number }
interface TokenizerOptions {
  cacheDirectory: string
  changed: () => void
  apiKey: (connection: GlobalConnection, modelId: string) => string | undefined
  timeouts?: () => Pick<import('@chatsupi/core/configuration').OperationTimeouts, 'tokenizerRequest' | 'tokenizerDownload'> | undefined
  proxyUrl?: () => string | undefined
  proxyFetch?: (proxyUrl: string) => typeof fetch
}

export class ContextTokenizers {
  private readonly counters = new Map<Family, CountText>()
  private readonly familyPending = new Set<Family>()
  private readonly diskChecked = new Set<Family>()
  private readonly downloadRetry = new Map<Family, number>()
  private readonly endpoints = new Map<string, ServiceEndpoint>()
  private serviceEntries: ServiceEntry[] = []

  constructor(private readonly options: TokenizerOptions) {}
  get loadingVocabulary(): boolean { return this.familyPending.size > 0 }

  select: SelectTokenCounter = (input, { modelId, connection, download }) => {
    const builtin = builtinTextCounter(modelId)
    const family = tokenizerFamily(modelId)
    if (!input.toolText && !input.messages.some(({ text }) => text)) return { countText: builtin }

    const counter = family ? this.counters.get(family) : undefined
    if (family && counter) { this.counters.delete(family); this.counters.set(family, counter) }
    const base = connection.tokenizeWithService === true ? privateTokenizerBase(connection) : null
    if (base) {
      const parts = [...input.messages.map(({ text }) => text), input.toolText].filter(Boolean)
      if (parts.reduce((size, text) => size + Buffer.byteLength(text, 'utf8') + 2, 0) <= maxServiceBytes) {
        const text = parts.join('\n\n')
        const service = this.serviceCount(base, connection, modelId, text)
        if (service) return { countText: counter ?? builtin, serviceTokens: service.tokens }
      }
    }
    if (family && !counter) this.ensureFamily(family, download)
    return { countText: counter ?? builtin }
  }

  private serviceCount(base: string, connection: GlobalConnection, modelId: string, text: string): ServiceEntry | undefined {
    const key = JSON.stringify([connection.id, connection.authMode, base, modelId])
    const previous = this.serviceEntries.find((item) => item.key === key && item.text === text)
    if (previous && (previous.pending || previous.tokens !== undefined)) return previous
    let endpoint = this.endpoints.get(key)
    if (endpoint?.retryAt && endpoint.retryAt > Date.now()) return
    if (this.serviceEntries.filter((item) => item.pending).length >= 4) return
    if (!endpoint) {
      if (this.endpoints.size >= 64) this.endpoints.delete(this.endpoints.keys().next().value!)
      endpoint = {}
      this.endpoints.set(key, endpoint)
    }
    const entry: ServiceEntry = { key, text, pending: true }
    const state = endpoint
    this.serviceEntries = [...this.serviceEntries.filter((item) => item !== previous), entry]
    if (this.serviceEntries.length > 8) this.serviceEntries.splice(this.serviceEntries.findIndex((item) => !item.pending), 1)
    void this.requestService(base, connection, modelId, text, state.method).then((result) => {
      entry.pending = false
      if (result) { state.method = result.method; state.retryAt = undefined; entry.tokens = result.tokens }
      else { state.retryAt = Date.now() + retryDelay; this.serviceEntries = this.serviceEntries.filter((item) => item !== entry) }
      this.options.changed()
    })
    return entry
  }

  private async requestService(base: string, connection: GlobalConnection, model: string, text: string, preferred?: Method) {
    const milliseconds = this.options.timeouts?.()?.tokenizerRequest
    const signal = milliseconds === undefined ? undefined : AbortSignal.timeout(milliseconds)
    let apiKey: string | undefined
    try { apiKey = this.options.apiKey(connection, model) } catch { return }
    const headers = { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) }
    const order = preferred ? [preferred, ...methods.filter((method) => method !== preferred)] : methods
    for (const method of order) {
      if (signal?.aborted) return
      const path = method === 'compatible' ? '/v1/tokenize' : '/tokenize'
      const body = method === 'llama.cpp' ? { model, content: text, add_special: false, parse_special: false }
        : method === 'vllm' ? { model, prompt: text, add_special_tokens: false } : { model, input: text }
      try {
        const response = await fetch(`${base}${path}`, { method: 'POST', headers, redirect: 'error', signal, body: JSON.stringify(body) })
        if (!response.ok) {
          await response.body?.cancel()
          // 路径、方法或参数格式不兼容时才尝试另一种协议。
          if ([400, 404, 405, 415, 422].includes(response.status)) continue
          return
        }
        if (!response.body) continue
        const text = (await readLimited(response.body, maxServiceReply)).toString('utf8')
        let data: unknown
        try { data = JSON.parse(text) } catch { continue }
        const tokens = responseCount(data)
        if (tokens !== undefined) return { method, tokens }
      } catch { return }
    }
  }

  private ensureFamily(family: Family, download: boolean): void {
    if (this.familyPending.has(family)) return
    const fromDisk = !this.diskChecked.has(family)
    const canDownload = download && (this.downloadRetry.get(family) ?? 0) <= Date.now()
    if (!fromDisk && !canDownload) return
    this.familyPending.add(family)
    void this.readFamily(family, fromDisk, canDownload).then((counter) => {
      this.familyPending.delete(family)
      this.diskChecked.add(family)
      if (counter) {
        this.counters.set(family, memoizeTextCount(counter))
        if (this.counters.size > 2) {
          const evicted = this.counters.keys().next().value!
          this.counters.delete(evicted)
          this.diskChecked.delete(evicted)
        }
      } else if (canDownload) this.downloadRetry.set(family, Date.now() + retryDelay)
      // 磁盘探测期间可能打开了下载开关，通知重新选择一次。
      if (counter || (fromDisk && !canDownload)) this.options.changed()
    })
  }

  private async readFamily(family: Family, fromDisk: boolean, download: boolean): Promise<CountText | undefined> {
    const asset = tokenizerAsset(family)
    const target = join(this.options.cacheDirectory, asset.cacheName)
    if (fromDisk) {
      try {
        if ((await stat(target)).size === asset.bytes) return await loadFamilyCounter(family, await readFile(target))
      } catch { /* 词表尚未缓存，或需要重新下载。 */ }
    }
    if (!download) return
    const temporary = `${target}.tmp`
    try {
      // 请求只包含固定的公开资源地址，不发送会话内容或模型凭据。
      const milliseconds = this.options.timeouts?.()?.tokenizerDownload
      const proxyUrl = this.options.proxyUrl?.()
      const transport = proxyUrl ? (this.options.proxyFetch ?? modelProxyFetch)(proxyUrl) : fetch
      const response = await transport(asset.url, { signal: milliseconds === undefined ? undefined : AbortSignal.timeout(milliseconds) })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        return
      }
      const data = await readLimited(response.body, asset.bytes)
      if (data.length !== asset.bytes) return
      const counter = await loadFamilyCounter(family, data)
      if (counter('词元 Token 123 ✨') <= 0) return
      await mkdir(this.options.cacheDirectory, { recursive: true, mode: 0o700 })
      await writeFile(temporary, data, { mode: 0o600 })
      await rename(temporary, target)
      return counter
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }
}
