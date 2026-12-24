import { parentPort, workerData } from 'node:worker_threads'
import { createTokenEngine, type TokenRequest, type TokenReply } from './tokenizer-engine'

const port = parentPort!
const execute = createTokenEngine(workerData)
let queue = Promise.resolve()
port.on('message', ({ id, job }: TokenRequest) => {
  queue = queue.then(async () => {
    try {
      const counts = await execute(job)
      port.postMessage({ id, counts } satisfies TokenReply)
    } catch {
      port.postMessage({ id, error: '本地分词失败' } satisfies TokenReply)
    }
  })
})
