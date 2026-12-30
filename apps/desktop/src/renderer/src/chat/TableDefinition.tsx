import { useState, type ReactNode } from 'react'
import { Button } from '../components/ui/button'
import { ResourceAdd, ResourceRemove, SettingsSection, SettingSwitch } from '../components/ui/settings'
import {
  actionKinds,
  fieldKinds,
  initialCells,
  numericField,
  tableSchema,
  tableScopes,
  viewKinds,
  writeModes,
  type Cells,
  type TableAction,
  type TableCondition,
  type TableConfig,
  type TableField,
  type TableView,
} from '@chatsupi/core/data-table'
import { CellInput, RowFields } from './TableRecords'
import { TableSample, TableTrial } from './TableTrial'

const comparison = { eq: '等于', ne: '不等于', gte: '至少', lte: '至多', gt: '大于', lt: '小于' }
const changeTypes = { set: '设置为', add: '增加', subtract: '减少' }
type Member = { id: string; name: string }
function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string
  options: Partial<Record<T, string>>
  value: T
  onChange: (value: T) => void
  disabled?: boolean
}) {
  return (
    <label className="setting-row">
      {label}
      <select className="settings-choice" disabled={disabled} value={value} onChange={e => onChange(e.target.value as T)}>
        {Object.entries<string | undefined>(options).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  )
}
function Group({ title, summary, children }: { title: string; summary: string; children: ReactNode }) {
  return (
    <details className="settings-disclosure settings-fold">
      <summary>
        <span>{title}</span>
        <small>{summary}</small>
      </summary>
      <div className="context-editor-stack">{children}</div>
    </details>
  )
}
function FieldEditor({ field: f, fixed, patch }: { field: TableField; fixed: boolean; patch: (update: Partial<TableField>) => void }) {
  return (
    <>
      <label className="setting-row">
        字段名称
        <input value={f.name} maxLength={80} onChange={e => patch({ name: e.target.value })} />
      </label>
      <Choice
        label="字段类型"
        options={fieldKinds}
        value={f.kind}
        disabled={fixed}
        onChange={kind =>
          patch({
            kind,
            options: kind === 'choice' ? ['选项一', '选项二'] : undefined,
            initial: undefined,
            min: undefined,
            max: undefined,
            places: undefined,
          })
        }
      />
      {f.kind === 'choice' && (
        <label>
          可选值，每行一个
          <textarea value={f.options?.join('\n') ?? ''} onChange={e => patch({ options: e.target.value.split('\n') })} />
        </label>
      )}
      {f.kind === 'decimal' && (
        <label className="setting-row">
          小数位数
          <input type="number" min={0} max={6} value={f.places ?? 2} onChange={e => patch({ places: e.target.valueAsNumber })} />
        </label>
      )}
      {numericField(f) && (
        <div className="context-form-grid">
          {(['min', 'max'] as const).map(key => (
            <label key={key}>
              {key === 'min' ? '最小值' : '最大值'}
              <input
                type="number"
                value={f[key] ?? ''}
                placeholder="不限制"
                onChange={e => patch({ [key]: e.target.value === '' ? undefined : e.target.valueAsNumber })}
              />
            </label>
          ))}
        </div>
      )}
      <CellInput label="默认值" field={f} value={f.initial} change={initial => patch({ initial })} />
      <SettingSwitch label="必填" description="新增和修改时都需要填写。" checked={!!f.required} change={required => patch({ required })} />
      <SettingSwitch
        label="值不能重复"
        description="归档后仍保留已用的编号等唯一值。"
        checked={!!f.unique}
        change={unique => patch({ unique })}
      />
    </>
  )
}
function Conditions({ fields, where, change }: { fields: TableField[]; where: TableCondition[]; change: (where: TableCondition[]) => void }) {
  return (
    <SettingsSection
      title="同时满足以下条件"
      action={
        <Button
          variant="secondary"
          size="sm"
          onClick={() => change([...where, { field: fields[0].id, op: 'eq', value: fields[0].initial ?? '' }])}
        >
          添加条件
        </Button>
      }
    >
      {where.map((c, index) => {
        const patch = (p: Partial<TableCondition>) => change(where.map((item, i) => (i === index ? { ...item, ...p } : item)))
        const f = fields.find(f => f.id === c.field)
        return (
          <div key={index} className="context-editor-stack">
            <Choice
              label="条件字段"
              options={Object.fromEntries(fields.map(f => [f.id, f.name]))}
              value={c.field}
              onChange={field => patch({ field, value: fields.find(f => f.id === field)?.initial ?? '' })}
            />
            <Choice label="比较方式" options={comparison} value={c.op} onChange={op => patch({ op })} />
            {f && <CellInput label="比较值" field={f} value={c.value} change={value => patch({ value: value ?? '' })} />}
            <button type="button" className="text-button" onClick={() => change(where.filter(item => item !== c))}>
              移除此条件
            </button>
          </div>
        )
      })}
    </SettingsSection>
  )
}
function Access({
  item,
  members,
  patch,
}: {
  item: TableView | TableAction
  members?: Member[]
  patch: (change: Pick<Partial<TableView>, 'members' | 'model'>) => void
}) {
  const writing = 'mode' in item
  return (
    <>
      <SettingSwitch
        label={writing ? '允许模型执行' : '允许模型查询'}
        checked={item.model}
        change={model => patch({ model })}
        description={writing ? '仅开放此操作，实际调用仍须授权。' : '只返回这里选定的结果，查询时检查授权。'}
      />
      {members && (
        <>
          <SettingSwitch
            label="仅限指定成员"
            description="未选成员不能使用此项，新成员也不会自动获得权限。"
            checked={!!item.members}
            change={on => patch({ members: on ? [] : undefined })}
          />
          {item.members && (
            <div className="processor-chips">
              {members.map(m => {
                const selected = item.members!.includes(m.id)
                return (
                  <button
                    type="button"
                    key={m.id}
                    className="ui-chip"
                    aria-pressed={selected}
                    onClick={() => patch({ members: selected ? item.members!.filter(id => id !== m.id) : [...item.members!, m.id] })}
                  >
                    {m.name}
                  </button>
                )
              })}
            </div>
          )}
        </>
      )}
    </>
  )
}
function ViewEditor({
  fields,
  view: v,
  members,
  patch,
}: {
  fields: TableField[]
  view: TableView
  members?: Member[]
  patch: (p: Partial<TableView>) => void
}) {
  const list = v.kind === 'list' || v.kind === 'rows'
  const numbers = fields.filter(numericField)
  return (
    <>
      <label className="setting-row">
        视图名称
        <input maxLength={80} value={v.name} onChange={e => patch({ name: e.target.value })} />
      </label>
      <Choice
        label="提供的结果"
        options={viewKinds}
        value={v.kind}
        onChange={kind =>
          patch({
            kind,
            order: undefined,
            limit: undefined,
            fields: kind === 'sum' && numbers.length ? [numbers[0].id] : [],
            publish: false,
            material: false,
            model: false,
          })
        }
      />
      {list && (
        <>
          <p className="hint">选择要返回的列，按选中顺序排列。</p>
          <div className="processor-chips">
            {fields.map(f => {
              const on = v.fields.includes(f.id)
              return (
                <button
                  key={f.id}
                  type="button"
                  className="ui-chip"
                  aria-pressed={on}
                  onClick={() => patch({ fields: on ? v.fields.filter(id => id !== f.id) : [...v.fields, f.id] })}
                >
                  {f.name}
                </button>
              )
            })}
          </div>
          <Choice
            label="排序字段"
            options={{ '': '按记录标识', ...Object.fromEntries(fields.map(f => [f.id, f.name])) }}
            value={v.order ?? ''}
            onChange={order => patch({ order: order || undefined })}
          />
          {v.order && (
            <Choice
              label="排序方向"
              options={{ asc: '升序', desc: '降序' }}
              value={v.descending ? 'desc' : 'asc'}
              onChange={key => patch({ descending: key === 'desc' })}
            />
          )}
          <label className="setting-row">
            {v.kind === 'list' ? '取前几条' : '每页条数'}
            <input
              type="number"
              min={1}
              max={100}
              value={v.limit ?? ''}
              placeholder="20"
              onChange={e => patch({ limit: e.target.value ? e.target.valueAsNumber : undefined })}
            />
          </label>
        </>
      )}
      {v.kind === 'sum' && (
        <Choice
          label="求和字段"
          options={Object.fromEntries(numbers.map(f => [f.id, f.name]))}
          value={v.fields[0] ?? ''}
          onChange={id => patch({ fields: [id] })}
        />
      )}
      <Conditions fields={fields} where={v.where} change={where => patch({ where })} />
      <SettingSwitch
        label="供其他模块引用"
        description={v.kind === 'rows' ? '面板只显示第一页的所选列。引用不会发送给模型。' : '仅在其他模块明确选择时读取，不自动展示。'}
        checked={v.publish}
        change={publish => patch({ publish, material: false })}
      />
      {v.publish && v.kind !== 'rows' && (
        <SettingSwitch
          label="允许作为模型材料"
          description="处理步骤明确选择后，才会发给该步骤的模型。"
          checked={!!v.material}
          change={material => patch({ material })}
        />
      )}
      <Access item={v} members={members} patch={patch} />
    </>
  )
}
function ActionEditor({
  fields,
  action: a,
  members,
  patch,
}: {
  fields: TableField[]
  action: TableAction
  members?: Member[]
  patch: (p: Partial<TableAction>) => void
}) {
  return (
    <>
      <label className="setting-row">
        操作名称
        <input maxLength={80} value={a.name} onChange={e => patch({ name: e.target.value })} />
      </label>
      <Choice label="操作类型" options={actionKinds} value={a.kind} onChange={kind => patch({ kind, changes: [], where: [], model: false })} />
      <Choice label="生效方式" options={writeModes} value={a.mode} onChange={mode => patch({ mode })} />
      <p className="hint">
        {a.mode === 'direct'
          ? '调用成功立即保存。停止、重新生成或删除回复都不会撤销。'
          : '正文采用时才保存。改选或删除回复时同步仍属于这一版的记录。'}
      </p>
      {a.kind !== 'create' && <Conditions fields={fields} where={a.where} change={where => patch({ where })} />}
      {a.kind !== 'archive' && (
        <SettingsSection title="修改哪些字段">
          {fields.map(f => {
            const c = a.changes.find(c => c.field === f.id)
            const update = (p: Partial<TableAction['changes'][number]>) => patch({ changes: a.changes.map(v => (v === c ? { ...v, ...p } : v)) })
            return (
              <div key={f.id} className="context-editor-stack">
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={!!c}
                    onChange={() => patch({ changes: c ? a.changes.filter(i => i !== c) : [...a.changes, { field: f.id, op: 'set' }] })}
                  />
                  {f.name}
                </label>
                {c && (
                  <>
                    {numericField(f) && (a.kind === 'update' || f.initial !== undefined || c.op !== 'set') && (
                      <Choice label={a.kind === 'create' ? `变更方式（默认值 ${f.initial ?? '未设置'}）` : '变更方式'} options={changeTypes} value={c.op} onChange={op => update({ op })} />
                    )}
                    <Choice
                      label="取值"
                      options={{ input: '调用时填写', fixed: '固定值' }}
                      value={c.value === undefined ? 'input' : 'fixed'}
                      onChange={v =>
                        update({
                          value:
                            v === 'input'
                              ? undefined
                              : (f.initial ?? (numericField(f) ? 1 : f.kind === 'boolean' ? false : (f.options?.[0] ?? ''))),
                        })
                      }
                    />
                    {c.value !== undefined && (
                      <CellInput label="固定值" field={f} value={c.value} change={value => update({ value: value ?? '' })} />
                    )}
                  </>
                )}
              </div>
            )
          })}
        </SettingsSection>
      )}
      <Access item={a} members={members} patch={patch} />
    </>
  )
}

export function TableDefinition({
  config,
  installed,
  members,
  change,
}: {
  config: TableConfig
  installed?: boolean
  members?: Member[]
  change: (value: TableConfig) => void
}) {
  const { fields, initial, actions, views } = config
  const [savedFields] = useState(() => new Set(installed ? fields.map(f => f.id) : []))
  const patch = (update: Partial<TableConfig>) => change({ ...config, ...update })
  const problem = tableSchema.safeParse(config).error?.issues[0]
  const scopes = members
    ? { scene: tableScopes.scene, member: tableScopes.member }
    : { session: tableScopes.session, entity: tableScopes.entity }
  return (
    <div className="module-field-groups">
      <Choice label="保存范围" value={config.scope} disabled={installed} options={scopes} onChange={scope => patch({ scope })} />
      <p className="hint">在会话的「上下文 → 数据表」管理记录。这里的设置和初始记录会随实体或场景分享。</p>
      {!installed && !initial.length && !actions.length && fields.length === 1 && <TableSample config={config} change={change} />}
      <SettingsSection
        title="字段"
        action={
          <ResourceAdd
            disabled={fields.length >= 64}
            onClick={() => patch({ fields: [...fields, { id: crypto.randomUUID(), name: `字段 ${fields.length + 1}`, kind: 'text' }] })}
          >
            添加字段
          </ResourceAdd>
        }
      >
        {fields.map(f => (
          <Group
            key={f.id}
            title={f.name || '未命名字段'}
            summary={[fieldKinds[f.kind], f.required && '必填', f.unique && '唯一'].filter(Boolean).join(' · ')}
          >
            <FieldEditor
              field={f}
              fixed={savedFields.has(f.id)}
              patch={value => patch({ fields: fields.map(i => (i === f ? { ...i, ...value } : i)) })}
            />
            {!savedFields.has(f.id) &&
              fields.length > 1 &&
              (actions.some(a => a.changes.some(c => c.field === f.id) || a.where.some(c => c.field === f.id)) ||
              views.some(v => v.where.some(c => c.field === f.id)) ? (
                <p className="hint">移除字段前，请先取消操作或筛选条件中的引用。</p>
              ) : (
                <ResourceRemove
                  onClick={() =>
                    patch({
                      fields: fields.filter(i => i !== f),
                      initial: initial.map(row => {
                        const values = { ...row }
                        delete values[f.id]
                        return values
                      }),
                      views: views.map(v => ({
                        ...v,
                        fields: v.fields.filter(id => id !== f.id),
                        order: v.order === f.id ? undefined : v.order,
                      })),
                    })
                  }
                >
                  移除字段
                </ResourceRemove>
              ))}
          </Group>
        ))}
      </SettingsSection>
      <Group title="初始记录" summary={`${initial.length} 条`}>
        <p className="hint">只在创建一份新数据时使用，不会覆盖已有记录。</p>
        {initial.map((values, i) => (
          <SettingsSection
            key={i}
            title={`记录 ${i + 1}`}
            action={<ResourceRemove onClick={() => patch({ initial: initial.filter((_, j) => j !== i) })}>移除</ResourceRemove>}
          >
            <RowFields
              fields={fields}
              values={values}
              change={(values: Cells) => patch({ initial: initial.map((r, j) => (i === j ? values : r)) })}
            />
          </SettingsSection>
        ))}
        <ResourceAdd onClick={() => patch({ initial: [...initial, initialCells(fields)] })}>添加初始记录</ResourceAdd>
      </Group>
      <Group title="视图与引用" summary={`${views.length} 个 · ${views.filter(v => v.model).length} 个允许查询`}>
        {views.map(v => (
          <Group key={v.id} title={v.name || '未命名视图'} summary={viewKinds[v.kind]}>
            <ViewEditor
              fields={fields}
              view={v}
              members={members}
              patch={value => patch({ views: views.map(i => (i === v ? { ...v, ...value } : i)) })}
            />
            <ResourceRemove onClick={() => patch({ views: views.filter(i => i !== v) })}>移除视图</ResourceRemove>
          </Group>
        ))}
        <ResourceAdd
          onClick={() =>
            patch({
              views: [
                ...views,
                {
                  id: crypto.randomUUID(),
                  name: `视图 ${views.length + 1}`,
                  kind: 'count',
                  fields: [],
                  where: [],
                  publish: false,
                  model: false,
                },
              ],
            })
          }
        >
          添加视图
        </ResourceAdd>
      </Group>
      <Group title="操作与写入" summary={`${actions.length} 项 · ${actions.filter(a => a.model).length} 项允许执行`}>
        <p className="hint">修改或归档记录时，模型需要先从记录视图取得目标及当前版本。</p>
        {actions.map(a => (
          <Group key={a.id} title={a.name || '未命名操作'} summary={writeModes[a.mode]}>
            <ActionEditor
              fields={fields}
              action={a}
              members={members}
              patch={value => patch({ actions: actions.map(i => (i === a ? { ...a, ...value } : i)) })}
            />
            <ResourceRemove onClick={() => patch({ actions: actions.filter(i => i !== a) })}>移除操作</ResourceRemove>
          </Group>
        ))}
        <ResourceAdd
          onClick={() =>
            patch({
              actions: [
                ...actions,
                {
                  id: crypto.randomUUID(),
                  name: `操作 ${actions.length + 1}`,
                  kind: 'create',
                  mode: 'reply',
                  where: [],
                  changes: fields.map(f => ({ field: f.id, op: 'set' })),
                  model: false,
                },
              ],
            })
          }
        >
          添加操作
        </ResourceAdd>
      </Group>
      {!problem && (
        <Group title="本机试用" summary="不改实际记录">
          <TableTrial key={JSON.stringify(config)} config={config} />
        </Group>
      )}
      {problem && (
        <p role="alert" className="error-box">
          {problem.code === 'custom' ? problem.message : '请检查名称、选项和数值范围。'}
        </p>
      )}
    </div>
  )
}
