import type { RunStep, RunSummary } from '@chatsupi/core/chat-contracts'

type Usage = NonNullable<RunStep['usage']>

export const inputTokens = (usage: Usage) => usage.input + usage.cacheRead + usage.cacheWrite

export function sessionUsage(steps: readonly RunStep[], executions: readonly Pick<RunSummary, 'id' | 'status' | 'processing'>[]) {
  const succeeded = new Set(executions.filter((run) => run.status === 'succeeded').map((run) => run.id))
  const successfulSteps = steps.filter((step) => succeeded.has(step.runId))
  let input = 0, output = 0, hits = 0, reported = 0, missing = 0
  for (const { usage } of successfulSteps) {
    if (!usage) { missing++; continue }
    reported++
    const tokens = inputTokens(usage)
    input += tokens
    output += usage.output
    hits += usage.cacheRead
  }
  for (const { id, processing } of executions) {
    const aux = processing?.usage
    if (!succeeded.has(id) || !aux) continue
    input += aux.input; output += aux.output; hits += aux.hits; missing += aux.missing; reported += aux.reported
  }
  return { input: reported ? input : null, output: reported ? output : null, missing, reported,
    cacheRate: !missing && input > 0 ? hits / input : null }
}
