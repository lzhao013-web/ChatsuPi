import { randomUUID } from 'node:crypto'
import { safeStorage } from 'electron'
import { assistantDisplay, executeOnce, formatRunLimit, requestFields } from '@chatsupi/core/pi'
import type { ProbeEvent, ProbeState, SaveProbe } from '@chatsupi/core/contracts'
import { dependencies } from '../../package.json'
import { catalog, compileProbe, initialConfig, logModelFailure, resolveProvider } from './provider'
import { ProbeStore } from './store'
import type { Credentials } from './credentials'

const errors = {
  provider: '供应商返回错误。请检查模型、地址、凭据或该历史形态的支持情况。原始错误未保存，以免泄露鉴权信息。',
  execution: '执行失败。请检查网络与接入配置。原始错误未保存，以免泄露鉴权信息。',
  'unsupported-response': '收到本版不支持的响应（例如工具调用），未执行工具或发起第二次请求。',
  'output-limit': '模型达到本次输出长度上限，已保留收到的内容。未自动重试。',
}

export class ProbeService {
  private active: { id: string; controller: AbortController; done: Promise<void> } | null = null

  constructor(
    private readonly store: ProbeStore,
    private readonly emit: (event: ProbeEvent) => void,
    private readonly onFatal: () => void,
    private readonly credentials: Credentials,
  ) {}

  load(): ProbeState {
    const config = this.store.config() ?? initialConfig
    const history = this.store.history(null)
    return {
      config,
      hasCredential: this.credentials.has(config.provider),
      encryptionAvailable: safeStorage.isEncryptionAvailable(),
      versions: { electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome, pi: dependencies['@earendil-works/pi-ai'] },
      models: catalog,
      records: history.records, historyNext: history.next,
    }
  }

  history(before: string | null) { return this.store.history(before) }

  save(input: SaveProbe): ProbeState {
    resolveProvider(input.config)
    this.store.db.transaction(() => {
      if (input.apiKey !== undefined) this.credentials.save(input.config.provider, input.apiKey)
      this.store.save(input.config)
    })()
    return this.load()
  }

  start(): { runId: string } {
    if (this.active) throw new Error('已有活动运行，请等待结束')
    const config = this.store.config()
    if (!config) throw new Error('请先保存验证设置')
    const auth = this.credentials.requestOptions(config.provider)
    const { model, streamFn } = resolveProvider(config)
    const messages = compileProbe(config, model)
    const runId = randomUUID()
    const controller = new AbortController()
    this.store.begin(runId, JSON.stringify({ provider: config.provider, maxTokens: config.maxTokens, capabilities: config.capabilities, messages }, null, 2))
    // 延迟到下一个微任务，先建立活动运行身份。事件只更新 UI，最终结果仅在 await 后提交。
    const done = Promise.resolve().then(async () => {
      try {
        const result = await executeOnce({
          model, messages, streamFn, signal: controller.signal,
          options: {
            ...auth, maxTokens: config.maxTokens,
            onPayload: (payload) => {
              this.store.payload(runId, requestFields(payload))
              return undefined
            },
          },
          onEvent: (event) => {
            if (!controller.signal.aborted && (event.type === 'message_update' || event.type === 'message_end') && event.message.role === 'assistant') {
              this.emit({ type: 'text', runId, text: assistantDisplay(event.message).text })
            }
          },
          onFailure: (diagnostic) => logModelFailure(config.provider, diagnostic),
        })
        this.store.finish(runId, result.status, result.text, result.status === 'failed' ? result.error === 'limit' ? formatRunLimit(result.limit) : errors[result.error] : null)
        this.emit({ type: 'finished', runId, record: this.store.record(runId) })
      } finally {
        this.active = null
      }
    })
    this.active = { id: runId, controller, done }
    // 存储或事件交接失败属于应用故障，不将其伪装为模型失败。让主进程统一报告。
    void done.catch(this.onFatal)
    return { runId }
  }

  stop(runId: string): void {
    if (!this.active || this.active.id !== runId) throw new Error('指定运行当前未活动')
    this.active.controller.abort()
  }

  async shutdown(): Promise<void> {
    if (this.active) {
      this.active.controller.abort()
      await this.active.done
    }
  }
}
