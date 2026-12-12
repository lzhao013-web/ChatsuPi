import { expect, it } from 'vitest'
import { isSamePalette, paletteContrast, palettePresets, paletteVariables, paletteWindowBackground } from '../../../shared/appearance-palette'

it('旧配置沿用暖纸和暖墨，只改一个颜色时保留另一部分主题', () => {
  expect(palettePresets.map(({ id, name }) => `${id}:${name}`)).toEqual(['amber:暖金', 'celadon:天青汝窑', 'wisteria:月影紫藤'])
  expect(paletteVariables(undefined, 'light')).toEqual({})
  expect(paletteWindowBackground(undefined, 'light')).toBe('#faf9f6')
  expect(paletteWindowBackground(undefined, 'dark')).toBe('#181512')
  expect(paletteVariables({ accent: '#80a0c0' }, 'light')).not.toHaveProperty('--background')
  const baseOnly = paletteVariables({ base: '#80a0c0' }, 'dark')
  expect(baseOnly).not.toHaveProperty('--brand-accent')
  expect(baseOnly).not.toHaveProperty('--dialogue-foreground')
  expect(baseOnly).toHaveProperty('--action-foreground')
  expect(isSamePalette(undefined, {})).toBe(true)
  expect(isSamePalette({ accent: '#808080' }, { accent: '#808080', base: '#808080' })).toBe(false)
})

it('浅深色、暗图和极端选色仍有可读的表单、正文、对白、焦点与主按钮', () => {
  const samples = ['#000000', '#ffffff', '#ff0000', '#0000ff', '#00ff00', '#ff00ff', '#ffff00', '#808080']
  const choices = [...palettePresets.flatMap(({ palette }) => palette ? [palette] : []),
    ...samples.flatMap((accent) => samples.map((base) => ({ accent, base })))]
  for (const palette of choices) {
    for (const [mode, onDarkImage] of [['light', false], ['dark', false], ['dark', true]] as const) {
      const colors = paletteVariables(palette, mode, onDarkImage)
      const background = paletteWindowBackground(palette, mode)
      const contrast = (a: `--${string}`, b: `--${string}`) => paletteContrast(colors[a], colors[b])
      expect(colors['--background']).toBe(background)
      expect(contrast('--primary-foreground', '--brand-accent')).toBeGreaterThanOrEqual(5.8)
      expect(contrast('--primary-soft-foreground', '--primary-soft')).toBeGreaterThanOrEqual(4.5)
      expect(contrast('--selection-foreground', '--selection')).toBeGreaterThanOrEqual(4.5)
      for (const surface of ['--background', '--surface', '--surface-muted', '--surface-overlay'] as const) {
        expect(contrast('--foreground', surface)).toBeGreaterThanOrEqual(4.5)
        expect(contrast('--muted-foreground', surface)).toBeGreaterThanOrEqual(4.5)
        expect(contrast('--primary', surface)).toBeGreaterThanOrEqual(4.5)
        expect(contrast('--dialogue-foreground', surface)).toBeGreaterThanOrEqual(4.5)
        expect(contrast('--dialogue-emphasis-foreground', surface)).toBeGreaterThanOrEqual(4.5)
        expect(contrast('--dialogue-on-image-foreground', surface)).toBeGreaterThanOrEqual(7)
        expect(contrast('--dialogue-on-image-emphasis-foreground', surface)).toBeGreaterThanOrEqual(7)
        expect(contrast('--input-border', surface)).toBeGreaterThanOrEqual(3)
      }
      expect(colors).not.toHaveProperty('--warning')
      expect(colors).not.toHaveProperty('--danger')
      expect(colors).not.toHaveProperty('--success')
      const quoteAlphas = Array.from(colors['--blockquote-background'].matchAll(/\/\s*([\d.]+)\)/g), (match) => Number(match[1]))
      expect(quoteAlphas).toHaveLength(2)
      for (const value of quoteAlphas) expect(value).toBeGreaterThanOrEqual(.68)
    }
  }
  for (const accent of samples) {
    for (const [mode, onDarkImage] of [['light', false], ['dark', false], ['dark', true]] as const) {
      const colors = paletteVariables({ accent }, mode, onDarkImage)
      const surface = onDarkImage ? '#231f1b' : mode === 'dark' ? '#221e1a' : '#fffefc'
      expect(paletteContrast(colors['--primary-foreground'], colors['--brand-accent'])).toBeGreaterThanOrEqual(5.8)
      expect(paletteContrast(colors['--dialogue-foreground'], surface)).toBeGreaterThanOrEqual(4.5)
    }
  }
})
