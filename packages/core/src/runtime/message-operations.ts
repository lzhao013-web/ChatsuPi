import { deleteTableChanges, selectTableChanges } from './table-turns'
import { DataTables } from '../storage/data-tables'
import { sceneMember } from '../contracts/chat'
import { ReplyRelations } from '../contracts/reply-relations'
import type { ChatCommand, Entity, MessageEntry, Session } from '../contracts/chat'
import type { ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'
import { SpeechStore } from '../storage/speech'
import { IllustrationStore } from '../storage/illustrations'
import type { RunService } from './runs'
import { appendMessage } from './run-input'
import { selectInitialGreeting, selectReplyVersion } from './reply-versions'
import { MemoryStore } from '../storage/memory-store'
import { StatusStore } from '../storage/status-store'
import { switchSceneVersions } from './scene-status'
import { formatMemoryNotice, memoryWriteMessageIds, planMemorySync, runMemoryChanges } from './memory-sync'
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

  private author(session: Session, id = session.entityId) {
    const entity = this.store.historicalEntity(id)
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

  private deleteMessages(session: Session, messageId: string, after: boolean) {
    if (after && this.isActive(session.id)) throw new Error('请等待生成结束后再删除后续消息')
    const index = session.messages.findIndex(message => message.id === messageId)
    if (index < 0) throw new Error('消息不属于当前会话或已删除')
    const targets = after ? session.messages.slice(index + 1) : [session.messages[index]]
    if (!targets.length) throw new Error('此条之后没有消息')
    const ids = targets.map(message => message.id)
    const removed = new Set(ids)
    const previousMessageId = after ? messageId : session.messages[index - 1]?.id ?? null
    const references = new Map(session.context.entries.flatMap(entry => entry.source.kind === 'message' && removed.has(entry.source.messageId)
      ? [[entry.source.messageId, entry.id] as const] : []))
    for (const id of ids) {
      this.runs.assertMessageEditable(session.id, id)
      if (!references.has(id)) throw new Error('消息上下文引用不存在')
    }
    const relations = new ReplyRelations(session, this.store.executions(session.id))
    const rows = relations.rows(this.store.dismissedRunIds(session.id))
    const attempts = after ? rows.slice(rows.findIndex(row => row.id === messageId) + 1) : rows
    const dismissed = attempts.flatMap(row => row.message ? [] : row.attempts
      .filter(run => run.status !== 'running' && (after || run.afterMessageId === messageId)).map(run => run.id))

    // 消息可以被调序。按实际运行顺序收集各作者当前版本的写入，交给记忆同步逆序回滚。
    const calls = targets.some(message => message.runId) ? this.tools.calls(session.id) : []
    const writes = new Set(memoryWriteMessageIds(session, relations, calls))
    const authors = new Map(targets.flatMap(message => message.runId && writes.has(message.id)
      ? [[message.runId, message.speaker?.id ?? session.entityId] as const] : []))
    const entities = new Map([...new Set(authors.values())].map(id => [id, this.author(session, id)]))
    const changes = relations.runs.flatMap(run => {
      const owner = authors.get(run.id)
      const entity = owner && entities.get(owner)
      return entity ? runMemoryChanges(calls, relations, run.id, entity, this.registry) : []
    })
    const plan = planMemorySync(this.memory, changes, [])
    for (const entity of entities.values()) if (entity) this.assertMemoryIdle(plan.nextEntries.keys(), entity)

    const clean = (context: Session['context']) => {
      context.entries = context.entries.filter(entry => entry.source.kind !== 'message' || !removed.has(entry.source.messageId))
      if (context.compression) {
        context.compression.protectedIds = context.compression.protectedIds.filter(id => !removed.has(id))
        context.compression.archives = context.compression.archives.filter(a => {
          if (a.messageIds.some(id => removed.has(id))) return false
          a.tools = a.tools.filter(g => g.anchor === null || !removed.has(g.anchor))
          return a.messageIds.length || a.tools.length
        })
      }
      for (const key of ['hiddenMessages', 'knownAtDeparture'] as const) {
        if (context[key]) context[key] = context[key].filter(id => !removed.has(id))
      }
      for (const edits of Object.values(context.diceEdits ?? {})) for (const id of ids) delete edits[id]
      for (const edits of Object.values(context.statusEdits ?? {})) for (const id of ids) delete edits[id]
      for (const actions of Object.values(context.statusActions ?? {})) for (const id of ids) delete actions[id]
      for (const journal of Object.values(context.statusActionJournal ?? {})) for (const action of journal) {
        if (action.afterMessageId && removed.has(action.afterMessageId)) action.afterMessageId = previousMessageId
      }
    }
    let tableNotice: string | null = null
    this.store.transaction(() => {
      tableNotice = deleteTableChanges(new DataTables(this.store.db), session, targets, previousMessageId, relations)
      for (const [bookId, entries] of plan.nextEntries) this.memory.restore(bookId, entries)
      this.dismissAttempts(session.id, dismissed)
      this.tools.excludeForMessages(session.id, ids)
      new SpeechStore(this.store.db).removeMessages(session.id, ids)
      new IllustrationStore(this.store.db).removeMessages(session.id, ids)
      if (session.scene) {
        const entryIds = new Set(references.values())
        for (const id of this.store.scenes.contextOwners(session.id)) {
          if (id === session.entityId) continue
          const member = this.store.scenes.context(session.id, id)!
          clean(member)
          if (member.systemOrder) member.systemOrder = member.systemOrder.filter(entryId => !entryIds.has(entryId))
          this.store.scenes.saveContext(session.id, id, member, member.speech)
        }
      }
      clean(session.context)
      session.messages = session.messages.filter(message => !removed.has(message.id))
      this.store.saveSession(session)
    })
    const notice = [tableNotice, formatMemoryNotice('delete', plan)].filter(Boolean).join('')
    if (notice) this.emit({ type: 'memory.notice', sessionId: session.id, message: notice })
  }

  apply(session: Session, command: Extract<ChatCommand, { type: `message.${string}` | 'execution.dismiss' }>) {
    switch (command.type) {
      case 'message.insert': {
        this.runs.assertCanInsert(session.id)
        const { speakerId } = command
        if (speakerId && (command.role !== 'assistant' || !session.scene?.memberIds.includes(speakerId))) throw new Error('只有在场成员可以为 assistant 消息署名。')
        const message = appendMessage(session, command.text, command.role, 'manual', null)
        if (speakerId) message.speaker = { id: speakerId, name: session.scene!.names[speakerId] }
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
        const relations = new ReplyRelations(session, this.store.executions(session.id))
        const previousRunId = relations.saved.get(command.messageId)
        selectReplyVersion(session, command.messageId, command.runId, relations.runs)
        if (previousRunId === command.runId) {
          this.store.saveSession(session); break
        }
        const entity = this.author(session)
        const calls = this.tools.calls(session.id)
        const revertChanges = entity && previousRunId ? runMemoryChanges(calls, relations, previousRunId, entity, this.registry) : []
        const applyChanges = entity ? runMemoryChanges(calls, relations, command.runId, entity, this.registry) : []
        const plan = planMemorySync(this.memory, revertChanges, applyChanges)
        if (entity) this.assertMemoryIdle(plan.nextEntries.keys(), entity)
        let tableNotice: string | null = null
        this.store.transaction(() => {
          tableNotice = selectTableChanges(new DataTables(this.store.db), previousRunId, command.runId)
          for (const [bookId, entries] of plan.nextEntries) this.memory.restore(bookId, entries)
          if (session.scene) switchSceneVersions(new StatusStore(this.store.db), session, this.registry.forGlobal(this.store.configs.global()), previousRunId, command.runId)
          this.store.saveSession(session)
        })
        const notice = [tableNotice, formatMemoryNotice('version', plan)].filter(Boolean).join('')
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
        const rows = new ReplyRelations(session, this.store.executions(session.id)).rows(this.store.dismissedRunIds(session.id))
        const card = rows.find((row) => !row.message && row.attempts.at(-1)?.id === command.runId)
        if (!card || card.attempts.some((run) => run.status === 'running')) throw new Error('只能移除已结束且没有正文的执行卡片')
        this.store.transaction(() => {
          this.dismissAttempts(session.id, card.attempts.map(run => run.id))
          this.store.saveSession(session)
        })
        break
      }
      case 'message.delete':
      case 'message.deleteAfter':
        this.deleteMessages(session, command.messageId, command.type === 'message.deleteAfter')
        break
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
