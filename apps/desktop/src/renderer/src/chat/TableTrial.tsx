import { useState } from 'react'
import type { ChatResult } from '@chatsupi/core/chat-contracts'
import {
  applyTableAction,
  cellIssue,
  fieldKinds,
  initialCells,
  numericField,
  tableSchema,
  type Cells,
  type TableConfig,
  type TableField,
} from '@chatsupi/core/data-table'
import { Button } from '../components/ui/button'
import { RowFields } from './TableRecords'

function inferField(values: string[]): Pick<TableField, 'kind' | 'places'> {
  if (values.length && values.every(value => /^-?(0|[1-9]\d*)(\.\d{1,6})?$/.test(value) && String(Number(value)) === value)) {
    const places = Math.max(...values.map(v => v.split('.')[1]?.length ?? 0))
    return places ? { kind: 'decimal', places } : { kind: 'integer' }
  }
  if (values.length && values.every(value => !cellIssue({ kind: 'date', id: 'date', name: '日期' }, value))) return { kind: 'date' }
  return { kind: 'text' }
}

function fromClipboard(input: string, config: TableConfig) {
  const [header, ...rows] = input
    .replace(/\r\n?/g, '\n')
    .replace(/\n+$/, '')
    .split('\n')
    .map(line => line.split('\t'))
  if (!rows.length || rows.length > 50 || header.length > 64 || rows.some(row => row.length !== header.length))
    throw new Error('请粘贴一行表头和 1 到 50 行样例。每行列数要一致，最多 64 列。')
  const names = header.map(n => n.trim())
  if (new Set(names).size !== names.length || names.some(n => !n || n.length > 80)) throw new Error('表头不能为空或重复，每列名称最多 80 个字。')
  const fields: TableField[] = names.map((name, i) => ({
    id: i === 0 ? config.fields[0].id : crypto.randomUUID(),
    name,
    ...inferField(rows.map(row => row[i]).filter(Boolean)),
  }))
  const initial = rows.map(row =>
    Object.fromEntries(fields.flatMap((f, i) => (row[i] === '' ? [] : [[f.id, numericField(f) ? Number(row[i]) : row[i]]])))
  )
  const views = config.views.map(view => (view.kind === 'rows' ? { ...view, fields: fields.map(f => f.id), model: false } : view))
  const parsed = tableSchema.safeParse({ ...config, fields, initial, views })
  if (!parsed.success) throw new Error('样例不符合数据表限制，请检查数值精度、列长度和已有视图。')
  return parsed.data
}

export function TableSample({ config, change }: { config: TableConfig; change: (next: TableConfig) => void }) {
  const [input, setInput] = useState('')
  const [sample, setSample] = useState<TableConfig>()
  const [error, setError] = useState('')
  function parse() {
    try {
      setSample(fromClipboard(input, config))
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法识别表格')
    }
  }
  return (
    <details className="settings-disclosure settings-fold">
      <summary>从表格粘贴</summary>
      <div className="context-editor-stack">
        <label>
          带表头的样例
          <textarea
            placeholder="从电子表格复制，列之间用制表符分隔"
            rows={4}
            value={input}
            onChange={e => {
              setInput(e.target.value)
              setSample(undefined)
              setError('')
            }}
          />
        </label>
        <p className="hint">仅在本机识别。确认后会替换当前字段，样例会作为初始记录随配置分享。</p>
        {error && (
          <p role="alert" className="error-box">
            {error}
          </p>
        )}
        {sample && <p className="hint">{sample.fields.map(f => `${f.name}（${fieldKinds[f.kind]}）`).join('、')}</p>}
        <div>
          {sample ? (
            <Button variant="secondary" onClick={() => change({ ...sample, scope: config.scope })}>
              使用字段和 {sample.initial.length} 条初始记录
            </Button>
          ) : (
            <Button disabled={!input.trim()} variant="secondary" onClick={parse}>
              识别字段
            </Button>
          )}
        </div>
      </div>
    </details>
  )
}

type Preview = Extract<ChatResult, { kind: 'table.preview' }>
const describe = (fields: TableField[], values: Cells) =>
  fields.flatMap(f => (values[f.id] === undefined ? [] : [`${f.name}：${values[f.id]}`])).join(' · ')

export function TableTrial({ config }: { config: TableConfig }) {
  const [items, setItems] = useState(config.initial)
  const [archived, setArchived] = useState<Cells[]>([])
  const [selected, select] = useState(''),
    [index, pick] = useState(0)
  const [args, setArgs] = useState<Cells>({})
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const action = config.actions.find(a => a.id === selected)
  const fields = config.fields.filter(f => action?.changes.some(c => c.field === f.id && c.value === undefined))
  const existing = action && action.kind !== 'create'
  const reset = () => {
    setItems(config.initial)
    setArchived([])
    select('')
    pick(0)
    setArgs({})
    setPreview(undefined)
    setError('')
  }
  async function run() {
    setBusy(true)
    setError('')
    try {
      let initial = items
      if (action) {
        const values = applyTableAction(config, action, args, existing ? { values: items[index], archived: false } : undefined)
        initial =
          action.kind === 'create'
            ? [...items, values]
            : action.kind === 'archive'
              ? items.filter((_, i) => i !== index)
              : items.map((row, i) => (i === index ? values : row))
      }
      const hidden = action?.kind === 'archive' ? [...archived, items[index]] : archived
      const sample = tableSchema.safeParse({ ...config, initial: [...initial, ...hidden] })
      if (!sample.success) throw new Error(sample.error.issues[0].message)
      const result = await window.chatsupiChat.command({ type: 'table.preview', config: { ...sample.data, initial } })
      if (result.kind === 'table.preview') {
        setPreview(result)
        setItems(initial)
        setArchived(hidden)
        if (index >= initial.length) pick(0)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '试用失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="context-editor-stack">
      <p className="hint">从初始记录开始，每次试用只改变这里的样例。不会调用模型或写入真实数据。</p>
      <label className="setting-row">
        试用操作
        <select
          className="settings-choice"
          disabled={busy}
          value={selected}
          onChange={e => {
            const id = e.target.value,
              item = config.actions.find(a => a.id === id)
            select(id)
            setError('')
            setArgs(initialCells(config.fields.filter(f => item?.changes.some(c => c.field === f.id && c.value === undefined))))
          }}
        >
          <option value="">只查看视图</option>
          {config.actions.map(a => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      {existing &&
        (items.length ? (
          <label className="setting-row">
            样例记录
            <select className="settings-choice" disabled={busy} value={index} onChange={e => pick(Number(e.target.value))}>
              {items.map((row, i) => (
                <option key={i} value={i}>
                  {i + 1} · {String(row[config.fields[0].id] ?? '未填写')}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="hint">请先添加初始记录，或试用新增操作。</p>
        ))}
      {!!fields.length && <RowFields fields={fields} values={args} change={setArgs} />}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy || (!!existing && !items.length)} onClick={() => void run()}>
          {action ? '试用并查看结果' : '查看结果'}
        </Button>
        <Button variant="quiet" disabled={busy} onClick={reset}>
          重置试用
        </Button>
      </div>
      {error && (
        <p className="error-box" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <div className="context-editor-stack" role="status">
          <p className="hint">当前样例 · {items.length} 条</p>
          {preview.views.map(({ name, result }) => (
            <div key={name} className="hint">
              <strong>{name}：</strong>
              {'issue' in result
                ? result.issue
                : 'rows' in result
                  ? result.rows.map(r => describe(config.fields, r.values)).join(' / ') || '无记录'
                  : result.kind === 'list'
                    ? result.value.join(' / ') || '无记录'
                    : result.kind === 'boolean'
                      ? result.value
                        ? '是'
                        : '否'
                      : String(result.value)}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
