import { useEffect, useRef, useState } from 'react'
import { BookOpen, Download, RefreshCw, Sparkles } from 'lucide-react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { resourceFilename, type OfficialCatalog, type OfficialResource } from '../../../shared/official-resources'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'
import { formatBytes } from '../lib/format-bytes'
import { readEntityFile, type EntityDraft } from './CreateEditor'
import { importSceneFile } from './SceneEditor'
import './entity-library.css'

const covers = import.meta.glob<string>('../../../../../../examples/official/covers/*.webp', { eager: true, import: 'default', query: '?url' })

export function OfficialResources({ state, initialModelId, openGuide, openPractice, openEntity, save, close }: {
  state: ChatState
  initialModelId?: string
  openGuide: () => Promise<void>
  openPractice: () => Promise<void>
  openEntity: (draft: EntityDraft) => void
  save: (command: ChatCommand) => Promise<void>
  close: () => void
}) {
  const desktop = window.chatsupiDesktop!
  const [catalog, setCatalog] = useState<OfficialCatalog>()
  const [notice, setNotice] = useState(''), [error, setError] = useState('')
  const [pending, setPending] = useState<OfficialResource | 'catalog'>()
  const [received, setReceived] = useState(0), [importing, setImporting] = useState(false)
  const job = useRef<string | null>(null)
  const { ask, confirmDialog } = useConfirm()
  useEffect(() => {
    let mounted = true
    void desktop.officialCatalog().then(data => { if (mounted) setCatalog(data) }, () => { if (mounted) setError('无法读取官方资源目录。') })
    const unsubscribe = desktop.onOfficialProgress((id, bytes) => { if (id === job.current) setReceived(bytes) })
    return () => {
      mounted = false
      unsubscribe()
      if (job.current) void desktop.officialCancel(job.current)
      job.current = null
    }
  }, [])

  const cancel = () => {
    if (!job.current || importing) return
    const id = job.current
    job.current = null
    void desktop.officialCancel(id)
    setPending(undefined); setNotice('已取消，未导入任何内容。')
  }
  async function load(target: OfficialResource | 'catalog') {
    if (job.current) return
    const id = crypto.randomUUID()
    job.current = id
    setPending(target); setReceived(0); setError(''); setNotice('')
    try {
      if (target === 'catalog') {
        const result = await desktop.officialCatalog(id)
        if (job.current === id) { setCatalog(result); setNotice('已刷新目录，本机内容未改变。') }
        return
      }
      const bytes = await desktop.officialDownload(id, target.id, target.sha256)
      if (job.current !== id) return
      if (target.kind === 'entity') openEntity(readEntityFile({ name: resourceFilename(target), bytes }))
      else {
        setImporting(true)
        if (await importSceneFile(bytes, state, ask, save, { modelProfileId: initialModelId })) close()
      }
    } catch (cause) {
      if (job.current === id) setError(cause instanceof Error ? cause.message : '获取官方资源失败。')
    } finally {
      if (job.current === id) { job.current = null; setPending(undefined); setImporting(false) }
    }
  }

  const ready = catalog?.items.filter((item): item is OfficialResource => !('planned' in item)) ?? []
  const planned = catalog?.items.filter(item => 'planned' in item) ?? []
  const status = pending === 'catalog' ? '正在刷新目录…' : pending ? importing ? '正在导入场景…'
    : `${pending.name} · ${formatBytes(received)} / ${formatBytes(pending.bytes)}` : notice
  return <><Dialog title="官方资源" className="entity-library official-library" onClose={() => { if (!importing) close() }}
    footer={<div className="library-filters">
      {error ? <p role="alert" className="error-box flex-1">{error}</p> : <p className="hint flex-1" role="status">{status || '从 GitHub 下载，确认导入后创建独立副本，不覆盖已有内容。'}</p>}
      {pending ? <Button variant="secondary" disabled={importing} onClick={cancel}>{pending === 'catalog' ? '取消刷新' : '取消下载'}</Button>
        : <Button variant="secondary" onClick={() => void load('catalog')}><RefreshCw size={14} />刷新目录</Button>}
    </div>}>
    <div className="library-controls">
      <div className="library-filters"><span className="hint">内置向导</span>
        <Button size="sm" variant="secondary" disabled={!!pending} onClick={() => void openGuide()}><Sparkles size={14} />ChatsuPi 向导</Button>
        <Button size="sm" variant="secondary" disabled={!!pending} onClick={() => void openPractice()}><BookOpen size={14} />ChatsuPi 操作向导</Button>
      </div>
    </div>
    <div className="library-items">
      {ready.map(item => <article key={item.id} className="library-item" aria-label={item.name}>
        <div className="library-identity col-span-full">
          <img alt="" className={item.kind === 'scene' ? 'official-cover' : 'avatar'} src={item.cover ?? covers[`../../../../../../examples/official/covers/${item.id}.webp`]} />
          <span><strong>{item.name}</strong><small>{item.kind === 'scene' ? '多人场景' : '实体'} · v{item.version} · {formatBytes(item.bytes)}</small></span>
        </div>
        <p className="hint library-meta">{item.description}</p>
        <div className="library-actions"><div className="library-tags mr-auto">{item.features.map(label => <span key={label}>{label}</span>)}</div>
          <Button size="sm" variant="tinted" disabled={!!pending} onClick={() => void load(item)}>
            <Download size={14} />{pending === item ? importing ? '导入中…' : `${Math.floor(100 * received / item.bytes)}%` : '下载并导入'}
          </Button>
        </div>
      </article>)}
    </div>
    {planned.length > 0 && <p className="hint mt-4">筹备中：{planned.map(item => item.name).join('、')}</p>}
  </Dialog>{confirmDialog}</>
}
