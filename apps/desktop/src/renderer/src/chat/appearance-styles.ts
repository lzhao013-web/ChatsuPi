import type { CSSProperties } from 'react'
import type { VisualLook } from '@chatsupi/core/visuals'
import { defaultPaletteSeeds } from '../../../shared/appearance-palette'
import {
  resolveReadingTypography,
  type AppearancePalette,
  type BodyFont,
  type CodeFont,
  type DialogueFont,
  type EntityAppearance,
  type GlobalAppearance,
  type ReadingTypography,
  type ReadingWidth,
  type ThemeMode,
} from '@chatsupi/core/appearance'

export type BackgroundTone = 'light' | 'dark'
export type BackgroundEffects = { wash: number; blur: number }

export const backgroundDarkLuminanceThreshold = 138
export const defaultBackgroundWash = 0.64

export function applyVisualLook(defaults: EntityAppearance | undefined, look: VisualLook): EntityAppearance | undefined {
  if (!look.portrait && !look.background && !look.palette) return defaults
  return {
    ...defaults, avatar: defaults?.avatar ?? null, cover: defaults?.cover ?? null,
    portrait: look.portrait?.$image ?? defaults?.portrait, background: look.background?.$image ?? defaults?.background,
    palette: look.palette ? { ...defaults?.palette, ...look.palette } : defaults?.palette,
  }
}

export function resolveEntityPalette(global?: AppearancePalette, overrides?: AppearancePalette): AppearancePalette | undefined {
  if (!overrides) return global
  const palette = { ...global, ...overrides }
  // 暖金的默认值表示显式选择内置颜色，省略字段才表示继续跟随全局。
  if (overrides.accent === defaultPaletteSeeds.accent) delete palette.accent
  if (overrides.base === defaultPaletteSeeds.base) delete palette.base
  return palette.accent || palette.base ? palette : undefined
}

export function resolveBackgroundEffects(global?: GlobalAppearance, entity?: EntityAppearance): BackgroundEffects {
  const override = entity?.background ? entity : undefined
  const wash = override?.backgroundWash ?? global?.backgroundWash ?? defaultBackgroundWash
  return { wash, blur: override?.backgroundBlur ?? global?.backgroundBlur ?? 6.5 * wash }
}

export function backgroundEffectStyle({ wash, blur }: BackgroundEffects, washRgb?: string): CSSProperties {
  return {
    '--image-wash-alpha': String(wash), '--image-blur-radius': `${blur}px`,
    ...(washRgb ? { '--image-wash-rgb': washRgb } : {}),
  } as CSSProperties
}

export function resolveEffectiveTheme(theme: ThemeMode | undefined, prefersDark: boolean): 'light' | 'dark' {
  if (theme === 'dark') return 'dark'
  if (theme === 'system') return prefersDark ? 'dark' : 'light'
  return 'light'
}

export function classifyBackgroundLuminance({ data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>): BackgroundTone | null {
  let totalLuma = 0
  let totalWeight = 0
  for (let y = 0; y < height; y++) {
    const ny = (y + 0.5) / height
    const inVerticalReading = ny >= 0.12 && ny <= 0.85
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4
      const alpha = data[offset + 3]
      if (alpha < 16) continue
      const nx = (x + 0.5) / width
      // 聊天正文主要分布在窗口中左区域，为该区域赋予更高权重以避免边缘亮斑误判。
      const regionWeight = inVerticalReading && nx >= 0.2 && nx <= 0.85 ? 2 : 1
      const weight = regionWeight * (alpha / 255)
      const luma = 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2]
      totalLuma += luma * weight
      totalWeight += weight
    }
  }
  if (totalWeight <= 0) return null
  return totalLuma / totalWeight < backgroundDarkLuminanceThreshold ? 'dark' : 'light'
}

export function resolveWorkspaceBackgroundTone(effectiveTheme: 'light' | 'dark', detectedTone: BackgroundTone | null): BackgroundTone {
  if (detectedTone === 'dark' || effectiveTheme === 'dark') return 'dark'
  return 'light'
}

const bodyFontStacks: Record<Extract<BodyFont, string>, string> = {
  default: 'var(--font-sans)',
  'system-sans': "system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif",
  serif: "'Source Han Serif SC', 'Noto Serif CJK SC', 'Songti SC', 'STSong', 'SimSun', Georgia, serif",
}

const dialogueFontStacks: Record<Extract<DialogueFont, string>, string> = {
  wenkai: 'var(--font-character)',
  serif: "'Source Han Serif SC', 'Noto Serif CJK SC', 'Songti SC', 'STSong', 'SimSun', Georgia, serif",
  'match-body': 'var(--reading-font-body)',
}

const codeFontStacks: Record<Extract<CodeFont, string>, string> = {
  'jetbrains-mono': "'JetBrains Mono', var(--font-mono)",
  'system-mono': 'var(--font-mono)',
}

const readingWidths: Record<ReadingWidth, string> = {
  compact: '640px',
  balanced: '760px',
  wide: '880px',
}

function systemFontStack(family: string, fallback: string): string {
  return `"${CSS.escape(family)}", ${fallback}`
}

export function typographyStyleVariables(typography?: ReadingTypography): CSSProperties {
  const resolved = resolveReadingTypography(typography)
  return {
    '--reading-font-body': typeof resolved.bodyFont === 'string'
      ? bodyFontStacks[resolved.bodyFont]
      : systemFontStack(resolved.bodyFont.family, bodyFontStacks.default),
    '--reading-font-dialogue': typeof resolved.dialogueFont === 'string'
      ? dialogueFontStacks[resolved.dialogueFont]
      : systemFontStack(resolved.dialogueFont.family, dialogueFontStacks.wenkai),
    '--reading-font-code': typeof resolved.codeFont === 'string'
      ? codeFontStacks[resolved.codeFont]
      : systemFontStack(resolved.codeFont.family, codeFontStacks['jetbrains-mono']),
    '--reading-font-size': `${resolved.fontSize}px`,
    '--reading-line-height': String(resolved.lineHeight),
    '--chat-content-max-width': readingWidths[resolved.readingWidth],
  } as CSSProperties
}

export function localDateKey(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function formatDateDivider(iso: string, now = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const sameYear = date.getFullYear() === now.getFullYear()
  return sameYear
    ? `${date.getMonth() + 1} 月 ${date.getDate()} 日`
    : `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`
}
