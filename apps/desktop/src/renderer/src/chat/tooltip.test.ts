import { describe, expect, it } from 'vitest'
import { computeTooltipPosition, tooltipProps } from '../components/ui/tooltip'

describe('tooltip', () => {
  it('generates data attributes without emitting undefined keys', () => {
    expect(tooltipProps(null)).toEqual({})
    expect(tooltipProps({ label: '会话设置', side: 'bottom' })).toEqual({
      'data-tooltip': '会话设置',
      'data-tooltip-side': 'bottom',
    })
    expect(tooltipProps({ label: '切换世界书', detail: '本轮已生效 3 条', shortcut: 'Ctrl+K', side: 'top' })).toEqual({
      'data-tooltip': '切换世界书',
      'data-tooltip-detail': '本轮已生效 3 条',
      'data-tooltip-shortcut': 'Ctrl+K',
      'data-tooltip-side': 'top',
    })
  })

  it('positions below anchor by default and clamps horizontally inside viewport', () => {
    const pos = computeTooltipPosition(
      { left: 780, top: 12, width: 36, height: 36 },
      { width: 140, height: 30 },
      { width: 800, height: 600 },
      'bottom',
    )
    expect(pos).toEqual({ left: 652, top: 56, side: 'bottom' })
  })

  it('flips from bottom to top near viewport bottom and from top to bottom near viewport top', () => {
    const flippedUp = computeTooltipPosition(
      { left: 200, top: 560, width: 36, height: 36 },
      { width: 120, height: 30 },
      { width: 800, height: 600 },
      'bottom',
    )
    expect(flippedUp).toEqual({ left: 158, top: 522, side: 'top' })

    const flippedDown = computeTooltipPosition(
      { left: 10, top: 8, width: 36, height: 36 },
      { width: 120, height: 30 },
      { width: 800, height: 600 },
      'top',
    )
    expect(flippedDown).toEqual({ left: 8, top: 52, side: 'bottom' })
  })
})
