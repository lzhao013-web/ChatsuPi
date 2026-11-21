import { describe, expect, it } from 'vitest'
import { classifyBackgroundLuminance, resolveWorkspaceBackgroundTone } from './appearance-styles'

function solidRgba(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = r
    data[offset + 1] = g
    data[offset + 2] = b
    data[offset + 3] = a
  }
  return data
}

describe('background luminance tone classification', () => {
  it('classifies dark and light solid images accurately', () => {
    expect(classifyBackgroundLuminance(solidRgba(8, 8, 36, 41, 54), 8, 8)).toBe('dark')
    expect(classifyBackgroundLuminance(solidRgba(8, 8, 224, 219, 206), 8, 8)).toBe('light')
  })

  it('weights the central reading area over bright corners', () => {
    const width = 10
    const height = 10
    // 边缘偏亮，但中左阅读区偏暗时仍判定为暗调背景。
    const data = solidRgba(width, height, 215, 215, 215)
    for (let y = 1; y < 9; y++) {
      for (let x = 2; x < 9; x++) {
        const offset = (y * width + x) * 4
        data[offset] = 52
        data[offset + 1] = 58
        data[offset + 2] = 70
      }
    }
    expect(classifyBackgroundLuminance(data, width, height)).toBe('dark')
  })

  it('returns null for fully transparent or invalid buffers', () => {
    expect(classifyBackgroundLuminance(solidRgba(4, 4, 255, 255, 255, 0), 4, 4)).toBeNull()
    expect(classifyBackgroundLuminance(new Uint8ClampedArray(0), 0, 0)).toBeNull()
  })

  it('resolves workspace tone so dark images use dark scrim even in light theme', () => {
    expect(resolveWorkspaceBackgroundTone('light', 'dark')).toBe('dark')
    expect(resolveWorkspaceBackgroundTone('light', 'light')).toBe('light')
    expect(resolveWorkspaceBackgroundTone('light', null)).toBe('light')
    expect(resolveWorkspaceBackgroundTone('dark', 'light')).toBe('dark')
    expect(resolveWorkspaceBackgroundTone('dark', 'dark')).toBe('dark')
    expect(resolveWorkspaceBackgroundTone('dark', null)).toBe('dark')
  })
})
