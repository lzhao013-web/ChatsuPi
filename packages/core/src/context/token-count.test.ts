import { expect, it, vi } from 'vitest'
import { memoizeTextCounts } from './token-count'

it('分叉、草稿和编辑只计算有变化的整段，长资料和大量历史消息均可复用', async () => {
  const measure = vi.fn(async (texts: string[]) => texts.map(text => text.length))
  const count = memoizeTextCounts(measure)
  const history = Array.from({ length: 4000 }, (_, i) => `正文 ${i}`)
  const input = ['资料'.repeat(50_000), ...history, '工具', '工具', '']
  const expected = input.map(text => text.length)
  expect(await count(input)).toEqual(expected)
  expect(measure).toHaveBeenCalledWith(input.slice(0, -2))
  expect(await count([...input, '草稿'])).toEqual([...expected, 2])
  expect(measure).toHaveBeenLastCalledWith(['草稿'])
  input[50] += '改'
  expect(await count(input)).toEqual(input.map(text => text.length))
  expect(measure).toHaveBeenLastCalledWith([input[50]])
  expect(measure).toHaveBeenCalledTimes(3)
  const other = memoizeTextCounts(async texts => texts.map(() => 99))
  expect(await other([input[0], ''])).toEqual([99, 0])
})

it('同一批或并行请求共用计数，出错后可重新计算', async () => {
  const measure = vi.fn(async (texts: string[]) => texts.map(text => text.length))
  const count = memoizeTextCounts(measure)
  expect(await Promise.all([count(['系统', '一']), count(['一', '系统', '其他'])])).toEqual([[2, 1], [1, 2, 2]])
  expect(measure.mock.calls).toEqual([[['系统', '一']], [['其他']]])
  measure.mockRejectedValueOnce(new Error('失败'))
  await expect(count(['新消息'])).rejects.toThrow('失败')
  expect(await count(['新消息'])).toEqual([3])
})

it('按总字符数和条目数淘汰旧计数，超出预算的单段不挤掉其他消息', async () => {
  const measure = vi.fn(async (texts: string[]) => texts.map(text => text.length))
  const count = memoizeTextCounts(measure, { entries: 3, characters: 6 })
  await count(['甲', '乙', '丙'])
  await count(['甲', '丁'])
  await count(['甲', '乙', '太长的单段不缓存'])
  expect(measure).toHaveBeenLastCalledWith(['乙', '太长的单段不缓存'])
  await count(['甲', '乙', '长资料一段'])
  expect(measure).toHaveBeenLastCalledWith(['长资料一段'])
  await count(['乙', '甲'])
  expect(measure).toHaveBeenLastCalledWith(['甲'])
})
