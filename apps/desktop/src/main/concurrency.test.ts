import { describe, expect, it, vi } from 'vitest'
import { ConcurrencyLimiter, KeyedConcurrencyLimiter } from './concurrency'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('异步并发限流器', () => {
  it('按上限限制并发数并按先进先出顺序放行', async () => {
    const limiter = new ConcurrencyLimiter(2)
    const signal = new AbortController().signal
    const gates = [deferred(), deferred(), deferred()]
    const started: number[] = []

    const tasks = gates.map((gate, index) => limiter.run(signal, async () => {
      started.push(index)
      await gate.promise
      return index
    }))

    await Promise.resolve()
    expect(started).toEqual([0, 1])

    gates[0].resolve()
    await vi.waitFor(() => expect(started).toEqual([0, 1, 2]))

    gates[1].resolve()
    gates[2].resolve()
    expect(await Promise.all(tasks)).toEqual([0, 1, 2])
    expect(limiter.idle).toBe(true)
  })

  it('排队等待期间取消会立刻退出且不占槽位', async () => {
    const limiter = new ConcurrencyLimiter(1)
    const firstGate = deferred()
    const started: string[] = []
    const t1 = limiter.run(new AbortController().signal, async () => {
      started.push('t1')
      await firstGate.promise
    })

    const cancelSecond = new AbortController()
    const t2 = limiter.run(cancelSecond.signal, async () => {
      started.push('t2')
    })
    const t3 = limiter.run(new AbortController().signal, async () => {
      started.push('t3')
    })

    cancelSecond.abort()
    await expect(t2).rejects.toThrow()
    firstGate.resolve()
    await Promise.all([t1, t3])
    expect(started).toEqual(['t1', 't3'])
    expect(limiter.idle).toBe(true)
  })

  it('按键隔离并发上限：本地单槽与云端并发互不阻塞', async () => {
    const limiter = new KeyedConcurrencyLimiter()
    const signal = new AbortController().signal
    const localGate = deferred()
    const cloudGates = [deferred(), deferred()]
    const started: string[] = []

    const local1 = limiter.run('local:a', 1, signal, async () => { started.push('local-1'); await localGate.promise })
    const local2 = limiter.run('local:a', 1, signal, async () => { started.push('local-2') })
    const cloud1 = limiter.run('cloud:b', 2, signal, async () => { started.push('cloud-1'); await cloudGates[0].promise })
    const cloud2 = limiter.run('cloud:b', 2, signal, async () => { started.push('cloud-2'); await cloudGates[1].promise })

    await Promise.resolve()
    expect(started).toEqual(['local-1', 'cloud-1', 'cloud-2'])

    cloudGates[0].resolve()
    cloudGates[1].resolve()
    await Promise.all([cloud1, cloud2])
    expect(started).toEqual(['local-1', 'cloud-1', 'cloud-2'])

    localGate.resolve()
    await Promise.all([local1, local2])
    expect(started).toEqual(['local-1', 'cloud-1', 'cloud-2', 'local-2'])
  })
})
