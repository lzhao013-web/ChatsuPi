import { savedModelReply, type ChatMessage, type Session } from '../contracts/chat'
import type { ReplyRelations } from '../contracts/reply-relations'
import type { ReplyWrite } from './publish-reply'
import { DataTables, tableKey, type RowOverlay, type TablePatch } from '../storage/data-tables'

/** 只在本轮的副本上撤出旧版和叠加建议。修订标识跟随写入，即使后来改回同值也不算原版。 */
export class TableOverlay {
  readonly rows = new Map<string, RowOverlay>()
  constructor(private readonly store: DataTables) {}
  change(patch: TablePatch, revert = false) {
    const { table, before, after } = patch
    const changes = this.rows.get(table) ?? new Map()
    const current = this.store.row(table, after.id, changes)
    const expected = revert ? after : before
    if (current?.revision !== expected?.revision) return false
    changes.set(after.id, revert ? before : after)
    this.rows.set(table, changes)
    return true
  }
  valid() {
    for (const [table, changes] of this.rows)
      for (const row of changes.values()) {
        if (row && !this.store.valid(table, row, changes)) return false
      }
    return true
  }
  commit() {
    for (const [table, changes] of this.rows) for (const [id, row] of changes) this.store.write(table, id, row)
  }
}

function transition(store: DataTables, previous: TablePatch[], next: TablePatch[]) {
  const overlay = new TableOverlay(store)
  let protectedRows = false
  for (const patch of previous.toReversed()) if (!overlay.change(patch, true)) protectedRows = true
  if (!next.every(patch => overlay.change(patch)) || !overlay.valid()) return { applied: false, protectedRows }
  overlay.commit()
  return { applied: true, protectedRows }
}

const kept = '数据表中有后来修改过的记录，已保留这些修改。'
const conflict = '数据表记录或约束已变化，本批变更未应用。请打开数据表核对。'
export function adoptTableChanges(store: DataTables, previous: string | undefined, change: ReplyWrite) {
  const old = previous ? store.patches([previous], 'reply') : []
  const staged = store.patches([...change.inheritFrom, change.runId], 'draft')
  const extend = change.operation.result.kind === 'extend'
  const { applied, protectedRows } = transition(store, extend ? [] : old, staged)
  // 续写和未能应用的新批次都保留已生效的起点，不重放独立操作。
  const retained = extend || !applied ? old : []
  for (const patch of [...retained, ...(applied ? staged : [])]) store.log(patch, 'reply', change.replyId, change.runId)
  return !applied ? conflict : protectedRows ? kept : null
}
export function selectTableChanges(store: DataTables, previous: string | undefined, runId?: string) {
  const { applied, protectedRows } = transition(
    store,
    previous ? store.patches([previous], 'reply') : [],
    runId ? store.patches([runId], 'reply') : []
  )
  return !applied ? conflict : protectedRows ? kept : null
}
export function deleteTableChanges(
  store: DataTables,
  session: Session,
  targets: ChatMessage[],
  anchor: string | null,
  relations: ReplyRelations
) {
  // 用户消息与回复可共用运行 ID。只撤出被删除回复的当前版本，按执行顺序而非消息位置倒放。
  const selected = new Set(targets.map(m => relations.saved.get(m.id)))
  const runs = relations.runs.filter(run => selected.has(run.id)).map(run => run.id)
  const { applied, protectedRows } = transition(store, store.patches(runs, 'reply'), [])
  store.db.prepare(`UPDATE data_changes SET anchor=? WHERE kind='direct'
    AND table_id IN (SELECT id FROM data_tables WHERE session_id=?)
    AND anchor IN (SELECT value FROM json_each(?))`).run(anchor, session.id, JSON.stringify(targets.map(message => message.id)))
  return !applied ? conflict : protectedRows ? kept : null
}

/** 复制被保留消息的实际版本与独立操作，不复制工具调用、授权或可切换版本。 */
export function forkTables(store: DataTables, source: Session, target: string, prefix: ChatMessage[]) {
  const sets = store.db.prepare('SELECT * FROM data_tables WHERE session_id=?').all(source.id) as {
    id: string
    instance_id: string
    entity_id: string
    config_json: string
  }[]
  const anchors = new Set(prefix.map(m => m.id)),
    selected = new Set(prefix.filter(savedModelReply).map(m => m.runId))
  for (const set of sets) {
    const table = tableKey(set.instance_id, { session: target, entity: set.entity_id })
    store.db
      .prepare('INSERT INTO data_tables(id,instance_id,session_id,entity_id,config_json) VALUES(?,?,?,?,?)')
      .run(table, set.instance_id, target, set.entity_id, set.config_json)
    const changes = store.db
      .prepare(`SELECT anchor,kind,run_id,patch FROM data_changes WHERE table_id=? AND kind!='draft' ORDER BY sequence`)
      .all(set.id) as { anchor: string | null; kind: string; run_id: string | null; patch: string }[]
    for (const row of changes) {
      if ((row.anchor && !anchors.has(row.anchor)) || (row.kind === 'reply' && (!row.run_id || !selected.has(row.run_id)))) continue
      const { before: expected, after } = JSON.parse(row.patch) as TablePatch
      const before = store.row(table, after.id)
      // 续写版本继承原回复的变更。原回复之后的独立登记优先，不能被继承项再次覆盖。
      if (row.kind === 'reply' && before?.revision !== expected?.revision) continue
      store.write(table, after.id, after)
      store.log({ table, before, after }, 'direct', row.anchor)
    }
  }
}
