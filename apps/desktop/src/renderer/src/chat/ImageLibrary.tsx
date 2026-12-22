import { useState } from 'react'
import { allowsImage, imageUseSchema, type ImageLibrary as Assets, type ImageUse } from '@chatsupi/core/illustration'
import { Dialog } from '../components/ui/dialog'
import { FileInputButton } from '../components/ui/file-input-button'
import { AssetImage } from './Appearance'
import { ImageCropDialog, importOriginal } from './ImageCropDialog'

const uses = { visual: '视觉展示', drawing: '绘图参考', gallery: '面板自动收集' }
const split = (value: string) => [...new Set(value.split(/[,，]/).map(s => s.trim().slice(0, 120)).filter(Boolean))]
const asset = (file: File, id: string): Assets[number] => ({ id, name: file.name.slice(0, 120), uses: ['visual'] })

export function filterImages(items: Assets, query: string) {
  const term = query.trim().toLowerCase()
  return term ? items.filter(item => [item.name, item.group, ...item.tags ?? []].join(' ').toLowerCase().includes(term)) : items
}

function Metadata({ items, change }: { items: Assets; change: (edit: (item: Assets[number]) => Assets[number]) => void }) {
  const [first] = items
  const group = items.every(item => item.group === first.group) ? first.group : undefined
  const tags = items.every(item => String(item.tags) === String(first.tags)) ? first.tags : undefined
  const toggle = (use: ImageUse, on: boolean) => change(item => ({ ...item, uses: imageUseSchema.options.filter(k => k === use ? on : allowsImage(item, k)) }))
  return <div className="grid gap-2">
    <div className="settings-field-grid">
      <label>分组<input maxLength={120} value={group ?? ''} placeholder="未分组或多种分组" onChange={e => change(item => ({ ...item, group: e.target.value || undefined }))} /></label>
      <label>标签<input key={tags?.join()} defaultValue={tags?.join('，')} placeholder="多个标签用逗号分隔" onBlur={e => {
        if (e.target.value !== (tags?.join('，') ?? '')) change(item => ({ ...item, tags: split(e.target.value) }))
      }} /></label>
    </div>
    <div className="flex flex-wrap gap-3">{imageUseSchema.options.map(k => {
      const count = items.filter(item => allowsImage(item, k)).length
      return <label className="check-label" key={k}><input type="checkbox" checked={count === items.length} ref={node => { if (node) node.indeterminate = count > 0 && count < items.length }} onChange={e => toggle(k, e.target.checked)} />{uses[k]}</label>
    })}</div>
  </div>
}

export function ImageLibrary({ assets, change, apply, scene }: { scene?: boolean; assets: Assets; change: (next: Assets) => void; apply: (target: 'portrait' | 'background', id: string) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [progress, setProgress] = useState(''), [errors, setErrors] = useState<string[]>([])
  const [query, search] = useState(''), [selected, select] = useState<string[]>([])
  const filtered = filterImages(assets, query)
  const checked = new Set(selected)
  const selection = filtered.filter(item => checked.has(item.id))
  const batch = async (files: File[]) => {
    const added: Assets = [], failed: string[] = []
    for (const [i, source] of files.entries()) {
      setProgress(`正在导入 ${i + 1} / ${files.length}`)
      try { added.push(asset(source, await importOriginal(source))) }
      catch (error) { failed.push(`${source.name}：${error instanceof Error ? error.message : '导入失败'}`) }
    }
    change([...assets, ...added]); setProgress(''); setErrors(failed); search(''); select(added.map(item => item.id))
  }
  return <div className="entity-library" data-image-gallery>
    <FileInputButton label="导入图片素材" accept="image/png,image/jpeg,image/webp" onFile={setFile} onFiles={files => void batch(files)} />
    <p className="hint">单选可裁剪，多选按原图批量导入。勾选后可统一调整分组、标签和用途。</p>
    {progress && <Dialog title="批量导入" onClose={() => {}}><p role="status">{progress}</p></Dialog>}
    {!!errors.length && <p role="alert" className="error-box">{errors.join('\n')}</p>}
    {file && <ImageCropDialog label="图片素材" file={file} square={false} close={() => setFile(null)} apply={id => {
      change([...assets, asset(file, id)]); setFile(null); search('')
    }} />}
    {!!assets.length && <div className="flex items-center gap-3"><input type="search" aria-label="筛选图片素材" placeholder="查找名称、分组、标签" value={query} onChange={e => { search(e.target.value); select([]) }} />
      <button type="button" className="text-button shrink-0" onClick={() => select(selection.length === filtered.length ? [] : filtered.map(item => item.id))}>{selection.length && selection.length === filtered.length ? '取消全选' : '全选结果'}</button></div>}
    {!!selection.length && <div className="grid gap-2 rounded-lg border p-3"><strong>批量编辑 · {selection.length} 张</strong>
      <Metadata key={selected.join()} items={selection} change={edit => change(assets.map(item => checked.has(item.id) ? edit(item) : item))} />
      <button type="button" className="text-button justify-self-start" onClick={() => { change(assets.filter(item => !checked.has(item.id))); select([]) }}>移除选中素材</button></div>}
    {filtered.map(item => <div className="entity-library-item" key={item.id}>
      <AssetImage zoomable id={item.id} alt={item.name} className="size-14 rounded-lg object-cover" />
      <div className="flex items-center gap-2"><input type="checkbox" aria-label={`选择素材 ${item.name}`} checked={checked.has(item.id)} onChange={e => select(e.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} />
        <label className="min-w-0 flex-1">素材名称<input maxLength={120} required aria-invalid={!item.name.trim()} value={item.name}
          onChange={event => change(assets.map(a => a === item ? { ...a, name: event.target.value } : a))} /></label></div>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="text-button" onClick={() => apply('portrait', item.id)}>{scene ? '用作封面' : '用作立绘'}</button>
        <button type="button" className="text-button" onClick={() => apply('background', item.id)}>用作背景</button>
        <button type="button" className="text-button" onClick={() => change(assets.filter(a => a !== item))}>移除素材</button>
      </div>
      <details className="col-span-full min-w-0"><summary className="hint">{[item.group, ...item.tags ?? [], ...imageUseSchema.options.filter(k => allowsImage(item, k)).map(k => uses[k])].filter(Boolean).join(' · ') || '设置用途'}</summary>
        <Metadata items={[item]} change={edit => change(assets.map(a => a === item ? edit(item) : a))} /></details>
    </div>)}
  </div>
}
