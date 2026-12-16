import { useRef, useState } from 'react'
import { Copy, Dices, Search, Trash2, Upload } from 'lucide-react'
import { builtinRandomSource, maxRandomDraws, maxRandomWeight, randomSourceSchema, type RandomEntry, type RandomSource } from '@chatsupi/core/random-sources'
import { MacroRuntime, renderTemplate } from '@chatsupi/core/templates'
import { ResourceAction, ResourceAdd, ResourceBrowser, ResourceLink, ResourceRemove, ResourceSwitcher, SettingsSection } from '../../components/ui/settings'
import { Button } from '../../components/ui/button'
import { useConfirm } from '../../components/ui/confirm-dialog'
import type { ModuleSettingsProps } from './module-settings-props'
import { parseRandomSourceFile } from './random-source-import'
import './random-sources.css'

const blank = () => ({ text: '', weight: 1 })
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 })
function firstChance(weight: number, total: number) {
  if (!(total > 0 && weight >= 0 && weight <= total)) return '—'
  const ratio = weight / total
  if (weight && ratio < 0.0001) return '<0.01%'
  if (weight < total && ratio > 0.9999) return '>99.99%'
  return percent.format(ratio)
}

function Sample({ source, act }: { source: RandomSource; act: ModuleSettingsProps['act'] }) {
  const [count, setCount] = useState(source === builtinRandomSource ? '5' : '1')
  const [repeat, setRepeat] = useState(false)
  const [sample, setSample] = useState<{ source: RandomSource; macro: string; text: string }>()
  const macro = `{{random.from::${source.name.trim()}${count === '1' && !repeat ? '' : `::${count}`}${repeat ? '::repeat' : ''}}}`
  const available = source.entries.reduce((sum, entry) => sum + Number(entry.weight > 0), 0)
  const issue = !/^[1-9]\d*$/u.test(count) || Number(count) > maxRandomDraws ? `抽取数量须为 1 至 ${maxRandomDraws} 的整数。`
    : !repeat && available && available < Number(count) ? `可抽取 ${available} 项，请减少数量或勾选「允许重复」。` : null
  const draw = () => {
    const parsed = randomSourceSchema.safeParse(source)
    if (!parsed.success) throw new Error('请先检查随机源名称、选项和权重。')
    const text = renderTemplate(macro, [], MacroRuntime.withSources([parsed.data]))
    setSample({ source, macro, text })
  }
  return <SettingsSection title="在模板中使用">
    <div className="random-controls">
      <label>抽取数量<input type="number" min={1} max={maxRandomDraws} value={count} onChange={event => setCount(event.target.value)} /></label>
      <label className="check-label"><input type="checkbox" checked={repeat} onChange={event => setRepeat(event.target.checked)} />允许重复</label>
      <Button type="button" variant="secondary" disabled={!!issue} onClick={() => void act(async () => draw())}><Dices size={16} />试抽</Button>
    </div>
    {issue ? <p className="error-box">{issue}</p> : <div className="random-code"><code>{macro}</code><button type="button" className="text-button" onClick={() => void act(() => window.chatsupiChat.copyText(macro), '已复制，粘贴到开启「展开模板」的正文中即可使用。')}><Copy size={14} />复制宏</button></div>}
    {sample?.source === source && sample.macro === macro && <output className="random-sample">试抽结果：{sample.text}</output>}
  </SettingsSection>
}

function Options({ entries, readonly, update }: { entries: RandomEntry[]; readonly: boolean; update: (entries: RandomEntry[]) => void }) {
  const [filter, setFilter] = useState(''), [page, setPage] = useState(0)
  const [editing, setEditing] = useState<number | null>(null)
  const size = readonly ? 36 : 12
  const total = entries.reduce((sum, item) => sum + item.weight, 0)
  const query = filter.trim().toLowerCase()
  const indices = entries.flatMap(({ text }, i) => !query || i === editing || text.toLowerCase().includes(query) ? [i] : [])
  const pages = Math.ceil(indices.length / size), current = Math.min(page, Math.max(0, pages - 1))
  const visible = indices.slice(current * size, (current + 1) * size)
  const patch = (index: number, fields: Partial<RandomEntry>) => update(entries.with(index, { ...entries[index], ...fields }))
  const add = () => {
    setFilter(''); setPage(Math.floor(entries.length / size))
    update([...entries, blank()])
  }
  return <SettingsSection title={`选项 · ${entries.length}`} action={!readonly && <ResourceAdd onClick={add}>添加选项</ResourceAdd>}>
    <p className="settings-description">{readonly ? '内置词库等权抽取。复制为自定义源后，可以修改选项和权重。'
      : `权重为 0 至 ${maxRandomWeight.toLocaleString('zh-CN')} 的整数。0 不参与抽取，不重复时按剩余权重重算概率。`}</p>
    {(entries.length > size || filter) && <div className="random-paging">
      <label className="ui-search"><Search size={14} /><input type="search" placeholder="搜索选项" aria-label="搜索选项" value={filter} onChange={event => { setFilter(event.target.value); setPage(0) }} /></label>
      {pages > 1 && <><button type="button" className="text-button" disabled={!current} onClick={() => setPage(current - 1)}>上一页</button>
        <span className="hint">{current + 1} / {pages}</span><button type="button" className="text-button" disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>下一页</button></>}
    </div>}
    {!visible.length && <p className="hint">{filter ? '没有匹配的选项' : '请至少添加一个选项。'}</p>}
    {readonly ? <div className="random-words">{visible.map(i => <span key={i}>{entries[i].text}</span>)}</div>
      : <div className="random-entries">
        <div className="random-row hint"><span>选项内容</span><span>权重</span><span>首抽概率</span></div>
        {visible.map(i => {
          const { text, weight } = entries[i]
          return <div key={i} className="random-row">
            <input aria-label={`选项 ${i + 1}`} placeholder="填写选项" maxLength={4096} value={text} onFocus={() => setEditing(i)} onChange={event => patch(i, { text: event.target.value })} onBlur={() => { setEditing(null); if (text !== text.trim()) patch(i, { text: text.trim() }) }} />
            <input aria-label={`权重 ${i + 1}`} type="number" min={0} max={maxRandomWeight} value={Number.isNaN(weight) ? '' : weight} onChange={event => patch(i, { weight: event.target.valueAsNumber })} />
            <span>{firstChance(weight, total)}</span>
            <button type="button" className="icon-button" aria-label={`删除选项 ${i + 1}`} onClick={() => update(entries.filter((_, index) => i !== index))}><Trash2 size={15} /></button>
          </div>
        })}
        {total === 0 && !!entries.length && <p className="error-box">至少一个选项的权重须大于 0。</p>}
      </div>}
  </SettingsSection>
}

export function RandomSourceSettings({ state, config, change, act }: ModuleSettingsProps) {
  const sources = config.randomSources ?? [], library = [builtinRandomSource, ...sources]
  const [id, select] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const { ask, confirmDialog } = useConfirm()
  const source = library.find(item => item.id === id)
  const readonly = source === builtinRandomSource
  const original = state.global.randomSources?.find(item => item.id === id)
  const name = source && randomSourceSchema.shape.name.safeParse(source.name)
  const nameIssue = name && (!name.success ? name.error.issues[0].message : library.some(item => item !== source && item.name.trim() === name.data) ? '随机源名称已被使用。' : null)
  const save = (next: RandomSource[]) => change({ ...config, randomSources: next })
  const patch = (fields: Partial<RandomSource>) => save(sources.map(item => item.id === id ? { ...item, ...fields } : item))
  const add = (base: string, entries: RandomEntry[]) => {
    let name = base.slice(0, 120), n = 2
    while (library.some(item => item.name === name)) name = `${base.slice(0, 110)} ${n++}`
    const id = crypto.randomUUID()
    save([...sources, { id, name, entries }]); select(id)
  }
  const remove = async () => {
    if (!source || !await ask({ title: '删除随机源？', description: `确定删除「${source.name}」吗？`, impact: '保存后，使用此名称的宏将无法展开。请同时调整相关模板。', confirmLabel: '删除随机源', destructiveIcon: true })) return
    save(sources.filter(item => item.id !== id)); select('')
  }
  const importFile = (input: File) => act(async () => {
    if (input.size > 16 * 1024 * 1024) throw new Error('随机源文件最大 16 MiB。')
    const imported = parseRandomSourceFile(input.name, await input.arrayBuffer())
    add(imported.name, imported.entries)
  }, '已导入到草稿，保存全局设置后即可使用。')
  return <>
    <ResourceBrowser label="随机源列表" library="随机源库" back={source && (() => select(''))}
      items={library.map(item => <ResourceLink key={item.id} onClick={() => select(item.id)}>
        <strong>{item.name || '未命名'}</strong><small>{item === builtinRandomSource && '内置只读 · '}{item.entries.length} 项</small>
      </ResourceLink>)}
      actions={source ? library.length > 1 && <ResourceSwitcher label="切换随机源" value={id} select={select}>
        {library.map(item => <option key={item.id} value={item.id}>{item.name || '未命名'}</option>)}
      </ResourceSwitcher> : <div className="random-source-actions">
        <ResourceAdd onClick={() => add('新随机源', [blank()])}>新建随机源</ResourceAdd>
        <ResourceAction icon={<Upload size={14} />} onClick={() => file.current?.click()}>导入随机源</ResourceAction>
        <input ref={file} hidden type="file" aria-label="随机源文件" accept=".txt,.tsv,.json" onChange={event => {
          const input = event.target.files?.[0]; event.target.value = ''; if (input) void importFile(input)
        }} />
        <details className="settings-disclosure hint"><summary>导入格式</summary>UTF-8 文本每行一个选项，可在选项后用制表符加权重。也支持 JSON 数组，如 <code>{'["晴天", {"text":"雨", "weight":2}]'}</code>。</details>
      </div>}>
      {source && <div key={source.id} className="random-source-detail">
        <SettingsSection title={readonly ? source.name : '自定义随机源'} action={readonly
          ? <button type="button" className="text-button" onClick={() => add(`${source.name} 副本`, source.entries)}>复制为自定义源</button>
          : undefined}>
          {!readonly && <label>随机源名称<input value={source.name} maxLength={120} onChange={event => patch({ name: event.target.value })} onBlur={() => { if (source.name !== source.name.trim()) patch({ name: source.name.trim() }) }} /></label>}
          {original && original.name !== source.name && <p className="warning-box">模板仍引用「{original.name}」，改名后请同步修改宏。</p>}
          {nameIssue && <p className="error-box">{nameIssue}</p>}
        </SettingsSection>
        {!nameIssue && <Sample source={source} act={act} />}
        <Options entries={source.entries} readonly={readonly} update={entries => patch({ entries })} />
        {!readonly && <div className="settings-danger-zone">
          <span className="hint">删除后，引用此名称的模板宏将无法展开。</span>
          <ResourceRemove onClick={() => void remove()}>删除随机源</ResourceRemove>
        </div>}
      </div>}
    </ResourceBrowser>
    {confirmDialog}
  </>
}
