import { describe, expect, it } from 'vitest'
import { defaultPaletteSeeds } from '../../../shared/appearance-palette'
import { classifyBackgroundLuminance, resolveEntityPalette, resolveWorkspaceBackgroundTone } from './appearance-styles'

it('单聊只覆盖选中的颜色，显式选暖金和跟随全局不同', () => {
  const global = { accent: '#655687', base: '#dad5e8' }
  expect(resolveEntityPalette(global, { base: '#cfe0da' })).toEqual({ accent: global.accent, base: '#cfe0da' })
  expect(resolveEntityPalette(global, { accent: defaultPaletteSeeds.accent })).toEqual({ base: global.base })
  expect(resolveEntityPalette(global, defaultPaletteSeeds)).toBeUndefined()
  expect(resolveEntityPalette(global)).toEqual({ accent: '#655687', base: '#dad5e8' })
})

function solidImage(width: number, height: number, r: number, g: number, b: number, a = 255) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = r
    data[offset + 1] = g
    data[offset + 2] = b
    data[offset + 3] = a
  }
  return { data, width, height }
}

describe('背景色调', () => {
  it('从采样像素识别纯色背景的明暗', () => {
    expect(classifyBackgroundLuminance(solidImage(8, 8, 36, 41, 54))).toBe('dark')
    expect(classifyBackgroundLuminance(solidImage(8, 8, 224, 219, 206))).toBe('light')
  })

  it('阅读区偏暗时不让边缘亮斑反转判定', () => {
    const width = 10
    const height = 10
    // 边缘偏亮，但中左阅读区偏暗时仍判定为暗调背景。
    const image = solidImage(width, height, 215, 215, 215)
    const { data } = image
    for (let y = 1; y < 9; y++) {
      for (let x = 2; x < 9; x++) {
        const offset = (y * width + x) * 4
        data[offset] = 52
        data[offset + 1] = 58
        data[offset + 2] = 70
      }
    }
    expect(classifyBackgroundLuminance(image)).toBe('dark')
  })

  it('透明背景没有可用色调，沿用主题', () => {
    const tone = classifyBackgroundLuminance(solidImage(4, 4, 255, 255, 255, 0))
    expect(tone).toBeNull()
    expect(resolveWorkspaceBackgroundTone('light', tone)).toBe('light')
    expect(resolveWorkspaceBackgroundTone('dark', tone)).toBe('dark')
  })

  it('工作区优先跟随背景图的明暗', () => {
    expect(resolveWorkspaceBackgroundTone('light', 'dark')).toBe('dark')
    expect(resolveWorkspaceBackgroundTone('dark', 'light')).toBe('light')
  })
})
