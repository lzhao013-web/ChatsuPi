import { z } from 'zod'
import { mediaBaseUrl } from './media-endpoint'
import type { AvailableModel } from './model'
import type { ModelCatalog } from './drawing-capabilities'
import type { RouterSpeechCatalog } from './speech-capabilities'

export const mediaModelTarget = z.union([
  z.strictObject({ kind: z.literal('drawing'), provider: z.enum(['seedream', 'siliconflow', 'openai', 'google', 'qwen', 'openrouter']) }),
  z.strictObject({ kind: z.literal('drawing'), provider: z.literal('comfy'), port: z.int().min(1).max(65535), nodeClass: z.string().regex(/^[a-zA-Z0-9_]{1,128}$/), field: z.string().regex(/^[a-zA-Z0-9_]{1,128}$/) }),
  z.strictObject({ kind: z.literal('speech'), provider: z.enum(['openai', 'elevenlabs', 'minimax', 'openrouter', 'siliconflow', 'google']) }),
  z.strictObject({ kind: z.enum(['drawing', 'speech']), provider: z.literal('compatible'), baseUrl: mediaBaseUrl, gemini: z.literal(true).optional() }),
  z.strictObject({ kind: z.literal('speech'), provider: z.literal('local'), baseUrl: mediaBaseUrl }),
])
export type MediaModelTarget = z.infer<typeof mediaModelTarget>
export interface MediaModel extends AvailableModel { unavailable?: string; catalog?: ModelCatalog; speechCatalog?: RouterSpeechCatalog }
export interface MediaModelsApi {
  list(id: string, target: MediaModelTarget): Promise<MediaModel[]>
  cancel(id: string): Promise<void>
}
