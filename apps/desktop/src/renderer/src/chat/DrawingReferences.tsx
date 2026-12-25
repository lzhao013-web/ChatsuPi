import { useState } from 'react'
import { X } from 'lucide-react'
import type { ChatState, Entity } from '@chatsupi/core/chat-contracts'
import { allowsImage, currentIllustration, imageSources, referenceRange, type DrawingLimits, type ImageLibrary, type SceneDraft } from '@chatsupi/core/illustration'
import { Button, IconButton } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { SettingsSection } from '../components/ui/settings'
import { AssetImage } from './Appearance'
import { filterImages } from './ImageLibrary'
import { maxImageImportBytes } from '@chatsupi/core/appearance'
import { FileInputButton } from '../components/ui/file-input-button'

type References = SceneDraft['references']

function candidates(state: ChatState, entity: Entity) {
  const library = entity.imageLibrary ?? []
  const metadata = new Map(library.map(item => [item.id, item]))
  const assets = imageSources(library, entity.appearance).map(source => {
    const item = metadata.get(source.id)
    return { ...source, group: item?.group, tags: item && [item.name, ...item.tags ?? []] }
  })
  const session = state.session!
  const context = state.memberViews?.[entity.id]?.context ?? session.context
  const hidden = new Set(context.hiddenMessages)
  // 公共消息的参与开关在会话中，离场期间不可见的消息按原作者过滤。
  const enabled = new Set(session.context.entries.flatMap(entry => entry.enabled && entry.source.kind === 'message' ? [entry.source.messageId] : []))
  const messages = new Map(session.messages.map((message, i) => [message.id, { message, number: i + 1, count: 0 }]))
  const pictures = (state.illustrations ?? []).flatMap(picture => {
    const row = messages.get(picture.messageId)
    if (!row || hidden.has(picture.messageId) || !enabled.has(picture.messageId) || !currentIllustration(picture, row.message)) return []
    return [{ id: picture.id, name: `第 ${row.number} 条消息 · 图 ${++row.count}` }]
  }).reverse()
  return { assets, pictures, restricted: library.some(item => !allowsImage(item, 'drawing')) }
}

export function DrawingReferences({ state, entity, limits, selected, change }: {
  state: ChatState; entity: Entity; limits: DrawingLimits; selected: References; change: (images: References) => void
}) {
  const [{ assets, pictures, restricted }] = useState(() => candidates(state, entity))
  const [imports, setImports] = useState<References>([])
  const [open, setOpen] = useState(false), [query, setQuery] = useState('')
  const full = selected.length >= limits.maxRefs
  const remove = (id: string) => change(selected.filter(image => image.id !== id))
  const [importing, setImporting] = useState(false), [error, setError] = useState('')
  const close = () => { if (!importing) setOpen(false) }
  async function importFile(file: File) {
    setImporting(true); setError('')
    try {
      if (file.size > maxImageImportBytes) throw new Error('单张图片不能超过 16 MiB')
      const image = { id: await window.chatsupiImages.importImage(new Uint8Array(await file.arrayBuffer())), name: file.name.slice(0, 120) }
      setQuery(''); setImports([image, ...imports]); change([...selected, image])
    } catch (cause) { setError((cause as Error).message) } finally { setImporting(false) }
  }
  const member = state.scenes.find(s => s.id === state.session?.scene?.id)?.memberIds.includes(entity.id)
  const groups: [string, ImageLibrary][] = [['本次导入', imports], [member ? '成员素材' : '实体素材', assets], ['会话插画', pictures]]
  const matches = open ? groups.map(([name, items]) => ({ name, items: filterImages(items, query) })).filter(group => group.items.length) : []
  return <div className="grid gap-2 min-w-0">
    <div className="settings-inline-actions">
      <Button variant="secondary" aria-haspopup="dialog" onClick={() => { setQuery(''); setError(''); setOpen(true) }}>选择参考图</Button>
      <span className="hint">{selected.length ? `已选 ${selected.length} 张` : '未选择'} · {limits.minRefs ? `需选 ${referenceRange(limits)}` : `最多 ${limits.maxRefs} 张`}</span>
    </div>
    {selected.length > 0 && <ol className="flex flex-wrap gap-2" aria-label="发送给绘图服务的参考图" data-image-gallery>
      {selected.map(({ id, name }, i) => <li className="flex items-center gap-1" key={id}>
        <AssetImage zoomable id={id} alt={name} className="size-10 rounded object-contain" />
        <span className="hint">图 {i + 1}</span>
        <IconButton aria-label={`移除图 ${i + 1}：${name}`} onClick={() => remove(id)}><X size={14} aria-hidden="true" /></IconButton>
      </li>)}
    </ol>}
    {open && <Dialog title="选择参考图" back={{ label: '返回画一张', action: close }} footer={<div className="app-dialog-actions">
      <span className="hint me-auto" role="status">已选 {selected.length} / {limits.maxRefs} 张</span>
      <Button onClick={close} disabled={importing}>完成</Button>
    </div>}>
      <div className="grid gap-3 min-w-0">
        <p className="hint">按勾选顺序发送给绘图服务。临时导入的图片不加入素材库。</p>
        <div className="settings-inline-actions">
          <input type="search" className="min-w-0 flex-1" aria-label="筛选参考图" placeholder="查找名称、分组、标签" value={query} onChange={e => setQuery(e.target.value)} />
          <FileInputButton label="导入参考图" buttonLabel={importing ? '正在导入…' : '导入参考图'} accept="image/png,image/jpeg" disabled={full || importing} onFile={file => void importFile(file)} />
        </div>
        {error && <p className="error-box" role="alert">{error}</p>}
        {(restricted || !assets.length) && <p className="hint">{restricted && '部分素材未开放「绘图参考」。'}在「{member ? `场景设置 → ${entity.name} → 成员图片素材` : '实体设置 → 外观 → 图片素材'}」展开素材用途，勾选「绘图参考」后即可选用。</p>}
        {!matches.length && <p className="hint">{query.trim() ? '没有匹配的参考图。' : '暂无可用参考图。'}</p>}
        {matches.map(group => <SettingsSection key={group.name} title={group.name}>
          {group.items.map(({ id, name }) => {
            const number = selected.findIndex(item => item.id === id) + 1
            return <label key={id} className="check-label">
              <input type="checkbox" checked={!!number} disabled={importing || !number && full} onChange={e => e.target.checked ? change([...selected, { id, name }]) : remove(id)} />
              <AssetImage id={id} alt="" className="size-10 rounded object-contain" />
              <span className="min-w-0 break-all">{name}{number > 0 && ` · 图 ${number}`}</span>
            </label>
          })}
        </SettingsSection>)}
      </div>
    </Dialog>}
  </div>
}
