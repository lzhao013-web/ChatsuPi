import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { rowIssue, scaleOf, type Cells, type TableConfig, type TablePage, type TableRow, type TableView } from '../contracts/data-table'
import type { ContentResult } from '../contracts/entity-content'

export function migrateDataTables(db: Database.Database) {
  const parent = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='entities'").get() ? 'entities' : 'entity_refs'
  db.exec(`CREATE TABLE data_tables (
    id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    entity_id TEXT REFERENCES ${parent}(id) ON DELETE CASCADE, scene_id TEXT REFERENCES scenes(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 0, config_json TEXT NOT NULL);
    CREATE INDEX data_instances ON data_tables(instance_id);
    CREATE INDEX data_sessions ON data_tables(session_id);
    CREATE TABLE data_rows (table_id TEXT NOT NULL REFERENCES data_tables(id) ON DELETE CASCADE,
      id TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY(table_id,id));
    CREATE TABLE data_changes (sequence INTEGER PRIMARY KEY, table_id TEXT NOT NULL REFERENCES data_tables(id) ON DELETE CASCADE,
      run_id TEXT REFERENCES chat_runs(id) ON DELETE CASCADE, call_id TEXT, anchor TEXT, kind TEXT NOT NULL, patch TEXT NOT NULL, UNIQUE(run_id,call_id));
    CREATE INDEX data_history ON data_changes(table_id,sequence);`)
}
export interface TablePatch {
  table: string
  before: TableRow | null
  after: TableRow
}
export type RowOverlay = Map<string, TableRow | null>
export interface TableOwner {
  session?: string
  entity?: string
  scene?: string
}
interface Selection {
  offset: number
  archived?: boolean
  search?: string
  view?: TableView
  filter?: Cells
}
export const tableKey = (instance: string, { session, entity, scene }: TableOwner) => [instance, session, entity, scene].join(':')
const readRows = (rows: unknown[]) => (rows as { content: string }[]).map(r => JSON.parse(r.content) as TableRow)
const ops = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }
// 字段标识已经过限定字符校验。用户填写的列名、筛选值和查询文字一律作为参数传入。
const column = (id: string) => `json_extract(content,'$.values."${id}"')`
export class DataTables {
  constructor(readonly db: Database.Database) {}
  create(instance: string, owner: TableOwner, config: TableConfig) {
    const table = tableKey(instance, owner)
    const created = this.db
      .prepare(
        'INSERT INTO data_tables(id,instance_id,session_id,entity_id,scene_id,config_json) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING'
      )
      .run(table, instance, owner.session ?? null, owner.entity ?? null, owner.scene ?? null, JSON.stringify(config.fields))
    if (created.changes)
      for (const values of config.initial) {
        const after = { id: randomUUID(), revision: randomUUID(), source: '初始记录', values, archived: false }
        this.write(table, after.id, after)
        this.log({ table, before: null, after }, 'direct', null)
      }
  }
  remove(instance: string) {
    this.db.prepare('DELETE FROM data_tables WHERE instance_id=?').run(instance)
  }
  configure(instance: string, old: TableConfig, next: TableConfig) {
    if (next.scope !== old.scope) throw new Error('不能改变已有数据表的保存范围，请新建数据表')
    if (JSON.stringify(next.fields) === JSON.stringify(old.fields)) return
    if (old.fields.some(f => !next.fields.some(n => n.id === f.id && n.kind === f.kind)))
      throw new Error('请保留已保存的字段和类型，以便读取已有记录和历史版本。')
    const sets = this.db.prepare('SELECT id FROM data_tables WHERE instance_id=?').all(instance) as { id: string }[]
    for (const { id } of sets) {
      const rows = readRows(this.db.prepare('SELECT content FROM data_rows WHERE table_id=?').all(id))
      for (const row of rows) {
        const issue = rowIssue(next.fields, row.values)
        if (issue) throw new Error(`已有记录不兼容：${issue}`)
      }
      for (const f of next.fields.filter(f => f.unique)) {
        const values = rows.map(row => row.values[f.id]).filter(v => v !== undefined)
        if (new Set(values).size !== values.length) throw new Error(`已有记录中「${f.name}」重复`)
      }
    }
    this.db.prepare('UPDATE data_tables SET config_json=?,revision=revision+1 WHERE instance_id=?').run(JSON.stringify(next.fields), instance)
  }
  revision(table: string) {
    const row = this.db.prepare('SELECT revision FROM data_tables WHERE id=?').get(table) as { revision: number } | undefined
    if (!row) throw new Error('数据表已移除或尚未初始化')
    return row.revision
  }
  row(table: string, id: string, overlay?: RowOverlay): TableRow | null {
    if (overlay?.has(id)) return overlay.get(id)!
    const row = this.db.prepare('SELECT content FROM data_rows WHERE table_id=? AND id=?').get(table, id) as { content: string } | undefined
    return row ? JSON.parse(row.content) : null
  }
  private source(table: string, overlay?: RowOverlay) {
    const params: (number | string)[] = [table]
    let sql = 'SELECT id,content,rowid AS position FROM data_rows WHERE table_id=?'
    if (overlay?.size) {
      const rows = JSON.stringify(Object.fromEntries(overlay))
      sql += ` AND id NOT IN (SELECT key FROM json_each(?)) UNION ALL SELECT key,value,NULL FROM json_each(?) WHERE type='object'`
      params.push(rows, rows)
    }
    return { from: `FROM (${sql})`, params }
  }
  valid(table: string, row: TableRow, overlay?: RowOverlay) {
    const fields = this.db.prepare('SELECT config_json FROM data_tables WHERE id=?').pluck().get(table) as string | undefined
    if (!fields) return false
    const schema: TableConfig['fields'] = JSON.parse(fields)
    if (rowIssue(schema, row.values)) return false
    const { from, params } = this.source(table, overlay)
    return !schema.some(
      f =>
        f.unique &&
        row.values[f.id] !== undefined &&
        this.db.prepare(`SELECT 1 ${from} WHERE id<>? AND ${column(f.id)}=? LIMIT 1`).get(...params, row.id, sqlValue(row.values[f.id]))
    )
  }
  query(table: string, config: TableConfig, options: Selection & { overlay?: RowOverlay }): TablePage | ContentResult {
    return this.select(config, options, this.source(table, options.overlay), this.revision(table))
  }
  preview(config: TableConfig, views = config.views) {
    // 试用只查询表单提供的行，不读取真实表，也不写入数据库。
    const sample = JSON.stringify(
      config.initial.map((values, id) => ({ id: String(id), revision: '', values, archived: false, source: '试用' }))
    )
    return views.map(view => ({
      name: view.name,
      result: this.select(
        config,
        { view, offset: 0 },
        { from: 'FROM (SELECT key AS id,value AS content,key AS position FROM json_each(?))', params: [sample] },
        0
      ),
    }))
  }
  private select(
    config: TableConfig,
    options: Selection,
    source: { from: string; params: (number | string)[] },
    revision: number
  ): TablePage | ContentResult {
    const { view, search, filter } = options
    const { from, params } = source
    let sql = `${from} WHERE json_extract(content,'$.archived')=?`
    params.push(options.archived ? 1 : 0)
    if (search) {
      sql += " AND EXISTS (SELECT 1 FROM json_each(content,'$.values') WHERE instr(lower(value),lower(?)))"
      params.push(search)
    }
    for (const c of view?.where ?? []) {
      sql += ` AND ${column(c.field)} ${ops[c.op]} ?`
      params.push(sqlValue(c.value))
    }
    for (const [id, value] of Object.entries(filter ?? {})) {
      if (!view?.fields.includes(id)) throw new Error('不能按未开放的列查询')
      sql += ` AND ${column(id)}=?`
      params.push(sqlValue(value))
    }
    const scalar = (expr: string) =>
      this.db
        .prepare(`SELECT ${expr} ${sql}`)
        .pluck()
        .get(...params) as number
    if (view?.kind === 'sum') {
      const f = config.fields.find(f => f.id === view.fields[0])!,
        scale = scaleOf(f)
      const total = scalar(`total(round(${column(f.id)} * ${scale}))`)
      return Number.isSafeInteger(total) ? { kind: 'number', value: total / scale } : { issue: '求和超出精确数值范围' }
    }
    const total = scalar('count(*)')
    if (view?.kind === 'count') return { kind: 'number', value: total }
    if (view?.kind === 'exists') return { kind: 'boolean', value: total > 0 }
    const direction = view?.descending ? 'DESC' : 'ASC'
    const order = !view ? 'position DESC,' : view.order ? `${column(view.order)} ${direction}, position ${direction},` : 'position,'
    const rows = readRows(
      this.db.prepare(`SELECT content ${sql} ORDER BY ${order} id LIMIT ? OFFSET ?`).all(...params, view?.limit ?? 20, options.offset)
    )
    if (view?.kind === 'list') return { kind: 'list', value: rows.map(r => view.fields.map(id => r.values[id] ?? '').join(' · ')) }
    if (view)
      for (const row of rows)
        row.values = Object.fromEntries(view.fields.filter(id => row.values[id] !== undefined).map(id => [id, row.values[id]]))
    return { rows, total, revision }
  }
  page(table: string, config: TableConfig, options: { offset: number; archived: boolean; search: string }): TablePage {
    const result = this.query(table, config, options)
    if (!('rows' in result)) throw new Error('需要记录列表')
    return result
  }
  write(table: string, id: string, value: TableRow | null) {
    if (!value) this.db.prepare('DELETE FROM data_rows WHERE table_id=? AND id=?').run(table, id)
    else
      this.db
        .prepare('INSERT INTO data_rows VALUES(?,?,?) ON CONFLICT(table_id,id) DO UPDATE SET content=excluded.content')
        .run(table, id, JSON.stringify(value))
    this.db.prepare('UPDATE data_tables SET revision=revision+1 WHERE id=?').run(table)
  }
  log(patch: TablePatch, kind: 'direct' | 'draft' | 'reply', anchor: string | null, run?: string, call?: string) {
    this.db
      .prepare('INSERT INTO data_changes(table_id,run_id,call_id,anchor,kind,patch) VALUES(?,?,?,?,?,?)')
      .run(patch.table, run ?? null, call ?? null, anchor, kind, JSON.stringify(patch))
  }
  patches(runs: readonly string[], kind: 'draft' | 'reply') {
    if (!runs.length) return []
    const patches = this.db.prepare(`SELECT patch FROM data_changes WHERE kind=? AND run_id IN (SELECT value FROM json_each(?))
      ORDER BY sequence`).pluck().all(kind, JSON.stringify(runs)) as string[]
    return patches.map(patch => JSON.parse(patch) as TablePatch)
  }
  writeMessageIds(selected: ReadonlyMap<string, string>): string[] {
    if (!selected.size) return []
    return this.db
      .prepare(`SELECT DISTINCT anchor FROM data_changes WHERE kind='reply' AND run_id IN (SELECT value FROM json_each(?))`)
      .pluck()
      .all(JSON.stringify([...selected.values()])) as string[]
  }
  recorded(run: string, call: string) {
    const change = this.db.prepare('SELECT patch FROM data_changes WHERE run_id=? AND call_id=?').pluck().get(run, call) as string | undefined
    return change && (JSON.parse(change) as TablePatch).after
  }
}
const sqlValue = (v: Cells[string]) => (typeof v === 'boolean' ? Number(v) : v)
