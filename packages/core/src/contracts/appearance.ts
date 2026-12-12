import { z } from 'zod'

export const imageAssetIdSchema = z.uuid()
export const themeModeSchema = z.enum(['light', 'dark', 'system'])
export type ThemeMode = z.infer<typeof themeModeSchema>

const paletteColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i, '请输入六位十六进制颜色（如 #36795b）').toLowerCase()
export const appearancePaletteSchema = z.strictObject({
  accent: paletteColorSchema.optional(),
  base: paletteColorSchema.optional(),
})
export type AppearancePalette = z.infer<typeof appearancePaletteSchema>

export const readingWidthSchema = z.enum(['compact', 'balanced', 'wide'])
export type ReadingWidth = z.infer<typeof readingWidthSchema>

const systemFontSchema = z.strictObject({ family: z.string().min(1) })
export type SystemFont = z.infer<typeof systemFontSchema>

export const bodyFontSchema = z.union([z.enum(['default', 'system-sans', 'serif']), systemFontSchema])
export type BodyFont = z.infer<typeof bodyFontSchema>

export const dialogueFontSchema = z.union([z.enum(['wenkai', 'serif', 'match-body']), systemFontSchema])
export type DialogueFont = z.infer<typeof dialogueFontSchema>

export const codeFontSchema = z.union([z.enum(['jetbrains-mono', 'system-mono']), systemFontSchema])
export type CodeFont = z.infer<typeof codeFontSchema>

export const emphasisStyleSchema = z.enum(['soft-roman', 'soft-kai', 'italic'])
export type EmphasisStyle = z.infer<typeof emphasisStyleSchema>

export const readingTypographySchema = z.object({
  readingWidth: readingWidthSchema.optional(),
  fontSize: z.number().min(13).max(20).optional(),
  lineHeight: z.number().min(1.5).max(2.3).optional(),
  bodyFont: bodyFontSchema.optional(),
  dialogueFont: dialogueFontSchema.optional(),
  codeFont: codeFontSchema.optional(),
  emphasisStyle: emphasisStyleSchema.optional(),
}).strict()
export type ReadingTypography = z.infer<typeof readingTypographySchema>

export const backgroundWashSchema = z.number().min(0).max(1)
export const maxBackgroundBlur = 20
const backgroundBlurSchema = z.number().min(0).max(maxBackgroundBlur)

export const readingLayoutSchema = z.enum(['chat', 'continuous'])
export type ReadingLayout = z.infer<typeof readingLayoutSchema>

export const portraitWidthLimits = { min: 18, max: 40 }
const portraitLayoutSchema = z.strictObject({
  mode: z.enum(['sidecard', 'pinned', 'blend']),
  side: z.enum(['left', 'right']),
  width: z.number().int().min(portraitWidthLimits.min).max(portraitWidthLimits.max),
  opacity: z.number().int().min(10).max(100),
})
export type PortraitLayout = z.infer<typeof portraitLayoutSchema>
export const defaultPortraitLayout: PortraitLayout = { mode: 'sidecard', side: 'right', width: 28, opacity: 90 }

export const entityAppearanceSchema = z.object({
  avatar: imageAssetIdSchema.nullable(),
  cover: imageAssetIdSchema.nullable(),
  portrait: imageAssetIdSchema.nullable().optional(),
  portraitLayout: portraitLayoutSchema.optional(),
  palette: appearancePaletteSchema.optional(),
  typography: readingTypographySchema.optional(),
  readingLayout: readingLayoutSchema.optional(),
  background: imageAssetIdSchema.nullable().optional(),
  backgroundWash: backgroundWashSchema.nullable().optional(),
  backgroundBlur: backgroundBlurSchema.optional(),
}).strict()

export const globalAppearanceSchema = z.object({
  background: imageAssetIdSchema.nullable(),
  backgroundWash: backgroundWashSchema.optional(),
  backgroundBlur: backgroundBlurSchema.optional(),
  theme: themeModeSchema.optional(),
  palette: appearancePaletteSchema.optional(),
  typography: readingTypographySchema.optional(),
}).strict()

export type EntityAppearance = z.infer<typeof entityAppearanceSchema>
export type GlobalAppearance = z.infer<typeof globalAppearanceSchema>
export interface ImageAssetApi {
  importImage: (bytes: Uint8Array) => Promise<string>
  saveImageAs: (id: string) => Promise<boolean>
}
export const maxImageImportBytes = 16 * 1024 * 1024

export const defaultReadingTypography: Required<ReadingTypography> = {
  readingWidth: 'wide',
  fontSize: 15.5,
  lineHeight: 1.82,
  bodyFont: 'default',
  dialogueFont: 'wenkai',
  codeFont: 'jetbrains-mono',
  emphasisStyle: 'soft-roman',
}

export function resolveReadingTypography(typography?: ReadingTypography): Required<ReadingTypography> {
  return {
    readingWidth: typography?.readingWidth ?? defaultReadingTypography.readingWidth,
    fontSize: typography?.fontSize ?? defaultReadingTypography.fontSize,
    lineHeight: typography?.lineHeight ?? defaultReadingTypography.lineHeight,
    bodyFont: typography?.bodyFont ?? defaultReadingTypography.bodyFont,
    dialogueFont: typography?.dialogueFont ?? defaultReadingTypography.dialogueFont,
    codeFont: typography?.codeFont ?? defaultReadingTypography.codeFont,
    emphasisStyle: typography?.emphasisStyle ?? defaultReadingTypography.emphasisStyle,
  }
}

export function appearanceImageIds(appearance: GlobalAppearance | EntityAppearance | undefined): string[] {
  if (!appearance) return []
  const ids: string[] = []
  if ('avatar' in appearance) {
    for (const id of [appearance.avatar, appearance.cover, appearance.portrait, appearance.background]) {
      if (id) ids.push(id)
    }
  } else if (appearance.background) {
    ids.push(appearance.background)
  }
  return ids
}
