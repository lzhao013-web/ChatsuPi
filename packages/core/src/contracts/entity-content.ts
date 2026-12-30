import { z } from 'zod'
import { entityAppearanceSchema } from './appearance'
import { imageLibrarySchema } from './illustration'

export const contentKind = z.enum(['text', 'image', 'audio', 'number', 'boolean', 'list', 'rows'])
export type ContentKind = z.infer<typeof contentKind>
export const contentKindLabels = { text: '文本', image: '图片', audio: '音频', number: '数值', boolean: '是 / 否', list: '文本列表', rows: '记录表格' }
export const contentRefSchema = z.strictObject({ source: z.union([z.literal('entity'), z.strictObject({ $instance: z.uuid() }), z.strictObject({ $image: z.uuid() })]), key: z.string().min(1).max(120) })
export type ContentRef = z.infer<typeof contentRefSchema>
export const contentValueSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), value: z.string() }),
  z.strictObject({ kind: z.enum(['image', 'audio']), value: z.uuid() }),
  z.strictObject({ kind: z.literal('number'), value: z.number() }),
  z.strictObject({ kind: z.literal('boolean'), value: z.boolean() }),
  z.strictObject({ kind: z.literal('list'), value: z.array(z.string()).readonly() }),
  z.strictObject({ kind: z.literal('rows'), value: z.strictObject({ columns: z.array(z.string()), rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))), total: z.int().nonnegative() }) }),
])
export type ContentValue = z.infer<typeof contentValueSchema>
export type ContentResult = ContentValue | { issue: string }
export interface ContentItem { ref: ContentRef; kind: ContentKind; label: string; automatic?: false; localOnly?: boolean }
export const sceneSituationField = { ref: { source: 'entity', key: 'sceneSituation' }, kind: 'text', label: '本场情况' } as const satisfies ContentItem
export interface EntityContentReader {
  /** 当前成员已启用的来源在所选回复版本上的产出。 */
  replies(kind?: ContentKind): readonly ReplyResource[]
  list(kind?: ContentKind): readonly ContentItem[]
  read(ref: ContentRef, usage?: 'model'): ContentResult
}
export function contentRefKey({ source, key }: ContentRef): string {
  return JSON.stringify([source === 'entity' ? source : '$instance' in source ? `module:${source.$instance}` : `image:${source.$image}`, key])
}
export type ResourcePublication = Omit<DisplayResource, 'id'> & {
  slot?: string; detail?: { kind: string; data: unknown }
  /** 仅在发布本轮生成的音频时传入，与资源引用一起保存，不发送给模型。 */
  audioWav?: Uint8Array
}
export interface ResourceSurface { instanceId: string; label: string; resources: DisplayResource[] }
export interface DisplayResource { id: string; label: string; content: ContentValue }
export interface SlottedResource extends DisplayResource { slot?: string }
export interface ResourceSlot { slot: string; type: ContentKind; label: string }
export const resourceSource = z.enum(['name', 'avatar', 'portrait', 'background', 'library', 'module', 'reply'])
export type ResourceSource = z.infer<typeof resourceSource>
export const resourceSourceLabels: Record<ResourceSource, string> = {
  name: '实体名称', avatar: '实体头像', portrait: '实体立绘', background: '实体氛围背景', library: '实体图片素材', module: '模块公开内容', reply: '会话产出',
}
export function resourceSourcesFor(kind: ContentKind): readonly ResourceSource[] {
  if (kind === 'image') return ['avatar', 'portrait', 'background', 'library', 'module', 'reply']
  return kind === 'text' ? ['name', 'module', 'reply'] : ['module', 'reply']
}
export const resourceSourceList = z.array(resourceSource).min(1).max(resourceSource.options.length).refine(items => new Set(items).size === items.length, '资源来源不可重复')
export const automaticResourceSchema = z.union([contentKind, z.strictObject({ kind: contentKind, sources: resourceSourceList }).refine(
  ({ kind, sources }) => sources.every(source => resourceSourcesFor(kind).includes(source)), '所选来源与内容类型不匹配',
)])
export type AutomaticResource = ContentKind | { kind: ContentKind; sources: readonly ResourceSource[] }
export interface ResourcePresentation { automatic: readonly AutomaticResource[]; slots: readonly ResourceSlot[] }

export function automaticResourceKind(selection: AutomaticResource): ContentKind {
  return typeof selection === 'string' ? selection : selection.kind
}
export function automaticResourceSources(selection: AutomaticResource): readonly ResourceSource[] {
  return typeof selection === 'string' ? resourceSourcesFor(selection) : selection.sources
}

// 当前资源和已有回合快照都沿用内容引用的稳定 ID，不从今天的实体配置推断历史来源。
const entityResourceIds = new Map((['name', 'avatar', 'portrait', 'background'] as const).map(key => [contentRefKey({ source: 'entity', key }), key]))
function currentResourceSource(id: string): ResourceSource | undefined {
  if (id.startsWith('["module:')) return 'module'
  if (id.startsWith('["image:')) return 'library'
  return entityResourceIds.get(id)
}
export function acceptsCurrentResource(selection: AutomaticResource, kind: ContentKind, id: string): boolean {
  if (typeof selection === 'string') return selection === kind
  const source = currentResourceSource(id)
  return selection.kind === kind && source !== undefined && selection.sources.includes(source)
}
export interface ResourcePlacement { instanceId: string; slot: string }
/** 当前值通过 ContentRef 读取。一次产出则有独立身份，版本键不随消息编辑改变。 */
export interface ReplyResource extends DisplayResource {
  messageId: string; versionKey: string
  placement?: ResourcePlacement
  /** 早期记录没有保存提供者，仍可在原消息查看，但不交给其他实体。 */
  owner: { entityId: string; instanceId: string } | null
}
export function resourceVersion(message: { author: string; runId: string | null; greetingIndex?: number }): string {
  return message.author === 'initial' ? `opening:${message.greetingIndex ?? 0}` : message.runId ?? 'manual'
}
export function currentResources(reader: EntityContentReader, selections: readonly AutomaticResource[]): DisplayResource[] {
  const kinds = new Set(selections.map(automaticResourceKind))
  return [...kinds].flatMap(kind => reader.list(kind).flatMap(({ ref, label, automatic }) => {
    if (automatic === false) return []
    const id = contentRefKey(ref)
    if (!selections.some(selection => acceptsCurrentResource(selection, kind, id))) return []
    const content = reader.read(ref)
    return 'issue' in content ? [] : [{ id, label, content }]
  }))
}
export type ContentSnapshot = Record<string, ContentResult>
export const contentDraftSchema = z.strictObject({ name: z.string().max(120), appearance: entityAppearanceSchema.optional(), imageLibrary: imageLibrarySchema.optional(),
  sceneMemberId: z.uuid().optional(),
  instances: z.array(z.strictObject({ instanceId: z.uuid(), name: z.string().max(120), moduleId: z.string(), configVersion: z.int().positive(), enabled: z.boolean(), config: z.record(z.string(), z.unknown()) })),
})
export type ContentDraft = z.infer<typeof contentDraftSchema>
export interface ContentPreview { resources: readonly DisplayResource[]; items: readonly ContentItem[]; values: Record<string, ContentResult> }
