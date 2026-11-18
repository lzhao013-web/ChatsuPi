import type { RunStep, RunSummary } from '@chatsupi/core/chat-contracts'

type Usage = NonNullable<RunStep['usage']>

export const inputTokens = (usage: Usage) => usage.input + usage.cacheRead + usage.cacheWrite
export const hasCacheRead = (usage: Usage) => usage.cacheReadReported || usage.cacheRead > 0

export function sessionUsage(steps: readonly RunStep[], executions: readonly Pick<RunSummary, 'id' | 'status'>[]) {
  const succeeded = new Set(executions.filter((run) => run.status === 'succeeded').map((run) => run.id))
  const successfulSteps = steps.filter((step) => succeeded.has(step.runId))
  let input = 0, output = 0, hits = 0, reported = 0
  for (const { usage } of successfulSteps) {
    if (!usage) continue
    reported++
    const tokens = inputTokens(usage)
    input += tokens
    output += usage.output
    hits += usage.cacheRead
  }
  const missing = successfulSteps.length - reported
  return { input: reported ? input : null, output: reported ? output : null, missing, reported,
    cacheRate: !missing && input > 0 ? hits / input : null }
}
