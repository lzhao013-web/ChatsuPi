import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { shell } from 'electron'
import { createModels, ModelsError } from '@earendil-works/pi-ai'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import type { GlobalConnection } from '@chatsupi/core/configuration'
import type { Credentials } from './credentials'
import { modelProxyFetch } from './model-proxy'

const openai = openaiProvider()
const networkCodes = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
])

export function chatGptFetch(proxyUrl: string | undefined): typeof fetch {
  const transport = proxyUrl ? modelProxyFetch(proxyUrl) : fetch
  return (input, init) => transport(input, { ...init, redirect: 'error' })
}

function tokenExchangeMessage(error: unknown, step: 'login' | 'refresh'): string {
  // Pi 的异常可能包含完整响应体。只提取状态码和已知网络错误码，不把异常原文传给 IPC。
  const message = error instanceof Error ? error.message : ''
  const action = step === 'login' ? '浏览器授权已完成，但获取 ChatGPT 登录令牌' : '刷新 ChatGPT 凭据'
  const status = /^OpenAI OAuth token request failed \(([1-5]\d{2})\):/.exec(message)?.[1]
  if (status) return `${action}失败（HTTP ${status}）。请${status === '400' || status === '401' ? '重新登录' : '检查网络和账户授权后重试'}。`
  if (error instanceof Error && error.name === 'TimeoutError') return `${action}超时，请检查网络和超时设置。`
  if (message === 'OpenAI OAuth grant did not include chatgpt.tokens.use.direct') {
    return 'OpenAI 未授予直接使用 ChatGPT 订阅的权限。请确认所选账户支持此授权。'
  }
  if (error instanceof SyntaxError || message.startsWith('OpenAI OAuth token response ')) {
    return 'OpenAI 返回的 ChatGPT 令牌响应无效。请重新登录。'
  }
  const cause = error instanceof Error ? error.cause : undefined
  const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' && networkCodes.has(cause.code) ? cause.code : undefined
  if (code || message === 'fetch failed') {
    return `${action}时网络连接失败${code ? `（${code}）` : ''}。请检查网络和「请求代理」设置，确认能访问 auth.openai.com。`
  }
  return `${action}失败，请检查网络或重新登录。`
}

export class ChatGptSubscription {
  private active?: { connectionId: string; controller: AbortController; done: Promise<void> }

  constructor(private readonly credentials: Credentials, private readonly deviceFile: string, private readonly refreshTimeout: () => number | undefined) {}

  private models(connectionId: string, request?: typeof fetch) {
    const models = createModels({
      credentials: this.credentials.chatGptStore(connectionId),
      // 订阅连接不回退到系统环境中的 OpenAI API Key。
      authContext: { env: async () => undefined, fileExists: async () => false },
    })
    const oauth = openai.auth.oauth!
    models.setProvider({ ...openai, auth: { ...openai.auth, oauth: { ...oauth,
      refresh: (credential) => {
        // SDK 会传入固定的刷新时限。锁内刷新仍独立于调用者取消，但只采用应用的显式配置。
        const milliseconds = this.refreshTimeout()
        const signal = milliseconds === undefined ? new AbortController().signal : AbortSignal.timeout(milliseconds)
        return oauth.refresh(credential, signal, request)
      },
    } } })
    return models
  }

  private deviceId(): string {
    if (existsSync(this.deviceFile)) return readFileSync(this.deviceFile, 'utf8').trim()
    const id = randomUUID()
    writeFileSync(this.deviceFile, id, { mode: 0o600, flag: 'wx' })
    return id
  }

  login({ id: connectionId, proxyUrl }: Pick<GlobalConnection, 'id' | 'proxyUrl'>, timeoutMilliseconds?: number): Promise<void> {
    if (this.active) throw new Error('已有 ChatGPT 登录正在进行，请先完成或取消')
    const controller = new AbortController()
    const timeout = timeoutMilliseconds === undefined ? undefined : AbortSignal.timeout(timeoutMilliseconds)
    const signal = timeout ? AbortSignal.any([controller.signal, timeout]) : controller.signal
    let exchangingToken = false
    const done = this.models(connectionId).login(openai.id, 'oauth', {
      signal,
      // 桌面端只接收本机回调，回调 URL 和授权码都不经过渲染进程。
      prompt: ({ signal: promptSignal = signal }) => new Promise<string>((_resolve, reject) => {
        if (promptSignal.aborted) reject(promptSignal.reason)
        else promptSignal.addEventListener('abort', () => reject(promptSignal.reason), { once: true })
      }),
      notify: (event) => {
        // Pi 在本机回调页显示成功后才报告换取令牌的进度。
        if (event.type === 'progress') { exchangingToken = true; return }
        if (event.type !== 'auth_url' || signal.aborted) return
        const url = new URL(event.url)
        if (url.origin !== 'https://auth.openai.com' || url.username || url.password) {
          controller.abort(new Error('登录地址不合法')); return
        }
        void shell.openExternal(url.href).catch(() => controller.abort(new Error('无法打开系统浏览器')))
      },
    }, { agentName: 'ChatsuPi', getDeviceId: () => this.deviceId(), fetch: chatGptFetch(proxyUrl) }).then(() => {}).catch((error: unknown) => {
      controller.signal.throwIfAborted()
      if (timeout?.aborted) throw new Error(`等待 ChatGPT 授权达到 ${timeoutMilliseconds! / 1000} 秒超时上限，请重新登录`)
      if (error instanceof ModelsError && error.code === 'auth') throw new Error('无法保存 ChatGPT 凭据，请检查系统凭据保护。若已有损坏的凭据，请先断开再登录')
      if (exchangingToken) throw new Error(tokenExchangeMessage(error, 'login'))
      if (error instanceof Error && error.message.startsWith('Port 1455 is in use')) throw new Error('登录端口 1455 已被占用。请关闭其他正在登录的 Pi 或 Codex 客户端，再试一次')
      throw new Error('ChatGPT 登录未完成，请检查系统浏览器、网络及账户授权后重试')
    }).finally(() => { this.active = undefined })
    this.active = { connectionId, controller, done }
    return done
  }

  cancel(connectionId: string): void {
    if (this.active?.connectionId === connectionId) this.active.controller.abort(new Error('已取消 ChatGPT 登录'))
  }

  async disconnect(connectionId: string): Promise<void> {
    if (this.active?.connectionId === connectionId) {
      const { done } = this.active
      this.cancel(connectionId)
      await done.catch(() => {})
    }
    await this.models(connectionId).logout(openai.id)
  }

  async accessToken(connectionId: string, request: typeof fetch, signal?: AbortSignal): Promise<string> {
    const auth = await this.models(connectionId, request).getAuth(openai.id, { signal }).catch((error: unknown) => {
      signal?.throwIfAborted()
      if (error instanceof ModelsError && error.code === 'oauth') throw new Error(tokenExchangeMessage(error.cause, 'refresh'))
      if (error instanceof ModelsError && error.code === 'auth') throw new Error('无法读取或保存 ChatGPT 凭据，请检查系统凭据保护。')
      throw new Error('无法读取或刷新 ChatGPT 凭据，请检查网络或重新登录')
    })
    if (auth?.source !== 'OAuth' || !auth.auth.apiKey) throw new Error('请先登录 ChatGPT 订阅连接')
    return auth.auth.apiKey
  }

  async shutdown(): Promise<void> {
    if (!this.active) return
    this.active.controller.abort(new Error('应用正在退出'))
    await this.active.done.catch(() => {})
  }
}
