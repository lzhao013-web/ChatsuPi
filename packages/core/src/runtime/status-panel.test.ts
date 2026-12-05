import { describe, expect, it } from 'vitest'
import { statusBudget } from './status-panel'

const used = { requests: 1, calls: 0, milliseconds: 10_000 }

describe('状态面板结算预算', () => {
  it('未配置时没有总时限或单次请求时限', () => {
    expect(statusBudget(undefined, used)).toMatchObject({ milliseconds: undefined, requestMilliseconds: undefined })
  })

  it('使用完整的配置剩余时间，不另加固定上限', () => {
    expect(statusBudget({ milliseconds: 240_000, requestMilliseconds: 120_000 }, used))
      .toMatchObject({ milliseconds: 230_000, requestMilliseconds: 120_000 })
    expect(statusBudget({ milliseconds: 10_000 }, used)).toBeNull()
  })
})
