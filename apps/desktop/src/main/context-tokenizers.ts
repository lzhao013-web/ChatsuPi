import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { privateTokenizerBase, type GlobalConnection } from '@chatsupi/core/configuration'
import { builtinEncoding, memoizeTextCounts, type BuiltinEncoding, type CountTexts, type SelectTokenCounter } from '@chatsupi/core/context-token-count'
import { tokenizerAsset, tokenizerFamily, type Family } from './tokenizer-assets'
import type { TokenExecutor } from './tokenizer-engine'
import { modelProxyFetch } from './model-proxy'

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
  execute: TokenExecutor
  cacheDirectory: string
  changed: () => void
  apiKey: (connection: GlobalConnection, modelId: string) => string | undefined
  timeouts?: () => Pick<import('@chatsupi/core/configuration').OperationTimeouts, 'tokenizerRequest' | 'tokenizerDownload'> | undefined
  proxyUrl?: () => string | undefined
  proxyFetch?: (proxyUrl: string) => typeof fetch
}

export class ContextTokenizers {
  private readonly builtins = new Map<BuiltinEncoding, CountTexts>()
  private readonly counters = new Map<Family, CountTexts>()
  private readonly familyPending = new Map<Family, Promise<CountTexts | undefined>>()
  private readonly downloads = new Set<Family>()
  private readonly diskChecked = new Set<Family>()
  private readonly downloadRetry = new Map<Family, number>()
  private readonly endpoints = new Map<string, ServiceEndpoint>()
  private serviceEntries: ServiceEntry[] = []

  constructor(private readonly options: TokenizerOptions) {}
  get loadingVocabulary(): boolean { return this.familyPending.size > 0 || this.downloads.size > 0 }

  async clearVocabulary() {
    this.counters.clear()
    this.diskChecked.clear()
    this.downloadRetry.clear()
    await this.options.execute({ clear: true })
  }

  select: SelectTokenCounter = (input, { modelId, connection, download }) => {
    const encoding = builtinEncoding(modelId)
    const builtin = this.builtins.get(encoding) ?? memoizeTextCounts(texts => this.options.execute({ encoding, texts }))
    this.builtins.set(encoding, builtin)
    const family = tokenizerFamily(modelId)
    if (!input.toolText && !input.messages.some(({ text }) => text)) return { countTexts: builtin }

    const counter = family ? this.counters.get(family) : undefined
    const base = connection.tokenizeWithService === true ? privateTokenizerBase(connection) : null
    if (base) {
      const parts = [...input.messages.map(({ text }) => text), input.toolText].filter(Boolean)
      if (parts.reduce((size, text) => size + Buffer.byteLength(text, 'utf8') + 2, 0) <= maxServiceBytes) {
        const text = parts.join('\n\n')
        const service = this.serviceCount(base, connection, modelId, text)
        if (service) return { countTexts: counter ?? builtin, serviceTokens: service.tokens }
      }
    }
    if (!family || counter) return { countTexts: counter ?? builtin }
    // 等本机已有的词表，不等网络下载。下载完成后用独立的缓存重新估算。
    const loading = this.ensureFamily(family, download)
    return { countTexts: loading ? async texts => ((await loading) ?? builtin)(texts) : builtin }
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

  private register(family: Family) {
    const counter = memoizeTextCounts(texts => this.options.execute({ family, texts }))
    this.counters.set(family, counter)
    return counter
  }

  private ensureFamily(family: Family, download: boolean) {
    let loading = this.familyPending.get(family)
    if (!loading && !this.diskChecked.has(family)) {
      const asset = tokenizerAsset(family)
      loading = stat(join(this.options.cacheDirectory, asset.cacheName)).then(async info => {
        if (info.size !== asset.bytes) return
        await this.options.execute({ family, texts: [] })
        return this.register(family)
      }).catch(() => undefined).finally(() => {
        this.familyPending.delete(family)
        this.diskChecked.add(family)
      })
      this.familyPending.set(family, loading)
    }
    if (download) {
      if (loading) void loading.then(counter => { if (!counter) this.startDownload(family) })
      else this.startDownload(family)
    }
    return loading
  }

  private startDownload(family: Family) {
    if (this.downloads.has(family) || (this.downloadRetry.get(family) ?? 0) > Date.now()) return
    this.downloads.add(family)
    void this.downloadFamily(family).then(ok => {
      this.downloads.delete(family)
      if (!ok) { this.downloadRetry.set(family, Date.now() + retryDelay); return }
      this.register(family)
      this.options.changed()
    })
  }

  private async downloadFamily(family: Family) {
    const asset = tokenizerAsset(family)
    const target = join(this.options.cacheDirectory, asset.cacheName)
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
      await this.options.execute({ family, data, texts: [] })
      await mkdir(this.options.cacheDirectory, { recursive: true, mode: 0o700 })
      await writeFile(temporary, data, { mode: 0o600 })
      await rename(temporary, target)
      return true
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }
}
