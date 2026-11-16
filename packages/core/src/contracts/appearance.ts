import { z } from 'zod'

export const imageAssetIdSchema = z.uuid()
export const entityAppearanceSchema = z.object({ avatar: imageAssetIdSchema.nullable(), cover: imageAssetIdSchema.nullable() }).strict()
export const globalAppearanceSchema = z.object({ background: imageAssetIdSchema.nullable() }).strict()
export type EntityAppearance = z.infer<typeof entityAppearanceSchema>
export type GlobalAppearance = z.infer<typeof globalAppearanceSchema>
export interface ImageAssetApi { importImage: (bytes: Uint8Array) => Promise<string> }
export const maxImageImportBytes = 16 * 1024 * 1024
