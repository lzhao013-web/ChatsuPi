/** 按上限控制异步任务并发数。等待期间响应取消信号，拿到执行槽位后才启动业务与超时计时。 */
export class ConcurrencyLimiter {
  private active = 0
  private readonly waiters: (() => void)[] = []

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('并发上限必须为正整数')
  }

  get idle(): boolean {
    return this.active === 0 && this.waiters.length === 0
  }

  async run<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    if (this.active >= this.limit) await this.acquire(signal)
    else this.active += 1
    try {
      signal.throwIfAborted()
      return await work()
    } finally {
      this.release()
    }
  }

  private acquire(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const index = this.waiters.indexOf(grant)
        if (index !== -1) this.waiters.splice(index, 1)
        reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'))
      }
      const grant = () => {
        signal.removeEventListener('abort', onAbort)
        this.active += 1
        resolve()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(grant)
    })
  }

  private release(): void {
    this.active -= 1
    const next = this.waiters.shift()
    if (next) next()
  }
}

/** 按服务/端点键隔离并发池。云端可并行、本地 GPU 保持低并发，池空闲后自动回收。 */
export class KeyedConcurrencyLimiter {
  private readonly pools = new Map<string, ConcurrencyLimiter>()

  async run<T>(key: string, limit: number, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    let pool = this.pools.get(key)
    if (!pool || pool.limit !== limit) {
      pool = new ConcurrencyLimiter(limit)
      this.pools.set(key, pool)
    }
    try {
      return await pool.run(signal, work)
    } finally {
      if (this.pools.get(key) === pool && pool.idle) this.pools.delete(key)
    }
  }
}
