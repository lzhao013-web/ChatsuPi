import { sceneMember } from '../contracts/chat'
import { conversationRows } from '../contracts/conversation-rows'
import type { ChatCommand, Entity, MessageEntry, Session } from '../contracts/chat'
import type { ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'
import { SpeechStore } from '../storage/speech'
import type { RunService } from './runs'
import { appendMessage } from './run-input'
import { selectInitialGreeting, selectReplyVersion } from './reply-versions'
import { MemoryStore } from '../storage/memory-store'
import { formatMemoryNotice, planMemorySync, runMemoryChanges } from './memory-sync'
import { ToolStore } from '../storage/tool-store'
import type { ChatDependencies } from './chat-dependencies'

function move<T>(items: T[], index: number, direction: 'up' | 'down'): void {
  const target = index + (direction === 'up' ? -1 : 1)
  if (index < 0 || target < 0 || target >= items.length) throw new Error('无法越过列表边界')
  ;[items[index], items[target]] = [items[target], items[index]]
}

export class MessageOperations {
  private readonly memory: MemoryStore
  private readonly tools: ToolStore
  constructor(private readonly store: ChatStore, private readonly registry: ModuleRegistry, private readonly runs: RunService,
    private readonly isActive: (id: string) => boolean, private readonly emit: ChatDependencies['emit']) {
    this.memory = new MemoryStore(store.db)
    this.tools = new ToolStore(store.db)
  }

  private author(session: Session) {
    const entity = this.store.historicalEntity(session.entityId)
    return entity && sceneMember(entity, session.scene?.options)
  }
  private assertMemoryIdle(bookIds: Iterable<string>, entity: Entity): void {
    for (const bookId of bookIds) {
      if (!this.runs.memoryOwner(bookId)) continue
      const name = entity.instances.find((item) => bookId.startsWith(`${item.instanceId}:`))?.name ?? '记忆本'
      throw new Error(`「${name}」正在使用，请等待运行结束后再操作`)
    }
  }
  private dismissAttempts(sessionId: string, runIds: string[]): void {
    if (!runIds.length) return
    this.store.dismissRuns(runIds)
    this.tools.excludeForRuns(sessionId, runIds)
  }
  private messageEntry(session: Session, messageId: string): MessageEntry {
    const entry = session.context.entries.find((item) => item.source.kind === 'message' && item.source.messageId === messageId)
    if (!entry || entry.source.kind !== 'message') throw new Error('消息上下文引用不存在')
    return entry as MessageEntry
  }

  apply(session: Session, command: Extract<ChatCommand, { type: `message.${string}` | 'execution.dismiss' }>) {
    switch (command.type) {
      case 'message.insert': {
        this.runs.assertCanInsert(session.id)
        appendMessage(session, command.text, command.role, 'manual', null)
        this.store.saveSession(session); break
      }
      case 'message.save': {
        this.runs.assertMessageEditable(session.id, command.messageId)
        const message = session.messages.find((message) => message.id === command.messageId)
        if (!message) throw new Error('消息不存在')
        const entry = this.messageEntry(session, message.id)
        if (message.text !== command.text) message.edited = true
        if (command.role !== (entry.mode.kind === 'system' ? 'system' : entry.mode.role)) entry.explicitRole = true
        message.text = command.text; entry.enabled = command.enabled
        entry.mode = command.role === 'system' ? { kind: 'system' } : { kind: 'message', role: command.role }
        this.store.saveSession(session); break
      }
      case 'message.version': {
        session = this.store.forMessage(session, command.messageId)
        if (this.isActive(session.id)) throw new Error('生成结束后才能切换回复版本')
        this.messageEntry(session, command.messageId)
        const previousRunId = session.messages.find((item) => item.id === command.messageId)?.runId ?? null
        const runs = this.store.executions(session.id)
        selectReplyVersion(session, command.messageId, command.runId, runs)
        if (previousRunId === command.runId) {
          this.store.saveSession(session); break
        }
        const entity = this.author(session)
        const calls = this.tools.calls(session.id)
        const revertChanges = entity && previousRunId ? runMemoryChanges(calls, runs, previousRunId, entity, session.id, this.registry) : []
        const applyChanges = entity ? runMemoryChanges(calls, runs, command.runId, entity, session.id, this.registry) : []
        const plan = planMemorySync(this.memory, revertChanges, applyChanges)
        if (entity) this.assertMemoryIdle(plan.nextEntries.keys(), entity)
        this.store.transaction(() => {
          for (const [bookId, entries] of plan.nextEntries) this.memory.restore(bookId, entries)
          this.store.saveSession(session)
        })
        const notice = formatMemoryNotice('version', plan)
        if (notice) this.emit({ type: 'memory.notice', sessionId: session.id, message: notice })
        break
      }
      case 'message.greeting': {
        if (this.isActive(session.id)) throw new Error('生成结束后才能切换开场白')
        this.messageEntry(session, command.messageId)
        selectInitialGreeting(session, command.messageId, command.index, this.store.executions(session.id).length > 0)
        this.store.saveSession(session); break
      }
      case 'execution.dismiss': {
        const rows = conversationRows(session.messages, this.store.executions(session.id), this.store.dismissedRunIds(session.id))
        const card = rows.find((row) => !row.message && row.attempts.at(-1)?.id === command.runId)
        if (!card || card.attempts.some((run) => run.status === 'running')) throw new Error('只能移除已结束且没有正文的执行卡片')
        this.store.transaction(() => {
          this.dismissAttempts(session.id, card.attempts.map(run => run.id))
          this.store.saveSession(session)
        })
        break
      }
      case 'message.delete': {
        session = this.store.forMessage(session, command.messageId)
        this.runs.assertMessageEditable(session.id, command.messageId)
        this.messageEntry(session, command.messageId)
        const position = session.messages.findIndex((message) => message.id === command.messageId)
        const target = session.messages[position]
        const previousMessageId = session.messages[position - 1]?.id ?? null
        const removeMessageReferences = (context: Session['context']) => {
          let changed = false
          for (const key of ['hiddenMessages', 'knownAtDeparture'] as const) {
            if (!context[key]?.includes(command.messageId)) continue
            context[key] = context[key].filter(id => id !== command.messageId)
            changed = true
          }
          for (const journal of Object.values(context.statusActionJournal ?? {})) for (const action of journal) {
            if (action.afterMessageId === command.messageId) { action.afterMessageId = previousMessageId; changed = true }
          }
          return changed
        }
        const entity = this.author(session)
        const runs = this.store.executions(session.id)
        const cards = conversationRows(session.messages, runs, this.store.dismissedRunIds(session.id))
        const removedAttempts = cards.flatMap(row => row.message ? [] : row.attempts
          .filter(run => run.afterMessageId === command.messageId && run.status !== 'running').map(run => run.id))
        const changes = entity && target?.runId ? runMemoryChanges(this.tools.calls(session.id), runs, target.runId, entity, session.id, this.registry) : []
        const plan = planMemorySync(this.memory, changes, [])
        if (entity) this.assertMemoryIdle(plan.nextEntries.keys(), entity)
        this.store.transaction(() => {
          for (const [bookId, entries] of plan.nextEntries) this.memory.restore(bookId, entries)
          this.dismissAttempts(session.id, removedAttempts)
          this.tools.excludeForMessage(session.id, command.messageId)
          new SpeechStore(this.store.db).removeMessage(session.id, command.messageId)
          for (const edits of Object.values(session.context.statusEdits ?? {})) delete edits[command.messageId]
          for (const actions of Object.values(session.context.statusActions ?? {})) delete actions[command.messageId]
          removeMessageReferences(session.context)
          if (session.scene) for (const id of this.store.scenes.contextOwners(session.id)) {
            if (id === session.entityId) continue
            const member = this.store.session(session.id, id)
            if (removeMessageReferences(member.context)) this.store.scenes.saveContext(session.id, id,
              { ...member.context, entries: member.context.entries.filter(entry => entry.source.kind !== 'message' || entry.source.messageId !== command.messageId) }, member.settings.speech)
          }
          session.messages = session.messages.filter((message) => message.id !== command.messageId)
          session.context.entries = session.context.entries.filter((entry) => entry.source.kind !== 'message' || entry.source.messageId !== command.messageId)
          this.store.saveSession(session)
        })
        const notice = formatMemoryNotice('delete', plan)
        if (notice) this.emit({ type: 'memory.notice', sessionId: session.id, message: notice })
        break
      }
      case 'message.move': {
        this.runs.assertMessageEditable(session.id, command.messageId)
        const index = session.messages.findIndex((message) => message.id === command.messageId)
        const other = session.messages[index + (command.direction === 'up' ? -1 : 1)]
        if (other) this.runs.assertMessageEditable(session.id, other.id)
        move(session.messages, index, command.direction)
        this.store.saveSession(session); break
      }
    }
  }
}
