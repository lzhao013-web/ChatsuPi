import { DataTables } from '../storage/data-tables'
import { forkTables } from './table-turns'
import { participatingEntity } from './scene-profile'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { sessionTitleMaxLength, type ChatMessage, type Entity, type RunSummary, type Session } from '../contracts/chat'
import { resolveSessionScope, type GlobalConfiguration } from '../contracts/configuration'
import { statusStateKey } from '../contracts/status-panel'
import type { ToolCallRecord } from '../contracts/tools'
import { referenceEntryId } from '../context/references'
import type { ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'
import { ReplyResourceStore } from '../storage/reply-resources'
import { MemoryStore } from '../storage/memory-store'
import { StatusStore } from '../storage/status-store'
import { ToolStore } from '../storage/tool-store'
import { planMemorySync, recordedMemoryChanges, summarizeMemoryTouches, type MemoryChange } from './memory-sync'
import { sessionStatus } from './status-panel'
import { ReplyRelations } from '../contracts/reply-relations'

type RunAtCut = { run: RunSummary; side: 'kept' | 'discarded' | 'unknown' }

function runsAtCut(messages: ChatMessage[], end: number, runs: readonly RunSummary[]): RunAtCut[] {
  const positions = new Map(messages.map(({ id }, index) => [id, index]))
  return runs.map((run) => {
    const output = run.outputMessageId ?? (run.result.kind !== 'append' ? run.result.messageId : null)
    const position = output === null ? undefined : positions.get(output)
    if (position !== undefined) return { run, side: position <= end ? 'kept' : 'discarded' }
    const anchor = run.afterMessageId === null ? undefined : positions.get(run.afterMessageId)
    if (anchor !== undefined) return { run, side: anchor < end ? 'kept' : 'discarded' }
    // 无正文且从空历史发起的运行在第一条消息之前。丢失锚点或消息归属的旧记录无法确认位置。
    return { run, side: run.afterMessageId === null && run.replyId && output === null ? 'kept' : 'unknown' }
  })
}

const macroValues = z.record(z.string(), z.string())
const macroSnapshot = z.object({ macroVariablesBefore: macroValues.optional(), compiled: z.object({ macroVariables: macroValues.optional() }).optional() })

function forkMacros(store: ChatStore, view: Session, runs: RunAtCut[], notes: Set<string>) {
  const first = runs.findIndex(({ side }) => side !== 'kept')
  if (first < 0) return view.context.macroVariables
  const snapshot = (run: RunSummary) => {
    const value = macroSnapshot.safeParse(store.runInput(view.id, run.id))
    if (!value.success) throw new Error('历史运行的宏变量快照损坏，无法分叉')
    return value.data
  }
  if (runs[first].side === 'unknown' || runs.slice(first + 1).some(({ side }) => side !== 'discarded')) {
    notes.add('部分运行无法按当前消息顺序还原，宏变量以最早被截去或无法定位的运行之前为准。')
  }
  const before = snapshot(runs[first].run).macroVariablesBefore
    ?? (first > 0 ? snapshot(runs[first - 1].run).compiled?.macroVariables : undefined)
  if (before === undefined) notes.add('缺少分叉点的宏变量快照，未复制无法还原的变量。')
  return before
}

function copySessionMemory(store: ChatStore, source: Session, id: string, relations: ReplyRelations, runs: RunAtCut[], entities: Map<string, Entity>) {
  const memory = new MemoryStore(store.db)
  const books = memory.sessionBooks(source.id)
  if (!books.length) return null
  const byInstance = new Map(books.map(({ id: bookId, instanceId, entityId }) => [instanceId, {
    bookId, instanceId, scope: 'session' as const, bookName: entities.get(entityId)?.instances.find((instance) => instance.instanceId === instanceId)?.name ?? '会话记忆本',
  }]))
  const adopted = new Set(relations.saved.values())
  const existing = new Set(source.messages.map(({ id }) => id))
  const extended = new Set(runs.filter(({ run }) => run.result.kind === 'extend' && run.status === 'succeeded').map(({ run }) => run.replyId))
  const replaced = new Set(relations.runs.map(run => run.retriedRunId))
  const calls = new Map<string, ToolCallRecord[]>()
  if (runs.some(({ side }) => side !== 'kept')) for (const call of new ToolStore(store.db).calls(source.id)) {
    const group = calls.get(call.runId)
    if (group) group.push(call)
    else calls.set(call.runId, [call])
  }
  const changes: MemoryChange[] = [], uncertain: MemoryChange[] = []
  for (const { run, side } of runs) {
    if (side === 'kept' || replaced.has(run.id)) continue
    if (run.result.kind === 'replace' && (run.status === 'failed' || run.status === 'cancelled')) continue
    const inUse = adopted.has(run.id) || (run.outputMessageId === null && run.status !== 'succeeded')
    if (!inUse && run.replyId && existing.has(run.replyId) && !extended.has(run.replyId)) continue
    // 切换版本会撤销普通旧版本的写入，但续写可能保留前一版的写入。无法定位或确认生效的写入不自动撤销。
    const destination = inUse && side === 'discarded' ? changes : uncertain
    const history = relations.runChain(run, 'resume').flatMap(attempt => calls.get(attempt.id) ?? [])
    destination.push(...recordedMemoryChanges(history, instanceId => byInstance.get(instanceId)))
  }
  const keyOf = ({ bookId, key }: MemoryChange) => `${bookId}\0${key}`
  const uncertainKeys = new Set(uncertain.map(keyOf))
  const plan = planMemorySync(memory, changes.filter((change) => !uncertainKeys.has(keyOf(change))), [])
  for (const { id: bookId, entityId, instanceId } of books) {
    const current = memory.load(bookId).entries
    const settled = plan.nextEntries.get(bookId)
    const skipped = new Set(plan.skipped.filter((touch) => touch.bookId === bookId).map(({ key }) => key))
    // 多次倒放若中途出现冲突，整条笔记保留分叉前的当前值，不保存半截倒放的结果。
    const entries = settled ? [...settled.filter(({ key }) => !skipped.has(key)), ...current.filter(({ key }) => skipped.has(key))] : current
    memory.create(instanceId, entityId, id, entries)
  }
  const kept = summarizeMemoryTouches([...uncertain, ...plan.skipped])
  return kept ? `以下会话记忆无法安全回滚，保留分叉时的内容：${kept}。` : null
}

export function forkSession(store: ChatStore, registry: ModuleRegistry, global: GlobalConfiguration, source: Session, messageId: string | null) {
  store.library.assertScope(source.scene?.memberIds ?? [source.entityId], source.scene?.id)
  const end = messageId === null ? source.messages.length - 1 : source.messages.findIndex(({ id }) => id === messageId)
  if (messageId !== null && end < 0) throw new Error('分叉点不属于当前会话或已删除')
  const id = randomUUID(), notes = new Set<string>()
  const prefix = source.messages.slice(0, end + 1)
  const kept = new Map(prefix.map((message) => [message.id, message]))
  const removed = new Set(source.messages.slice(end + 1).map(({ id }) => id))
  const suffix = messageId === null ? ' · 副本' : ' · 分叉'
  const title = source.title.slice(0, sessionTitleMaxLength - suffix.length).replace(/[\uD800-\uDBFF]$/u, '').trimEnd() + suffix
  const messages = prefix.map((message) => {
    const copy = { ...message, runId: null }
    delete copy.replyEdits
    return copy
  })
  const base = { ...source, id, title, version: 1, forkBaseMessageId: messages.at(-1)?.id, messages }
  if (source.forkBaseMessageId && !kept.has(source.forkBaseMessageId)) notes.add('保留的消息不含上次分叉点，已折叠的早期状态无法还原。')
  const relations = new ReplyRelations(source, store.executions(source.id))
  const runs = runsAtCut(source.messages, end, relations.runs)
  const status = new StatusStore(store.db)
  const entities = new Map<string, Entity>()
  const views = (source.scene ? store.scenes.contextOwners(source.id) : [source.entityId]).map((owner) => {
    const view = owner === source.entityId ? source : store.session(source.id, owner)
    const entity = store.configs.readEntity(owner)
    const scoped = registry.forSession(resolveSessionScope(global, view.settings))
    const context = { ...view.context, entries: view.context.entries.flatMap((entry) => {
      if (entry.source.kind === 'message') return kept.has(entry.source.messageId) ? [entry] : []
      const { mode } = entry
      const entryId = entry.source.kind === 'module' && entry.id === referenceEntryId(source.id, entry.source.instanceId, entry.source.contributionId)
        ? referenceEntryId(id, entry.source.instanceId, entry.source.contributionId) : entry.id
      const cutAnchor = mode.kind === 'history' && typeof mode.position === 'object' && mode.position.kind === 'anchor' && removed.has(mode.position.messageId)
      if (cutAnchor && entry.enabled) notes.add('部分资料的锚点不在新会话中，已保留正文并停用。重新定位后可开启。')
      return [{ ...entry, id: entryId, enabled: entry.enabled && !cutAnchor }]
    }) }
    if (context.compression) {
      context.compression = { ...context.compression, protectedIds: context.compression.protectedIds.filter(mid => kept.has(mid)),
        archives: context.compression.archives.filter(a => a.messageIds.length && a.messageIds.every(mid => kept.has(mid))).map(a => ({ ...a, tools: [] })) }
    }
    if (context.diceEdits) context.diceEdits = Object.fromEntries(Object.entries(context.diceEdits).map(([id, edits]) =>
      [id, Object.fromEntries(Object.entries(edits).filter(([mid]) => kept.has(mid)))]))
    if (context.hiddenMessages) context.hiddenMessages = context.hiddenMessages.filter(mid => kept.has(mid))
    if (context.knownAtDeparture) context.knownAtDeparture = context.knownAtDeparture.filter(mid => kept.has(mid))
    const statusEdits = Object.fromEntries(Object.entries(view.context.statusEdits ?? {}).flatMap(([key, { initial }]) => initial ? [[key, { initial }]] : []))
    const statusActions = Object.fromEntries(Object.entries(view.context.statusActions ?? {}).flatMap(([key, { initial }]) => initial ? [[key, { initial }]] : []))
    const statusActionJournal = Object.fromEntries(Object.entries(view.context.statusActionJournal ?? {}).flatMap(([key, journal]) => {
      const count = end === source.messages.length - 1 ? journal.length
        : journal.findLastIndex(({ afterMessageId }) => afterMessageId === null || kept.has(afterMessageId)) + 1
      return count ? [[key, journal.slice(0, count)]] : []
    }))
    if (!('issue' in entity)) {
      const member = participatingEntity(entity, view.scene?.options, scoped, view.context)
      entities.set(owner, member)
      const { panels } = sessionStatus(status, scoped, member, { ...view, messages: prefix, context: { ...view.context, statusActionJournal } })
      for (const frame of panels) if (!frame.view.memberId) {
        const key = statusStateKey(frame.view.instanceId, frame.view.groupId)
        statusEdits[key] = { initial: frame.view.values }
        if (frame.inputActions.length) statusActions[key] = { initial: frame.inputActions }
        else delete statusActions[key]
        delete statusActionJournal[key]
      }
    } else if (source.scene?.memberIds.includes(owner)) notes.add(`成员「${entity.name}」的配置不可用，未能还原其状态面板。`)
    context.statusEdits = Object.keys(statusEdits).length ? statusEdits : undefined
    context.statusActions = Object.keys(statusActions).length ? statusActions : undefined
    context.statusActionJournal = Object.keys(statusActionJournal).length ? statusActionJournal : undefined
    context.macroVariables = forkMacros(store, view, runs.filter(({ run }) => (run.speakerId ?? source.entityId) === owner), notes)
    return { ...base, entityId: owner, context, settings: view.settings }
  })
  store.insertSession(views.find(({ entityId }) => entityId === source.entityId)!, false)
  if (source.scene) for (const view of views) {
    store.scenes.saveContext(id, view.entityId, view.context, view.settings.speech)
    const retired = store.scenes.retiredRules(source.id, view.entityId)
    if (retired) store.scenes.retire(id, view.entityId, retired)
  }
  forkTables(new DataTables(store.db), source, id, prefix)
  new ReplyResourceStore(store.db).fork(source.id, id, kept)
  const memoryNotice = copySessionMemory(store, source, id, relations, runs, entities)
  return { id, notes: [...notes].join(''), memoryNotice }
}
