import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import type { ChatCommand, Session } from '@chatsupi/core/chat-contracts'
import {
  initialCells,
  numericField,
  rowIssue,
  scaleOf,
  tableScopes,
  type Cell,
  type Cells,
  type TableConfig,
  type TableField,
  type TablePage,
} from '@chatsupi/core/data-table'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { ResourceAdd, ResourceEditor, ResourceItem, SettingsSection } from '../components/ui/settings'

export function CellInput({ field, label, value, change }: { field: TableField; label: string; value?: Cell; change: (value?: Cell) => void }) {
  if (field.kind === 'boolean' || field.kind === 'choice')
    return (
      <label>
        {label}
        <select
          className="settings-choice"
          value={value === undefined ? '' : String(value)}
          onChange={e => change(!e.target.value ? undefined : field.kind === 'boolean' ? e.target.value === 'true' : e.target.value)}
        >
          <option value="">未填写</option>
          {field.kind === 'boolean' ? (
            <>
              <option value="true">是</option>
              <option value="false">否</option>
            </>
          ) : (
            field.options?.map((v, i) => (
              <option key={i} value={v}>
                {v}
              </option>
            ))
          )}
        </select>
      </label>
    )
  const number = numericField(field)
  return (
    <label>
      {label}
      <input
        type={number ? 'number' : field.kind === 'date' ? 'date' : 'text'}
        maxLength={8192}
        step={number ? 1 / scaleOf(field) : undefined}
        value={value === undefined ? '' : String(value)}
        placeholder={value === undefined ? '未填写' : undefined}
        onChange={e =>
          change(
            number
              ? e.target.value === ''
                ? undefined
                : e.target.valueAsNumber
              : field.kind === 'date' && !e.target.value
                ? undefined
                : e.target.value
          )
        }
      />
    </label>
  )
}

export function RowFields({ fields, values, change }: { fields: TableField[]; values: Cells; change: (values: Cells) => void }) {
  return (
    <div className="context-form-grid">
      {fields.map(f => (
        <CellInput
          key={f.id}
          label={f.name + (f.required ? '（必填）' : '')}
          field={f}
          value={values[f.id]}
          change={value => {
            const next = { ...values }
            if (value === undefined) delete next[f.id]
            else next[f.id] = value
            change(next)
          }}
        />
      ))}
    </div>
  )
}

export function TableRecords({
  session,
  instanceId,
  name,
  config,
  save,
  close,
  active,
}: {
  session: Session
  instanceId: string
  name: string
  config: TableConfig
  save: (command: ChatCommand) => Promise<void>
  close: () => void
  active: boolean
}) {
  const [page, setPage] = useState<TablePage>()
  const [search, setSearch] = useState(''),
    [archived, setArchived] = useState(false),
    [offset, setOffset] = useState(0)
  const [selected, select] = useState<string | null>(),
    [edit, setEdit] = useState<{ values: Cells; revision: number }>()
  const [reload, refresh] = useState(0),
    [busy, setBusy] = useState(false)
  const [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const { discard, confirmDialog } = useConfirm()
  const { id: sessionId, version } = session
  const memberId = session.scene ? session.entityId : undefined
  const target = { sessionId, version, memberId, instanceId }
  useEffect(() => {
    let live = true
    setPage(undefined)
    setError('')
    void window.chatsupiChat
      .command({ type: 'table.page', sessionId, version, memberId, instanceId, offset, search, archived })
      .then(result => {
        if (!live || result.kind !== 'table') return
        if (offset && !result.page.rows.length) {
          setOffset(0)
          return
        }
        setPage(result.page)
      })
      .catch(e => {
        if (live) setError(e.message)
      })
    return () => {
      live = false
    }
  }, [sessionId, version, memberId, instanceId, offset, search, archived, reload, active])
  const original = selected === null ? undefined : (page?.rows.find(row => row.id === selected) ?? page?.rows[0])
  const draft = edit?.values ?? original?.values ?? initialCells(config.fields)
  const issue = rowIssue(config.fields, draft)
  const stale = edit && edit.revision !== page?.revision
  const locked = busy || active || !page || !!stale
  const leave = async (action: () => void) => {
    if (busy || (edit && !(await discard('离开后不会保留这条记录的修改。')))) return
    setError('')
    setNotice('')
    setEdit(undefined)
    action()
  }
  const submit = async (toggle = false) => {
    if (locked || !page || issue || (!toggle && !edit) || (toggle && !original)) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await save({
        type: 'table.save',
        ...target,
        revision: page.revision,
        rowId: original?.id,
        values: draft,
        archived: toggle ? !archived : archived,
      })
      if (!original) {
        setSearch('')
        setOffset(0)
      }
      setEdit(undefined)
      select(toggle ? undefined : original?.id)
      refresh(n => n + 1)
      setNotice(toggle ? (archived ? '已恢复记录。' : '已归档，可在已归档中恢复。') : '记录已保存。')
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }
  const copy = async () => {
    if (!page) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const records: Cells[] = []
      do {
        const r = await window.chatsupiChat.command({ type: 'table.page', ...target, search, archived, offset: records.length })
        if (r.kind !== 'table' || r.page.revision !== page.revision) throw new Error('数据表已变化，请刷新后再复制。')
        records.push(
          ...r.page.rows.map(row =>
            Object.fromEntries(config.fields.filter(f => row.values[f.id] !== undefined).map(f => [f.name, row.values[f.id]]))
          )
        )
      } while (records.length < page.total)
      await window.chatsupiChat.copyText(JSON.stringify(records, null, 2))
      setNotice(`已复制 ${records.length} 条记录。`)
    } catch (e) {
      setError(e instanceof Error ? e.message : '复制失败')
    } finally {
      setBusy(false)
    }
  }
  const paging = (page?.total ?? 0) > 20
  return (
    <>
      <Dialog
        title={name}
        className="memory-editor-dialog"
        onClose={() => void leave(close)}
        onSave={() => void submit()}
        footer={
          <>
            {error && (
              <p role="alert" className="error-box">
                {error}
              </p>
            )}
            <div className="app-dialog-actions">
              {notice && (
                <p role="status" className="settings-notice me-auto">
                  {notice}
                </p>
              )}
              <Button variant="secondary" disabled={busy} onClick={() => void leave(close)}>
                关闭
              </Button>
              <Button disabled={locked || !edit || !!issue} onClick={() => void submit()}>
                保存记录
              </Button>
            </div>
          </>
        }
      >
        <div className="context-editor-stack">
          <p className="hint">{tableScopes[config.scope]} · 手动登记不随回复撤销。</p>
          {active && (
            <p role="status" className="warning-box">
              生成中，仅可查看记录。
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <label className="ui-search min-w-0 flex-1">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                maxLength={200}
                aria-label="查找记录"
                placeholder="查找记录…"
                disabled={!!edit || busy}
                value={search}
                onChange={e => {
                  setSearch(e.target.value)
                  setOffset(0)
                  select(undefined)
                }}
              />
            </label>
            <label className="check-label">
              <input
                type="checkbox"
                checked={archived}
                disabled={!!edit || busy}
                onChange={e => {
                  setArchived(e.target.checked)
                  setOffset(0)
                  select(undefined)
                }}
              />
              已归档
            </label>
            <button type="button" className="text-button" disabled={busy} onClick={() => void leave(() => refresh(n => n + 1))}>
              刷新
            </button>
          </div>
          {stale && page && (
            <p className="warning-box" role="alert">
              数据表已变化，请刷新后再编辑。
            </p>
          )}
          <ResourceEditor
            label="数据记录"
            tools={<p className="hint">{page ? `${page.total} 条记录` : error ? '读取失败' : '正在读取…'}</p>}
            items={page?.rows.map(row => (
              <ResourceItem key={row.id} disabled={busy} aria-pressed={row.id === original?.id} onClick={() => void leave(() => select(row.id))}>
                <strong>{String(row.values[config.fields[0].id] ?? '未填写')}</strong>
                <small>
                  {config.fields
                    .slice(1, 3)
                    .map(f => row.values[f.id])
                    .filter(v => v !== undefined)
                    .join(' · ') || row.source}
                </small>
              </ResourceItem>
            ))}
            actions={
              <>
                {paging && page && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="quiet"
                      disabled={!offset || busy}
                      onClick={() =>
                        void leave(() => {
                          setOffset(offset - 20)
                          select(undefined)
                        })
                      }
                    >
                      上一页
                    </Button>
                    <Button
                      size="sm"
                      variant="quiet"
                      disabled={offset + 20 >= page.total || busy}
                      onClick={() =>
                        void leave(() => {
                          setOffset(offset + 20)
                          select(undefined)
                        })
                      }
                    >
                      下一页
                    </Button>
                  </div>
                )}
                {!archived && (
                  <ResourceAdd
                    disabled={locked}
                    onClick={() =>
                      void leave(() => {
                        select(null)
                        setEdit({ values: initialCells(config.fields), revision: page!.revision })
                      })
                    }
                  >
                    新增记录
                  </ResourceAdd>
                )}
                {!!page?.total && (
                  <button type="button" className="text-button" disabled={busy} onClick={() => void copy()}>
                    复制查询结果 · JSON
                  </button>
                )}
              </>
            }
          >
            {archived && !original ? (
              <p className="hint">没有匹配的已归档记录。</p>
            ) : (
              <SettingsSection
                title={original ? '记录详情' : '新建记录'}
                action={
                  original && (
                    <Button size="sm" variant="quiet" disabled={locked || !!edit} onClick={() => void submit(true)}>
                      {archived ? '恢复记录' : '归档记录'}
                    </Button>
                  )
                }
              >
                {original && <p className="hint">最近修改：{original.source}</p>}
                <fieldset disabled={locked || archived}>
                  <RowFields
                    fields={config.fields}
                    values={draft}
                    change={values => {
                      setEdit({ values, revision: page!.revision })
                      setError('')
                      setNotice('')
                    }}
                  />
                </fieldset>
                {issue && edit && (
                  <p className="error-box" role="alert">
                    {issue}
                  </p>
                )}
              </SettingsSection>
            )}
          </ResourceEditor>
        </div>
      </Dialog>
      {confirmDialog}
    </>
  )
}
