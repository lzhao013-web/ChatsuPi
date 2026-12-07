import { replyPublications } from './reply-publications'
import { resourceScope } from './resource-presentation'
import { randomUUID } from 'node:crypto'
import type { ChatMessage, Entity, MessageEntry, RunIntent, Session } from '../contracts/chat'
import { resolveSessionSettings } from '../contracts/configuration'
import { previewContext } from '../context/compile'
import type { ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'
import { MemoryStore } from '../storage/memory-store'
import { StatusStore } from '../storage/status-store'
import { ToolStore } from '../storage/tool-store'
import { sessionModules } from './session-modules'
import { operationMemoryPlan } from './memory-sync'
import { resolveOperation } from './operations'
import { isMainTool, resolveTools } from './tools'

export function appendMessage(session: Session, text: string, role: 'user' | 'assistant', author: Exclude<ChatMessage['author'], 'initial'>, runId: string | null, status: ChatMessage['status'] = 'complete', id: string = randomUUID()): ChatMessage {
  const message: ChatMessage = { id, text, author, edited: false, runId, status, createdAt: new Date().toISOString() }
  const entry: MessageEntry = { id: randomUUID(), source: { kind: 'message', messageId: message.id }, enabled: status === 'complete', mode: { kind: 'message', role } }
  session.messages.push(message); session.context.entries.push(entry)
  return message
}

/** session 是本次读取的独立副本。预览和运行准备均不提交草稿或记忆变更。 */
export function prepareRunInput(store: ChatStore, base: ModuleRegistry, entity: Entity, session: Session, intent: RunIntent, runId: string | null) {
  const latest = intent.type === 'retry' ? store.latestRun(session.id) : undefined
  const operation = resolveOperation(session, intent, latest)
  const global = store.configs.global(), resolved = resolveSessionSettings(global, session.settings)
  const scoped = base.forSession(resolved.scope).forInstances(entity.instances)
  const tools = new ToolStore(store.db), memory = new MemoryStore(store.db)
  const calls = operation.result.kind === 'replace' || intent.type === 'retry' ? tools.calls(session.id) : []
  const memoryPlan = operationMemoryPlan(memory, calls, entity, session, scoped, operation, latest)
  const { panel, registry, shared, books } = sessionModules(memory, new StatusStore(store.db), scoped, entity, session, { replies: replyPublications(store, session.id).filter(resourceScope(entity, session.context, session.messages)), target: operation.result, memoryEntries: memoryPlan.nextEntries })
  const user = intent.type === 'send' ? appendMessage(session, intent.text, 'user', 'user', runId) : null
  const groups = tools.contextGroups(session.id,session.scene && entity.id), allowTools = !('allowTools' in intent) || intent.allowTools !== false
  return { latest, operation, global, resolved, memoryPlan, panel, registry, books, user, groups, allowTools,
    tools: () => allowTools ? resolveTools(entity, session, registry, shared).filter(isMainTool).filter(({ info }) => info.enabled && !info.issue) : [],
    compile: (deferCarrier = false) => previewContext(entity, session, registry, operation.result, groups, allowTools, global.operationTimeouts?.regex, deferCarrier),
  }
}
