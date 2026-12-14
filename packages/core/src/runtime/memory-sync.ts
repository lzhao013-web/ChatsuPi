import { isMemoryWrite } from './memory'
import { resumedRunIds, resumeParent } from './checkpoint'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { Entity, RunOperation, RunSummary, Session } from '../contracts/chat'
import { memoryEntrySchema, memoryKey, type MemoryConfig, type MemoryEntry } from '../contracts/memory'
import type { ToolCallRecord } from '../contracts/tools'
import type { ToolCallView } from '../contracts/tool-view'
import type { ModuleRegistry } from '../modules/registry'
import { memoryBookId, type MemoryStore } from '../storage/memory-store'

export interface MemoryTouch {
  bookId: string
  instanceId: string
  bookName: string
  scope: MemoryConfig['scope']
  key: string
}

export interface MemoryChange extends MemoryTouch {
  before: MemoryEntry | null
  after: MemoryEntry | null
}

export interface MemorySyncPlan {
  changed: MemoryTouch[]
  skipped: MemoryTouch[]
  nextEntries: Map<string, MemoryEntry[]>
}

export function memoryWriteMessageIds(session: Session, runs: readonly RunSummary[], calls: readonly ToolCallView[]): string[] {
  const shared = new Set(session.scene?.options?.instances?.map(i => i.instanceId))
  const writes = new Set(calls.flatMap(call => isMemoryWrite(call) && !shared.has(call.tool.instanceId) ? [call.runId] : []))
  if (!writes.size) return []
  // 运行按创建顺序读取，一次遍历即可覆盖多次续跑。
  for (const run of runs) {
    const parent = resumeParent(run)
    if (parent && writes.has(parent)) writes.add(run.id)
  }
  return session.messages.flatMap(message => message.runId && writes.has(message.runId) ? [message.id] : [])
}

const memoryWriteResult = z.object({ details: z.object({
  scope: z.string().optional(), key: memoryKey, before: memoryEntrySchema.nullable(), after: memoryEntrySchema.nullable(),
}).refine(({ key, before, after }) => (!before || before.key === key) && (!after || after.key === key)) })

function decodeMemoryWrite(result: string) {
  try { return memoryWriteResult.parse(JSON.parse(result)).details }
  catch { throw new Error('历史中的记忆写入记录损坏，无法同步记忆。') }
}

type MemoryBookLabel = Omit<MemoryTouch, 'key'>

export function recordedMemoryChanges(calls: readonly ToolCallRecord[], bookFor: (instanceId: string) => MemoryBookLabel | undefined): MemoryChange[] {
  const merged = new Map<string, MemoryChange>()
  for (const call of calls) {
    if (!isMemoryWrite(call)) continue
    const book = bookFor(call.tool.instanceId)
    if (!book) continue
    // 场景笔记可能已在别的会话中使用，不参与单条回复的版本回滚。
    const { key, before, after, scope } = decodeMemoryWrite(call.result)
    if (scope === 'scene') continue
    const id = `${book.bookId}\0${key}`
    const existing = merged.get(id)
    if (existing) existing.after = after
    else merged.set(id, { ...book, key, before, after })
  }
  return [...merged.values()].filter((item) => !isDeepStrictEqual(item.before, item.after))
}

export function runMemoryChanges(
  calls: readonly ToolCallRecord[], runs: readonly RunSummary[], runId: string, entity: Entity, sessionId: string, registry: ModuleRegistry,
): MemoryChange[] {
  const ids = resumedRunIds(runs, runId)
  return recordedMemoryChanges(calls.filter(call => ids.has(call.runId)), (instanceId) => {
    const instance = entity.instances.find((item) => item.instanceId === instanceId)
    const config = instance && registry.memoryConfig(instance)
    if (!instance || !config) return undefined
    return { bookId: memoryBookId(instanceId, config.scope === 'session' ? sessionId : entity.id), instanceId, bookName: instance.name, scope: config.scope }
  })
}

export function planMemorySync(
  store: MemoryStore, revertChanges: readonly MemoryChange[], applyChanges: readonly MemoryChange[],
): MemorySyncPlan {
  const snapshots = new Map<string, MemoryEntry[]>()
  const working = new Map<string, MemoryEntry[]>()
  for (const change of [...revertChanges, ...applyChanges]) {
    if (working.has(change.bookId) || !store.has(change.bookId)) continue
    const loaded = store.load(change.bookId).entries
    snapshots.set(change.bookId, structuredClone(loaded))
    working.set(change.bookId, structuredClone(loaded))
  }
  const touched = new Map<string, MemoryTouch>()
  const skipped = new Map<string, MemoryTouch>()
  const step = (change: MemoryChange, expected: MemoryEntry | null, target: MemoryEntry | null) => {
    const list = working.get(change.bookId)
    if (!list) return
    const index = list.findIndex((item) => item.key === change.key)
    const current = index >= 0 ? list[index]! : null
    const id = `${change.bookId}\0${change.key}`
    const touch: MemoryTouch = { bookId: change.bookId, instanceId: change.instanceId, bookName: change.bookName, scope: change.scope, key: change.key }
    if (isDeepStrictEqual(current, target)) return
    if (!skipped.has(id) && isDeepStrictEqual(current, expected)) {
      if (target === null) list.splice(index, 1)
      else if (index >= 0) list[index] = structuredClone(target)
      else list.push(structuredClone(target))
      touched.set(id, touch)
    } else skipped.set(id, touch)
  }
  for (const change of [...revertChanges].reverse()) step(change, change.after, change.before)
  for (const change of applyChanges) step(change, change.before, change.after)

  const orderedIds = new Map<string, MemoryTouch>()
  for (const change of [...revertChanges, ...applyChanges]) {
    const id = `${change.bookId}\0${change.key}`
    if (!orderedIds.has(id)) orderedIds.set(id, { bookId: change.bookId, instanceId: change.instanceId, bookName: change.bookName, scope: change.scope, key: change.key })
  }
  const changed: MemoryTouch[] = []
  const orderedSkipped: MemoryTouch[] = []
  for (const [id, touch] of orderedIds) {
    if (skipped.has(id)) { orderedSkipped.push(touch); continue }
    if (!touched.has(id)) continue
    const before = snapshots.get(touch.bookId)?.find((item) => item.key === touch.key) ?? null
    const after = working.get(touch.bookId)?.find((item) => item.key === touch.key) ?? null
    if (!isDeepStrictEqual(before, after)) changed.push(touch)
  }
  const nextEntries = new Map<string, MemoryEntry[]>()
  for (const [bookId, next] of working) {
    if (!isDeepStrictEqual(snapshots.get(bookId), next)) nextEntries.set(bookId, next)
  }
  return { changed, skipped: orderedSkipped, nextEntries }
}

export function operationMemoryPlan(
  store: MemoryStore,
  calls: readonly ToolCallRecord[],
  entity: Entity,
  session: Session,
  registry: ModuleRegistry,
  operation: RunOperation,
  runs: readonly RunSummary[],
): MemorySyncPlan & { interruptedBaseline: Map<string, MemoryEntry[]>; labels: Map<string, MemoryTouch> } {
  if (operation.result.kind === 'replace') {
    const targetId = operation.result.messageId
    const target = session.messages.find((message) => message.id === targetId)
    const prior = operation.retriedRunId ? runMemoryChanges(calls, runs, operation.retriedRunId, entity, session.id, registry) : []
    const targetChanges = target?.runId ? runMemoryChanges(calls, runs, target.runId, entity, session.id, registry) : []
    const interruptedChanges = runs.at(-1)?.status === 'interrupted' ? prior : []
    // 按时间正序组合，planMemorySync 逆序回退时会先撤销后发生的中断运行，再撤销原回复版本。
    const plan = planMemorySync(store, [...targetChanges, ...interruptedChanges], operation.trigger === 'resume' ? prior : [])
    const interruptedBaseline = interruptedChanges.length ? planMemorySync(store, interruptedChanges, []).nextEntries : new Map<string, MemoryEntry[]>()
    return { ...plan, interruptedBaseline, labels: new Map([...targetChanges, ...prior].map((change) => [change.bookId, change])) }
  }
  if (operation.trigger === 'retry' && operation.retriedRunId) {
    const changes = runMemoryChanges(calls, runs, operation.retriedRunId, entity, session.id, registry)
    return { ...planMemorySync(store, changes, []), labels: new Map(changes.map((change) => [change.bookId, change])), interruptedBaseline: new Map() }
  }
  return { changed: [], skipped: [], nextEntries: new Map(), labels: new Map(), interruptedBaseline: new Map() }
}

export function summarizeMemoryTouches(items: readonly MemoryTouch[]): string {
  const byBook = new Map<string, { label: string; keys: string[] }>()
  for (const item of items) {
    const label = item.scope === 'entity' ? `${item.bookName} · 跨会话共享` : item.bookName
    const keyId = `${item.bookId}\0${label}`
    const group = byBook.get(keyId)
    if (!group) byBook.set(keyId, { label, keys: [item.key] })
    else if (!group.keys.includes(item.key)) group.keys.push(item.key)
  }
  return [...byBook.values()].map(({ label, keys }) => {
    const preview = keys.length <= 3 ? keys.join('、') : `${keys.slice(0, 3).join('、')} 等 ${keys.length} 项`
    return `「${label}」（${preview}）`
  }).join('、')
}

export function formatMemoryNotice(
  kind: 'regenerate-start' | 'regenerate-done' | 'retry' | 'version' | 'delete',
  plan: Pick<MemorySyncPlan, 'changed' | 'skipped'>,
): string | null {
  const { changed, skipped } = plan
  if (!changed.length && !skipped.length) return null
  const skippedSuffix = skipped.length ? `；保留后续已修改项：${summarizeMemoryTouches(skipped)}` : ''
  if (!changed.length) {
    const prefix = {
      'regenerate-start': '原回复写入的记忆后续已被修改，保留当前内容：',
      'regenerate-done': '上一版回复写入的记忆后续已被修改，保留当前内容：',
      retry: '上次未完成运行写入的记忆后续已被修改，保留当前内容：',
      version: '该回复版本关联的记忆后续已被修改，保留当前内容：',
      delete: '已删除回复，其曾写入的记忆后续已被修改，保留当前内容：',
    }[kind]
    return `${prefix}${summarizeMemoryTouches(skipped)}。`
  }
  const summary = summarizeMemoryTouches(changed)
  if (kind === 'regenerate-start') return `已回滚原回复写入的记忆：${summary}（若本次重新生成未完成将自动恢复）${skippedSuffix}。`
  if (kind === 'regenerate-done') return `已回滚上一版回复写入的记忆：${summary}${skippedSuffix}。`
  if (kind === 'retry') return `已回滚上次未完成运行写入的记忆：${summary}${skippedSuffix}。`
  if (kind === 'version') return `已随回复版本同步记忆：${summary}${skippedSuffix}。`
  return `已随删除回复回滚记忆：${summary}${skippedSuffix}。`
}

export function formatRestoreNotice(books: readonly { bookName: string; scope: MemoryConfig['scope'] | 'scene' }[]): string {
  const names = books.map(({ bookName, scope }) => `「${scope === 'entity' ? `${bookName} · 跨会话共享` : bookName}」`).join('、')
  return `重新生成未完成，已恢复原回复的记忆状态：${names}。`
}
