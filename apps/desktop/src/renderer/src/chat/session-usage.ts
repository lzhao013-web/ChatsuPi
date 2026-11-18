import type { RunStep } from '@chatsupi/core/chat-contracts'

type Usage = NonNullable<RunStep['usage']>

export const inputTokens = (usage: Usage) => usage.input + usage.cacheRead + usage.cacheWrite
export const hasCacheRead = (usage: Usage) => usage.cacheReadReported || usage.cacheRead > 0

export function sessionUsage(steps: readonly RunStep[]) {
  let input = 0, output = 0, hits = 0, reported = 0, cacheKnown = true
  for (const { usage } of steps) {
    if (!usage) continue
    reported++
    const tokens = inputTokens(usage)
    input += tokens
    output += usage.output
    hits += usage.cacheRead
    if (tokens > 0 && !hasCacheRead(usage)) cacheKnown = false
  }
  const missing = steps.length - reported
  return { input: reported ? input : null, output: reported ? output : null, missing, reported,
    cacheRate: !missing && cacheKnown && input > 0 ? hits / input : null }
}
