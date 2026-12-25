import { expect, it, vi } from 'vitest'
import { regexBatchLimit, regexInputLimit, regexOutputLimit, type RegexRequest, type RegexResult, type RuntimeRegexRule } from '@chatsupi/core/regex-contracts'
import { createHistoryRegex, displayRules } from './display-regex'

const rule: RuntimeRegexRule = { id: 'a', origin: '角色', name: '改写', pattern: '甲', replacement: '乙', flags: 'g', enabled: true, target: 'display', minDepth: null, maxDepth: null }

it('同批历史按各自的有效规则处理，追加消息跨过深度边界或改写原文后重新计算', async () => {
  const process = vi.fn(async ({ rules, items }: RegexRequest) => items.map(({ id, text }) => ({ id, steps: [],
    text: rules.reduce((s, r) => s.replaceAll(r.pattern, r.replacement), text) })).reverse())
  const history = createHistoryRegex(process)
  const rules = [rule, { ...rule, id: 'b', pattern: '乙', replacement: '丙', minDepth: 3 }]
  const read = async (text: string, depth: number) => (await history(text, depth, displayRules(rules, depth))).text
  expect(await Promise.all([read('甲一', 0), read('甲二', 1), read('甲一', 2)])).toEqual(['乙一', '乙二', '乙一'])
  expect(process).toHaveBeenCalledTimes(1)
  expect(process.mock.calls[0][0].items).toHaveLength(2)
  expect(await read('甲一', 1)).toBe('乙一')
  expect(process).toHaveBeenCalledTimes(1)
  expect(await read('甲一', 3)).toBe('丙一')
  expect(await read('甲三', 3)).toBe('丙三')
  rules[1].replacement = '丁'
  expect(await read('甲三', 3)).toBe('丁三')
})

it('超长原文不拖累同批的其他消息，每批都能容纳最大合法输出', async () => {
  const history = createHistoryRegex(async ({ items }) => {
    if (items.some(item => item.text.length > regexInputLimit)) throw new Error('输入过长')
    if (items.length * regexOutputLimit > regexBatchLimit) throw new Error('可能超限')
    return items.map(item => ({ ...item, steps: [] }))
  })
  const read = (text: string) => history(text, 0, displayRules([rule], 0))
  const good = Array.from({ length: 17 }, (_, i) => read(`消息${i}`))
  await expect(read('甲'.repeat(regexInputLimit + 1))).rejects.toThrow('输入过长')
  expect((await Promise.all(good)).at(-1)?.text).toBe('消息16')
})

it('停止或超时的结果不进入缓存，空替换结果可以复用', async () => {
  const process = vi.fn(async ({ items }: RegexRequest): Promise<RegexResult[]> => items.map(({ id }) => ({ id, text: '', steps: [] })))
  process.mockResolvedValueOnce([{ id: '0', text: '甲', steps: [], error: '正则处理已停止' }])
  const history = createHistoryRegex(process)
  const read = () => history('甲', 0, displayRules([{ ...rule, replacement: '' }], 0))
  expect((await read()).error).toContain('停止')
  expect((await read()).text).toBe('')
  expect((await read()).text).toBe('')
  expect(process).toHaveBeenCalledTimes(2)
})
