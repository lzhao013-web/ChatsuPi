import { stepEnabled } from '../contracts/processing'
import { allowsImage } from '../contracts/illustration'
import type { ModuleEntry, ModuleInstance, SessionContext, VariableName } from '../contracts/chat'
import { contentRefKey, sceneSituationField, type ContentDraft, type ContentItem, type ContentKind, type ContentRef, type ContentResult, type ContentValue, type EntityContentReader, type ReplyResource } from '../contracts/entity-content'

/** 贡献正文与名称引用由宿主应用会话覆盖。普通值来自模块显式声明的只读输出。 */
export type PublishedContent = { automatic?: false; localOnly?: boolean; key: string; label: string; step?: { id: string; enabled: boolean } } & (ContentValue | { kind: ContentKind; get: () => ContentResult } | { kind: ContentKind; issue: string } | { kind: 'text'; contribution: string } | { kind: 'text'; variable: VariableName })
export interface ContentProvider {
  items: PublishedContent[]
  context: (key: string) => { text: string; sourceDisabled?: true } | undefined
  variable: (name: VariableName) => string | undefined
}

export type ContentSource = ContentDraft & { sceneSituation?: string }

export function entityContentReader(entity: ContentSource, context: SessionContext | undefined, provider: (instance: ModuleInstance) => ContentProvider | undefined, replies: readonly ReplyResource[] = []): EntityContentReader {
  type Entry = ContentItem & { get: () => ContentResult }
  let index: Map<string, Entry> | undefined
  function entries() {
    if (index) return index
    const result = new Map<string, Entry>()
    const hidden = new Set(entity.imageLibrary?.filter(asset => !allowsImage(asset, 'gallery')).map(asset => asset.id))
    const add = (ref: ContentRef, kind: ContentItem['kind'], label: string, get: Entry['get'], imageId?: string | null, automatic?: false, localOnly?: boolean) => {
      const id = contentRefKey(ref)
      if (result.has(id)) throw new Error(`重复的公开内容标识：${label} / ${ref.key}`)
      result.set(id, { ref, kind, label, get, ...((automatic === false || imageId && hidden.has(imageId)) && { automatic: false as const }), ...(localOnly && { localOnly }) })
    }
    add({ source: 'entity', key: 'name' }, 'text', '实体名称', () => ({ kind: 'text', value: entity.name }))
    const { sceneSituation } = entity
    if (sceneSituation !== undefined) add(sceneSituationField.ref, sceneSituationField.kind, sceneSituationField.label, () => ({ kind: 'text', value: sceneSituation }))
    for (const [key, label] of [['avatar', '实体头像'], ['portrait', '实体立绘'], ['background', '实体氛围背景']] as const) {
      const id = entity.appearance?.[key]
      add({ source: 'entity', key }, 'image', label, () => id ? { kind: 'image', value: id } : { issue: `尚未设置${label}` }, id)
    }
    for (const [id, name] of new Map(entity.imageLibrary?.map(item => [item.id, item.name]))) add({ source: { $image: id }, key: 'image' }, 'image', `实体素材 · ${name}`, () => ({ kind: 'image', value: id }), id)
    for (const instance of entity.instances) {
      const source = provider(instance)
      if (!source) continue
      const { instanceId } = instance
      for (const item of source.items) add({ source: { $instance: item.step?.id ?? instanceId }, key: item.key }, item.kind, `${instance.name} · ${item.label}`, () => {
        if (context && !context.includedInstances.includes(instanceId)) return { issue: '来源模块未纳入此会话' }
        if (!(context?.instanceStates[instanceId] ?? instance.enabled)) return { issue: '来源模块已停用' }
        if (item.step && !stepEnabled(context?.processingStates, instanceId, item.step)) return { issue: '来源步骤未启用' }
        if ('get' in item) return item.get()
        if ('issue' in item) return { issue: item.issue }
        if ('contribution' in item) {
          const entry = context?.entries.find((e): e is ModuleEntry => e.source.kind === 'module' && e.source.instanceId === instanceId && e.source.contributionId === item.contribution)
          const body = source.context(item.contribution)
          if (!body || body.sourceDisabled || (context && !entry?.enabled)) return { issue: '来源正文未参与此会话或不可用' }
          return { kind: 'text', value: entry?.override ?? body.text }
        }
        if ('variable' in item) {
          const original = source.variable(item.variable)
          return original === undefined ? { issue: '来源未提供此名称' } : { kind: 'text', value: context?.variableOverrides[instanceId]?.[item.variable] ?? original }
        }
        return { kind: item.kind, value: item.value } as ContentValue
      }, undefined, item.automatic, item.localOnly)
    }
    return index = result
  }
  return {
    replies: kind => structuredClone(replies.filter(item => !kind || item.content.kind === kind)),
    list: kind => Array.from(entries().values()).filter(item => !kind || item.kind === kind).map(({ ref, kind, label, automatic, localOnly }) => ({ ref: structuredClone(ref), kind, label, ...(automatic === false && { automatic }), ...(localOnly && { localOnly }) })),
    read: (ref, usage) => {
      const item = entries().get(contentRefKey(ref))
      if (usage === 'model' && item?.localOnly) return { issue: '此来源仅供本机使用，未允许作为模型材料' }
      return structuredClone(item?.get() ?? { issue: '来源已移除或不再提供此项内容' })
    },
  }
}
