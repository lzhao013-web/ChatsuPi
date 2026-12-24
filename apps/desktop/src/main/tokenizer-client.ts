import { Worker } from 'node:worker_threads'
import type { TokenExecutor, TokenReply, TokenRequest } from './tokenizer-engine'

export class TokenizerClient {
  private worker?: Worker
  private closed = false
  private sequence = 0
  private readonly pending = new Map<number, { resolve: (counts: number[]) => void; reject: (error: Error) => void }>()

  constructor(private readonly directory: string) {}

  private start() {
    const worker = new Worker(new URL('./tokenizer-worker.js', import.meta.url), { workerData: this.directory })
    worker.on('message', (reply: TokenReply) => {
      const task = this.pending.get(reply.id)
      this.pending.delete(reply.id)
      if ('error' in reply) task?.reject(new Error(reply.error))
      else task?.resolve(reply.counts)
    })
    const failed = () => {
      if (this.worker !== worker) return
      this.worker = undefined
      for (const task of this.pending.values()) task.reject(new Error('本地分词线程已停止'))
      this.pending.clear()
    }
    worker.once('error', failed)
    worker.once('exit', failed)
    return worker
  }

  execute: TokenExecutor = async job => {
    if (this.closed) throw new Error('应用正在退出')
    const worker = this.worker ??= this.start()
    const id = ++this.sequence
    return new Promise<number[]>((resolve, reject) => {
      worker.postMessage({ id, job } satisfies TokenRequest)
      this.pending.set(id, { resolve, reject })
    })
  }

  async close() {
    this.closed = true
    await this.worker?.terminate()
  }
}
