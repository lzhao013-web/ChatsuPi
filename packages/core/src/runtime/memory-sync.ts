import { isDeepStrictEqual } from 'node:util'
import type { Entity, RunOperation, RunSummary, Session } from '../contracts/chat'
import type { MemoryConfig, MemoryEntry } from '../contracts/memory'
import type { ToolCallRecord } from '../contracts/tools'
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
  snapshots: Map<string, MemoryEntry[]>
}

export function hasRunMemoryWrites(calls: readonly ToolCallRecord[], runId: string | null): boolean {
  if (!runId) return false
  return calls.some((call) => call.runId === runId && call.status === 'succeeded'
    && call.tool?.moduleId === 'memory' && (call.tool.toolId === 'upsert' || call.tool.toolId === 'delete'))
}

export function runMemoryChanges(
  calls: readonly ToolCallRecord[], runId: string, entity: Entity, sessionId: string, registry: ModuleRegistry,
): MemoryChange[] {
  const merged = new Map<string, MemoryChange>()
  for (const call of calls) {
    if (call.runId !== runId || call.status !== 'succeeded' || call.tool?.moduleId !== 'memory') continue
    if (call.tool.toolId !== 'upsert' && call.tool.toolId !== 'delete') continue
    const instance = entity.instances.find((item) => item.instanceId === call.tool!.instanceId)
    const config = instance && !registry.configurationIssue(instance) ? registry.memoryConfig(instance) : undefined
    if (!instance || !config) continue
    interface ParsedResult { details?: { key?: unknown; before?: MemoryEntry | null; after?: MemoryEntry | null } }
    let parsed: ParsedResult | undefined
    try { parsed = JSON.parse(call.result) as ParsedResult } catch { continue }
    const details = parsed?.details
    if (!details || !('after' in details)) continue
    const argKey = typeof call.args === 'object' && call.args !== null ? (call.args as { key?: unknown }).key : undefined
    const key = typeof details.key === 'string' ? details.key : typeof argKey === 'string' ? argKey : null
    if (!key) continue
    const bookId = memoryBookId(instance.instanceId, config.scope === 'session' ? sessionId : entity.id)
    const before = details.before ?? null
    const after = details.after ?? null
    const id = `${bookId}\0${key}`
    const existing = merged.get(id)
    if (existing) existing.after = after
    else merged.set(id, { bookId, instanceId: instance.instanceId, bookName: instance.name, scope: config.scope, key, before, after })
  }
  return [...merged.values()].filter((item) => !isDeepStrictEqual(item.before, item.after))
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
  return { changed, skipped: orderedSkipped, nextEntries, snapshots }
}

export function operationMemoryPlan(
  store: MemoryStore,
  calls: readonly ToolCallRecord[],
  entity: Entity,
  session: Session,
  registry: ModuleRegistry,
  operation: RunOperation,
  latest?: Pick<RunSummary, 'id' | 'status'>,
): MemorySyncPlan & { restoreEntries: Map<string, MemoryEntry[]>; bookLabels: Map<string, { bookName: string; scope: MemoryConfig['scope'] }> } {
  const bookLabels = new Map<string, { bookName: string; scope: MemoryConfig['scope'] }>()
  for (const instance of entity.instances) {
    if (!session.context.includedInstances.includes(instance.instanceId) || registry.configurationIssue(instance)) continue
    const config = registry.memoryConfig(instance)
    if (!config) continue
    const id = memoryBookId(instance.instanceId, config.scope === 'session' ? session.id : entity.id)
    if (store.has(id)) bookLabels.set(id, { bookName: instance.name, scope: config.scope })
  }
  if (operation.result.kind === 'replace') {
    const targetId = operation.result.messageId
    const target = session.messages.find((message) => message.id === targetId)
    const unrecoveredId = operation.trigger === 'retry' && latest?.id === operation.retriedRunId && latest.status === 'interrupted'
      ? operation.retriedRunId : null
    const targetChanges = target?.runId ? runMemoryChanges(calls, target.runId, entity, session.id, registry) : []
    const interruptedChanges = unrecoveredId ? runMemoryChanges(calls, unrecoveredId, entity, session.id, registry) : []
    // 按时间正序组合，planMemorySync 逆序回退时会先撤销后发生的中断运行，再撤销原回复版本。
    const plan = planMemorySync(store, [...targetChanges, ...interruptedChanges], [])
    const restorePlan = interruptedChanges.length ? planMemorySync(store, interruptedChanges, []) : null
    const restoreEntries = new Map<string, MemoryEntry[]>()
    for (const bookId of new Set([...bookLabels.keys(), ...plan.snapshots.keys()])) {
      if (!store.has(bookId)) continue
      const baseline = restorePlan?.nextEntries.get(bookId) ?? plan.snapshots.get(bookId) ?? store.load(bookId).entries
      restoreEntries.set(bookId, structuredClone(baseline))
    }
    for (const item of [...targetChanges, ...interruptedChanges]) {
      if (!bookLabels.has(item.bookId)) bookLabels.set(item.bookId, { bookName: item.bookName, scope: item.scope })
    }
    return { ...plan, restoreEntries, bookLabels }
  }
  if (operation.trigger === 'retry' && operation.retriedRunId) {
    const changes = runMemoryChanges(calls, operation.retriedRunId, entity, session.id, registry)
    for (const item of changes) {
      if (!bookLabels.has(item.bookId)) bookLabels.set(item.bookId, { bookName: item.bookName, scope: item.scope })
    }
    return { ...planMemorySync(store, changes, []), restoreEntries: new Map(), bookLabels }
  }
  return { changed: [], skipped: [], nextEntries: new Map(), snapshots: new Map(), restoreEntries: new Map(), bookLabels }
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

export function formatRestoreNotice(books: readonly { bookName: string; scope: MemoryConfig['scope'] }[]): string {
  const names = books.map(({ bookName, scope }) => `「${scope === 'entity' ? `${bookName} · 跨会话共享` : bookName}」`).join('、')
  return `重新生成未完成，已恢复原回复的记忆状态：${names}。`
}
