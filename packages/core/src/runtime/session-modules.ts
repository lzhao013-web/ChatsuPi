import type { ReplyResource } from '../contracts/entity-content'
import type { Entity, ResultTarget, Session } from '../contracts/chat'
import type { MemoryEntry } from '../contracts/memory'
import type { ModuleRegistry } from '../modules/registry'
import type { MemoryStore } from '../storage/memory-store'
import type { StatusStore } from '../storage/status-store'
import { sessionMemory } from './memory'
import { sessionStatus } from './status-panel'

/** 先解析来源自己的会话值，再把同一成员的只读目录交给模块。 */
export function sessionModules(memory: MemoryStore, status: StatusStore, base: ModuleRegistry, entity: Entity, session: Session,
  options: { replies?: readonly ReplyResource[]; target?: ResultTarget; settling?: string; memoryEntries?: ReadonlyMap<string, MemoryEntry[]> } = {}) {
  const { registry: scoped, books, shared } = sessionMemory(memory, base, entity, session, options.memoryEntries)
  const panel = sessionStatus(status, scoped, entity, session, options.target, options.settling)
  const included = new Set(session.context.entries.flatMap(e => e.enabled && e.source.kind === 'message' && e.mode.kind === 'message' && e.mode.role === 'user' ? [e.source.messageId] : []))
  const messageImages = session.messages.flatMap(m => included.has(m.id) ? m.images ?? [] : [])
  return { books, shared, panel, registry: scoped.withRuntimeContext({ ...panel?.scope, messageImages }).withEntityContent(entity, session.context, options.replies) }
}
