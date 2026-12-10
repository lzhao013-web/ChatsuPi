import type { AppearancePalette } from '@chatsupi/core/appearance'

export type PaletteMode = 'light' | 'dark'
export const defaultPaletteSeeds = { accent: '#f0b849', base: '#d8bc8d' }

export const palettePresets: readonly { id: string; name: string; palette?: AppearancePalette }[] = [
  { id: 'amber', name: '暖金' },
  { id: 'celadon', name: '天青汝窑', palette: { accent: '#3b7368', base: '#cfe0da' } },
  { id: 'wisteria', name: '月影紫藤', palette: { accent: '#655687', base: '#dad5e8' } },
]

export function isSamePalette(a?: AppearancePalette, b?: AppearancePalette): boolean {
  return a?.accent === b?.accent && a?.base === b?.base
}

const channels = (hex: string) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16))
function mix(base: string, tint: string, amount: number): string {
  const target = channels(tint)
  return '#' + channels(base).map((value, index) =>
    Math.round(value + (target[index] - value) * amount).toString(16).padStart(2, '0')).join('')
}
function pureTone(hex: string): string {
  const rgb = channels(hex), min = Math.min(...rgb), max = Math.max(...rgb)
  if (max - min < 6) return hex
  return '#' + rgb.map((value) => Math.round(((value - min) / (max - min)) * 255).toString(16).padStart(2, '0')).join('')
}
const alpha = (hex: string, opacity: number) => `rgb(${channels(hex).join(' ')} / ${opacity})`

export function paletteContrast(a: string, b: string): number {
  const luminance = (hex: string) => channels(hex).reduce((sum, value, index) => {
    const channel = value / 255
    return sum + [.2126, .7152, .0722][index] * (channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
  }, 0)
  const first = luminance(a), second = luminance(b)
  return (Math.max(first, second) + .05) / (Math.min(first, second) + .05)
}

function readable(seed: string, toward: string, surfaces: string[], minimum: number, fallback = toward): string {
  const solve = (from: string, target: string) => {
    if (surfaces.every((surface) => paletteContrast(from, surface) >= minimum)) return from
    let low = 0, high = 1
    for (let step = 0; step < 12; step++) {
      const middle = (low + high) / 2
      if (surfaces.every((surface) => paletteContrast(mix(from, target, middle), surface) >= minimum)) high = middle
      else low = middle
    }
    return mix(from, target, high)
  }
  const tinted = solve(seed, toward)
  return fallback !== toward && !surfaces.every((surface) => paletteContrast(tinted, surface) >= minimum)
    ? solve(tinted, fallback)
    : tinted
}

function neutralSurfaces(base: string, mode: PaletteMode) {
  const dark = mode === 'dark'
  const baseTone = mix(base, pureTone(base), dark ? .32 : .22)
  const target = dark ? mix('#121212', baseTone, .14) : mix('#ffffff', baseTone, .24)
  const tint = (light: string, night: string, strength: number) => mix(dark ? night : light, target, strength)
  return {
    background: tint('#fbfaf8', '#151515', dark ? .50 : .28),
    surface: tint('#ffffff', '#1e1e1e', dark ? .50 : .14),
    muted: tint('#f4f2ee', '#252525', dark ? .52 : .38),
    overlay: tint('#fefdfc', '#212121', dark ? .50 : .20),
    wash: tint('#fcfbf8', '#121212', dark ? .50 : .28),
  }
}

export function paletteWindowBackground(palette: AppearancePalette | undefined, mode: PaletteMode): string {
  return palette?.base ? neutralSurfaces(palette.base, mode).background : mode === 'dark' ? '#181512' : '#fbf8f1'
}

export function paletteImageWash(palette: AppearancePalette | undefined, mode: PaletteMode): string | undefined {
  return palette?.base ? channels(neutralSurfaces(palette.base, mode).wash).join(' ') : undefined
}

export function paletteVariables(palette: AppearancePalette | undefined, mode: PaletteMode, onDarkImage = false): Record<`--${string}`, string> {
  const dark = mode === 'dark'
  const base = palette?.base
  const neutral = base ? neutralSurfaces(base, mode) : undefined
  const surface = neutral?.surface ?? (onDarkImage ? '#231f1b' : dark ? '#221e1a' : '#fffdf9')
  const muted = neutral?.muted ?? (onDarkImage ? '#2c2620' : dark ? '#29241f' : '#f4efe4')
  const overlay = neutral?.overlay ?? (dark ? '#24201b' : '#fffdf7')
  const background = neutral?.background ?? paletteWindowBackground(undefined, mode)
  const ink = dark ? '#fcfcfc' : '#131313'
  const edgeSurfaces = [background, surface, muted, overlay]
  const result: Record<`--${string}`, string> = {}

  if (neutral && base) {
    const { wash } = neutral
    const baseTone = mix(base, pureTone(base), dark ? .32 : .22)
    const text = mix(dark ? '#eceaea' : '#2c2926', pureTone(base), .04)
    const secondaryText = readable(mix(dark ? '#a6a29e' : '#6c6660', baseTone, .12), ink, edgeSurfaces, 5.2)
    const inputEdge = readable(mix(dark ? '#767472' : '#84807c', baseTone, .16), ink, edgeSurfaces, 3.25)
    const hairline = mix(surface, text, dark ? .14 : .11)
    const composerEdge = mix(surface, text, dark ? .20 : .17)
    const glint = dark ? alpha(text, .07) : alpha(surface, .86)
    Object.assign(result, {
      '--background': background,
      '--foreground': text,
      '--muted-foreground': secondaryText,
      '--glass-muted-foreground': dark && onDarkImage ? text : secondaryText,
      '--navigation-action': secondaryText,
      '--action-foreground': secondaryText,
      '--border': hairline,
      '--input-border': inputEdge,
      '--composer-border': composerEdge,
      '--composer-border-hover': mix(composerEdge, text, .24),
      '--surface': surface,
      '--surface-muted': muted,
      '--surface-panel': alpha(surface, dark ? .88 : .89),
      '--surface-navigation': alpha(muted, onDarkImage ? .70 : .62),
      '--surface-chat': alpha(surface, .48),
      '--surface-context': alpha(muted, onDarkImage ? .76 : .62),
      '--surface-overlay': overlay,
      '--surface-navigation-on-image': alpha(muted, .82),
      '--surface-inset-highlight': glint,
      '--glass-highlight': glint,
      '--code-background': muted,
      '--code-inline': mix(muted, text, .065),
      '--background-tint': mix(background, baseTone, dark ? .06 : .08),
      '--background-shade': alpha(mix(background, baseTone, .16), .58),
      '--shadow-rgb': channels(mix('#000000', baseTone, dark ? .05 : .28)).join(' '),
      '--backdrop': alpha(mix('#080808', baseTone, .10), dark ? .62 : .3),
      '--scrollbar-thumb': inputEdge,
      '--scrollbar-thumb-hover': mix(inputEdge, text, .18),
      '--scrollbar-thumb-active': mix(inputEdge, text, .35),
      '--bg-text-halo': alpha(wash, .94),
      '--bg-text-halo-wide': alpha(wash, .63),
      '--bg-scrim-soft': alpha(wash, dark ? .36 : .44),
      '--bg-scrim-mid': alpha(wash, dark ? .16 : .20),
      '--portrait-fade': alpha(wash, .95),
      '--blockquote-foreground': secondaryText,
    })
  }

  const seed = palette?.accent
  if (seed) {
    const accentVivid = mix(seed, pureTone(seed), .32)
    const buttonSeed = mix(seed, '#ffffff', dark ? .08 : .02)
    const whiteText = paletteContrast(buttonSeed, '#fffdf9') > paletteContrast(buttonSeed, '#17151a')
    const buttonInk = whiteText ? '#fffdf9' : '#17151a'
    // 选与用户原色更搭的前景，并为高光和悬停留出对比度余量。
    const fill = readable(buttonSeed, whiteText ? '#000000' : '#ffffff', [buttonInk], 5.8)
    const softTint = dark ? mix(seed, accentVivid, .25) : mix('#ffffff', accentVivid, .44)
    const selected = dark ? mix(muted, softTint, .24) : mix(surface, softTint, .25)
    const selectedHover = dark ? mix(muted, softTint, .34) : mix(surface, softTint, .36)
    const liftTarget = dark ? mix('#fcfcfc', accentVivid, .24) : mix('#131313', accentVivid, .16)
    const selectedText = readable(seed, liftTarget, [...edgeSurfaces, selected, selectedHover], 5.2, ink)
    const softBorder = mix(muted, selectedText, dark ? .34 : .26)
    const quoteTint = dark ? .08 : .09
    const readingSurfaces = [...edgeSurfaces, ...edgeSurfaces.map((color) => mix(color, fill, quoteTint))]
    const readingInk = neutral ? result['--foreground'] : onDarkImage ? '#efe8dc' : dark ? '#e7dfd3' : '#362f28'
    const dialogueSeed = mix(seed, dark ? mix('#ffffff', accentVivid, .36) : readingInk, dark ? .40 : .15)
    const dialogue = readable(dialogueSeed, liftTarget, readingSurfaces, 5.0, ink)
    const dialogueEmphasis = readable(mix(dialogue, ink, .20), ink, readingSurfaces, 5.2)
    const dialogueOnImageSeed = mix(seed, dark ? mix('#ffffff', accentVivid, .52) : readingInk, dark ? .54 : .38)
    const dialogueOnImage = readable(dialogueOnImageSeed, liftTarget, readingSurfaces, 7.0, ink)
    const dialogueOnImageEmphasis = readable(mix(dialogueOnImage, ink, .22), ink, readingSurfaces, 7.5, ink)
    const quoteStart = mix(surface, fill, quoteTint)
    const quoteEnd = mix(background, fill, quoteTint * .5)
    Object.assign(result, {
      '--brand-accent': fill,
      '--accent-strong': selectedText,
      '--primary-foreground': buttonInk,
      '--primary-button-highlight': alpha('#ffffff', whiteText ? .10 : .22),
      '--primary-button-glint': alpha('#ffffff', whiteText ? .18 : .42),
      '--primary-button-shade': alpha(mix(fill, '#000000', .58), .09),
      '--primary-button-shadow': alpha(mix(fill, '#000000', .22), dark ? .24 : .20),
      '--primary-button-edge': whiteText ? alpha(mix(fill, '#000000', .35), dark ? .32 : .18) : 'transparent',
      '--primary': selectedText,
      '--primary-hover': mix(selectedText, ink, .19),
      '--primary-soft': selected,
      '--primary-soft-foreground': selectedText,
      '--primary-soft-hover': selectedHover,
      '--selection': selectedHover,
      '--selection-foreground': selectedText,
      '--accent-border': softBorder,
      '--user-message': onDarkImage ? alpha(selected, .92) : selected,
      '--user-message-sheen': alpha(fill, dark ? .07 : .12),
      '--dialogue-foreground': dialogue,
      '--dialogue-emphasis-foreground': dialogueEmphasis,
      '--dialogue-emphasis-underline': alpha(dialogueEmphasis, dark ? .52 : .44),
      '--dialogue-on-image-foreground': dialogueOnImage,
      '--dialogue-on-image-emphasis-foreground': dialogueOnImageEmphasis,
      '--dialogue-on-image-emphasis-underline': alpha(dialogueOnImageEmphasis, dark ? .56 : .48),
      '--blockquote-background': `linear-gradient(135deg, ${alpha(quoteStart, dark ? .86 : .82)}, ${alpha(quoteEnd, dark ? .78 : .68)})`,
      '--blockquote-border': softBorder,
      '--blockquote-ring': alpha(softBorder, .32),
      '--divider-accent': selectedText,
      '--divider-line': softBorder,
      '--background-glow': alpha(fill, dark ? .09 : .12),
      '--background-glow-top': alpha(fill, dark ? .10 : .13),
      '--pill-border': softBorder,
      '--pill-divider': softBorder,
      '--pill-bg': alpha(selected, .72),
      '--pill-bg-open': alpha(selectedHover, .84),
      '--pill-bg-on-image': alpha(selected, .91),
      '--pill-bg-open-on-image': alpha(selectedHover, .94),
      '--title-sweep-accent': selectedText,
    })
  }
  return result
}
