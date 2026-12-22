import { resourceVersion, type ReplyResource } from '../contracts/entity-content'
import { savedModelReply, type Entity, type ResultTarget, type Session } from '../contracts/chat'
import { imageSources } from '../contracts/illustration'
import type { MemoryEntry } from '../contracts/memory'
import type { ModuleRegistry } from '../modules/registry'
import type { ProcessingStore } from '../storage/processing-store'
import type { MemoryStore } from '../storage/memory-store'
import type { StatusStore } from '../storage/status-store'
import { sessionMemory } from './memory'
import { sessionStatus } from './status-panel'

/** 先解析来源自己的会话值，再把同一成员的只读目录交给模块。 */
export function sessionModules(memory: MemoryStore, status: StatusStore, base: ModuleRegistry, entity: Entity, session: Session,
  options: { processing: ProcessingStore; replies?: readonly ReplyResource[]; illustrations?: readonly ReplyResource[]; entities?: () => readonly Entity[]; target?: ResultTarget; settling?: string; memoryEntries?: ReadonlyMap<string, MemoryEntry[]> }) {
  const target = options.target?.kind === 'replace' ? options.target.messageId : undefined
  const hidden = new Set(session.context.hiddenMessages)
  const enabled = new Set(session.context.entries.flatMap(e => e.enabled && e.source.kind === 'message' && !hidden.has(e.source.messageId) ? [e.source.messageId] : []))
  // 只读最近一条已采用的本成员回复；缺值时不拼接更早版本的字段。
  const latest = session.messages.findLast(m => m.id !== target && savedModelReply(m) && m.status === 'complete' && enabled.has(m.id) && (m.speaker?.id ?? entity.id) === entity.id)
  let fields: ReturnType<ProcessingStore['retained']> | undefined
  const publicField = (id: string, key: string) => {
    if (!latest?.runId) return undefined
    fields ??= options.processing.retained(latest.runId)
    return fields[JSON.stringify([id, key, 'public'])]
  }
  const { registry: scoped, books, shared } = sessionMemory(memory, base.withRuntimeContext({ publicField, sceneId: session.scene?.id }), entity, session, options.memoryEntries)
  const { panels, scope } = sessionStatus(status, scoped, entity, session, options.target, options.settling)
  const included = new Set(session.context.entries.flatMap(e => e.enabled && e.source.kind === 'message' && e.mode.kind === 'message' && e.mode.role === 'user' && !hidden.has(e.source.messageId) ? [e.source.messageId] : []))
  const messageImages = session.messages.flatMap(m => included.has(m.id) ? m.images ?? [] : [])
  const messages = new Map(session.messages.map((m, index) => [m.id, { number: index + 1, version: resourceVersion(m), count: 0 }]))
  const sessionIllustrations = options.illustrations?.flatMap(({ id, messageId, versionKey, content }) => {
    const message = messages.get(messageId)
    if (!message || content.kind !== 'image' || hidden.has(messageId)) return []
    if (!enabled.has(messageId) || messageId === target || message.version !== versionKey) {
      return [{ resourceId: id, assetId: content.value, name: `会话插画 · 历史资源 ${id}`, unlisted: true }]
    }
    return [{ resourceId: id, assetId: content.value, name: `会话插画 · 第 ${message.number} 条消息 · 图 ${++message.count}` }]
  }).reverse()
  const otherEntityImages = () => options.entities?.().flatMap(other => other.id === entity.id ? [] :
    imageSources(other.imageLibrary ?? [], other.appearance).map(image => ({ ...image, entityId: other.id, entityName: other.name }))) ?? []
  return { books, shared, panels, registry: scoped.withRuntimeContext({ ...scope, messageImages, sessionIllustrations, otherEntityImages }).withEntityContent(entity, session.context, options.replies) }
}
