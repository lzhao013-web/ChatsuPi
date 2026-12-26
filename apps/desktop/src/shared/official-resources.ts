import { z } from 'zod'
import { entityFileLimit } from '@chatsupi/core/exchange'

// 下载地址只从随应用发布的仓库名和受限的资源标识生成，不接受目录或页面传入的网址。
export const officialRepository = 'lzhao013-web/ChatsuPi'
export const officialTag = 'official-v1'
export const catalogLimit = 1024 * 1024
export const resourceId = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)
export const digest = z.string().regex(/^[a-f0-9]{64}$/)
const label = z.string().trim().min(1)
const item = z.strictObject({
  id: resourceId, kind: z.enum(['entity', 'scene']), name: label.max(120), description: label.max(300),
  features: z.array(label.max(30)).max(6),
})
export const resourceMetadata = item.extend({ version: z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/) })
const ready = resourceMetadata.extend({
  bytes: z.int().positive().max(entityFileLimit), sha256: digest,
  cover: z.string().max(96 * 1024).regex(/^data:image\/webp;base64,UklGR[a-zA-Z0-9+/]+=*$/).optional(),
})
const planned = item.extend({ planned: z.literal(true) })
export const officialCatalog = z.strictObject({
  version: z.literal(1), items: z.array(z.union([ready, planned])).min(1).max(64),
}).refine(({ items }) => new Set(items.map(i => i.id)).size === items.length, '资源 ID 重复。')
export type OfficialCatalog = z.infer<typeof officialCatalog>
export type OfficialResource = z.infer<typeof ready>
export function resourceFilename(item: z.infer<typeof resourceMetadata>) {
  return `${item.id}-${item.version}.chatsupi.${item.kind}.json`
}
