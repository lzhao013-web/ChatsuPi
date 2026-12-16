import { describe, expect, it } from 'vitest'
import { reorderList } from '../components/ui/use-list-reorder'

describe('reorderList', () => {
  const base = ['a', 'b', 'c', 'd']

  it('moves earlier items after or before a later target', () => {
    expect(reorderList(base, 0, 2, 'after')).toEqual(['b', 'c', 'a', 'd'])
    expect(reorderList(base, 0, 2, 'before')).toEqual(['b', 'a', 'c', 'd'])
  })

  it('moves later items before or after an earlier target', () => {
    expect(reorderList(base, 3, 1, 'before')).toEqual(['a', 'd', 'b', 'c'])
    expect(reorderList(base, 3, 1, 'after')).toEqual(['a', 'b', 'd', 'c'])
  })

  it('returns the original reference for no-op or out-of-range drops', () => {
    expect(reorderList(base, 0, 1, 'before')).toBe(base)
    expect(reorderList(base, 1, 0, 'after')).toBe(base)
    expect(reorderList(base, 2, 2, 'before')).toBe(base)
    expect(reorderList(base, -1, 2, 'after')).toBe(base)
    expect(reorderList(base, 0, 9, 'after')).toBe(base)
  })
})
