import { regexBatchLimit, regexInputLimit, regexOutputLimit, type RegexRequest, type RegexResult, type RuntimeRegexRule } from '@chatsupi/core/regex-contracts'

export function displayRules(rules: RuntimeRegexRule[], depth: number) {
  const applicable = rules.filter(rule => rule.enabled && rule.target !== 'context'
    && (rule.minDepth === null || depth >= rule.minDepth) && (rule.maxDepth === null || depth <= rule.maxDepth))
  return { rules: applicable, signature: JSON.stringify(applicable) }
}

type DisplayResult = Pick<RegexResult, 'text' | 'error'>
interface Job {
  text: string
  depth: number
  resolve: (result: DisplayResult) => void
  reject: (error: unknown) => void
}

// 即使每条替换都膨胀到单条输出上限，也不会因合批让原本合法的回复超限。
const batchSize = Math.floor(regexBatchLimit / regexOutputLimit)
const cacheCharacters = 2 * 1024 * 1024

export function createHistoryRegex(process: (request: RegexRequest) => Promise<RegexResult[]>) {
  const groups = new Map<string, Job[]>()
  const pending = new Map<string, Promise<DisplayResult>>()
  const cache = new Map<string, string>()
  let characters = 0

  async function run(rules: RuntimeRegexRule[], jobs: Job[]) {
    const items = jobs.map(({ text, depth }, i) => ({ id: String(i), text, depth }))
    try {
      const results = await process({ rules, scope: 'display', items })
      for (const result of results) jobs[Number(result.id)].resolve(result)
    } catch (cause) { for (const job of jobs) job.reject(cause) }
  }

  return function history(text: string, depth: number, { rules, signature }: ReturnType<typeof displayRules>): Promise<DisplayResult> {
    // 深度只决定哪些规则生效。追加消息后只要有效规则不变，就能复用处理结果。
    const key = `${signature}\n${text}`
    const hit = cache.get(key)
    if (hit !== undefined) {
      cache.delete(key)
      cache.set(key, hit)
      return Promise.resolve({ text: hit })
    }
    const existing = pending.get(key)
    if (existing) return existing
    const result = new Promise<DisplayResult>((resolve, reject) => {
      const job = { text, depth, resolve, reject }
      if (text.length > regexInputLimit) { void run(rules, [job]); return }
      const group = groups.get(signature)
      if (group) { group.push(job); return }
      const jobs = [job]
      groups.set(signature, jobs)
      queueMicrotask(() => {
        groups.delete(signature)
        // 同次提交的行从最近的回复开始处理。
        while (jobs.length) void run(rules, jobs.splice(-batchSize))
      })
    }).then(value => {
      const size = key.length + value.text.length
      if (!value.error && size <= cacheCharacters) {
        characters += size
        cache.set(key, value.text)
        while (characters > cacheCharacters || cache.size > 512) {
          const [old, output] = cache.entries().next().value!
          cache.delete(old)
          characters -= old.length + output.length
        }
      }
      return value
    }).finally(() => pending.delete(key))
    pending.set(key, result)
    return result
  }
}
