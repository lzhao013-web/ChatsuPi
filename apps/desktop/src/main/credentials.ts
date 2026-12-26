import { createHash } from 'node:crypto'
import { safeStorage } from 'electron'
import type Database from 'better-sqlite3'
import type { Credential, CredentialStore } from '@earendil-works/pi-ai'
import { z } from 'zod'
import { googleGeminiEndpoint, isKeyless, usesVertexAdc, vertexEndpoint, type ProviderSettings } from '@chatsupi/core/model'
import type { ExecuteInput } from '@chatsupi/core/pi'
import { connectionProvider, type GlobalConnection } from '@chatsupi/core/configuration'

function legacyCredentialId(provider: ProviderSettings): string {
  const endpoint = provider.kind === 'openai-compatible' ? new URL(provider.baseUrl).href.replace(/\/$/, '')
    : provider.kind === 'google-vertex' ? vertexEndpoint(provider.vertex)
      : provider.kind === 'google-gemini' ? googleGeminiEndpoint : 'https://api.anthropic.com'
  return createHash('sha256').update(`${provider.kind}:${endpoint}`).digest('hex')
}
export function credentialStorageIssue(): string | null {
  try {
    requireEncryption()
    return null
  } catch {
    if (process.platform !== 'linux') return '系统凭据保护不可用，无法安全保存 API Key 或登录凭据。请检查系统凭据存储后重新检测。'
    return '系统密钥环不可用，无法安全保存 API Key 或登录凭据。请在桌面会话中启动并解锁 GNOME Keyring 或 KWallet，检查 D-Bus 和 Secret Service 后重新检测。已启动密钥环仍无效时，请重启应用。'
  }
}
function requireEncryption(): void {
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') throw new Error('系统密钥环不可用，不允许使用明文保护后端')
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据保护不可用，不允许明文保存或读取 Key')
}

const chatGptCredential = z.looseObject({
  type: z.literal('oauth'), access: z.string().min(1), refresh: z.string().min(1), expires: z.number(), clientId: z.string().min(1),
})

export class Credentials {
  private readonly oauthWrites = new Map<string, Promise<unknown>>()
  constructor(private readonly db: Database.Database) {}
  private readEncrypted(id: string): Buffer | null {
    const row = this.db.prepare('SELECT encrypted FROM credentials WHERE id = ?').get(id) as { encrypted: Buffer } | undefined
    return row ? row.encrypted : null
  }
  has(provider: ProviderSettings, connectionId: string): boolean {
    // ADC 由 Google SDK 在请求时解析，应用不预读本机凭据文件。
    if (provider.kind === 'chatgpt-subscription') return this.readEncrypted(`chatgpt:${connectionId}`) !== null
    return usesVertexAdc(provider) || this.readEncrypted(`connection:${connectionId}`) !== null
  }
  save(provider: ProviderSettings, key: string, connectionId: string): void {
    if (provider.kind === 'chatgpt-subscription') throw new Error('请使用 ChatGPT 登录，不接受 API Key')
    const id = `connection:${connectionId}`
    if (!key) { this.db.prepare('DELETE FROM credentials WHERE id=?').run(id); return }
    if (isKeyless(provider)) throw new Error('无鉴权接口不能同时保存 API Key')
    if (usesVertexAdc(provider)) throw new Error('Vertex AI ADC 连接不保存 API Key')
    requireEncryption()
    this.db.prepare('INSERT INTO credentials VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET encrypted = excluded.encrypted')
      .run(id, safeStorage.encryptString(key))
  }
  chatGptStore(connectionId: string): CredentialStore {
    const id = `chatgpt:${connectionId}`
    const read = () => {
      const encrypted = this.readEncrypted(id)
      if (!encrypted) return undefined
      requireEncryption()
      return chatGptCredential.parse(JSON.parse(safeStorage.decryptString(encrypted)))
    }
    // 同一安装只启动一个主进程。刷新、登录提交和断开使用同一个连接写队列。
    const enqueue = <T>(operation: () => Promise<T> | T, signal?: AbortSignal): Promise<T> => {
      const prior = this.oauthWrites.get(id) ?? Promise.resolve()
      const task = prior.catch(() => {}).then(() => { signal?.throwIfAborted(); return operation() })
      this.oauthWrites.set(id, task)
      const release = () => { if (this.oauthWrites.get(id) === task) this.oauthWrites.delete(id) }
      void task.then(release, release)
      return task
    }
    return {
      read: async (_provider, options) => { options?.signal?.throwIfAborted(); return read() },
      list: async (options) => {
        options?.signal?.throwIfAborted()
        return this.readEncrypted(id) ? [{ providerId: 'openai', type: 'oauth' }] : []
      },
      modify: (_provider, update, options) => enqueue(async (): Promise<Credential | undefined> => {
        const current = read()
        const next = await update(current)
        if (next === undefined) return current
        const credential = chatGptCredential.parse(next)
        requireEncryption()
        this.db.prepare('INSERT INTO credentials VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET encrypted = excluded.encrypted')
          .run(id, safeStorage.encryptString(JSON.stringify(credential)))
        return credential
      }, options?.signal),
      delete: (_provider, options) => enqueue(() => { this.db.prepare('DELETE FROM credentials WHERE id = ?').run(id) }, options?.signal),
    }
  }
  async drainOAuthWrites(): Promise<void> { await Promise.allSettled(this.oauthWrites.values()) }
  hasMediaKey(kind: 'drawing' | 'speech', scope: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM credentials WHERE id = ?').get(`${kind}:${scope}`)
  }
  saveMediaKey(kind: 'drawing' | 'speech', scope: string, key: string): void {
    const id = `${kind}:${scope}`
    if (!key) { this.db.prepare('DELETE FROM credentials WHERE id=?').run(id); return }
    requireEncryption()
    this.db.prepare('INSERT INTO credentials VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET encrypted = excluded.encrypted').run(id, safeStorage.encryptString(key))
  }
  mediaKey(kind: 'drawing' | 'speech', scope: string): string {
    const data = this.readEncrypted(`${kind}:${scope}`)
    if (!data && scope.startsWith('compatible:')) return ''
    if (!data) throw new Error('请在全局设置中保存此服务的 API Key。')
    requireEncryption()
    return safeStorage.decryptString(data)
  }
  hasSearch(provider: 'tavily' | 'exa'): boolean {
    return !!this.db.prepare('SELECT id FROM credentials WHERE id = ?').get(`search:${provider}`)
  }
  saveSearch(provider: 'tavily' | 'exa', key: string): void {
    if (!key) { this.db.prepare('DELETE FROM credentials WHERE id = ?').run(`search:${provider}`); return }
    requireEncryption()
    this.db.prepare('INSERT INTO credentials VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET encrypted = excluded.encrypted').run(`search:${provider}`, safeStorage.encryptString(key))
  }
  searchKey(provider: 'tavily' | 'exa'): string {
    requireEncryption()
    const row = this.db.prepare('SELECT encrypted FROM credentials WHERE id = ?').get(`search:${provider}`) as { encrypted: Buffer } | undefined
    if (!row) throw new Error('搜索服务未配置 Key')
    try { return safeStorage.decryptString(row.encrypted) } catch { throw new Error('搜索 Key 无法解密，请重新保存') }
  }
  importLegacy(source: Database.Database, connections: GlobalConnection[]): void {
    if (!source.prepare("SELECT name FROM sqlite_master WHERE name='credentials'").get()) return
    const rows = source.prepare('SELECT id, encrypted FROM credentials').all() as { id: string; encrypted: Buffer }[]
    this.db.transaction(() => {
      if (rows.length) requireEncryption()
      for (const row of rows) {
        const clear = safeStorage.decryptString(row.encrypted)
        this.db.prepare('INSERT OR IGNORE INTO credentials VALUES (?, ?)').run(row.id, safeStorage.encryptString(clear))
      }
      for (const connection of connections) {
        const provider = connectionProvider(connection, 'credential')
        if (provider.kind === 'chatgpt-subscription' || isKeyless(provider) || this.has(provider, connection.id)) continue
        const encrypted = this.readEncrypted(legacyCredentialId(provider))
        if (encrypted) this.save(provider, safeStorage.decryptString(encrypted), connection.id)
      }
    })()
    source.exec('DROP TABLE credentials')
  }
  requestOptions(provider: ProviderSettings, connectionId: string): Pick<ExecuteInput['options'], 'apiKey' | 'headers'> {
    if (provider.kind === 'chatgpt-subscription') throw new Error('请通过 ChatGPT 订阅连接发起请求')
    if (usesVertexAdc(provider)) return {}
    if (isKeyless(provider)) {
      // SDK 构造器要求非空 key，但真正的 HTTP 请求显式移除 Authorization。
      return { apiKey: 'unused', headers: { Authorization: null } }
    }
    const encrypted = this.readEncrypted(`connection:${connectionId}`)
    if (!encrypted) throw new Error('当前接口尚未保存凭据')
    requireEncryption()
    try { return { apiKey: safeStorage.decryptString(encrypted) } }
    catch { throw new Error('无法解密已保存凭据，请重新输入 API Key 并保存。未改用明文或自动发起请求。') }
  }
}
