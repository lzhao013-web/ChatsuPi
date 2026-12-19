import { useEffect, useState } from 'react'
import { ChevronRight, FolderOpen, RefreshCw } from 'lucide-react'
import type { CacheKind, StorageDirectory, StorageUsage, UsageCategory } from '@chatsupi/core/chat-contracts'
import { Button } from '../../components/ui/button'
import { useConfirm } from '../../components/ui/confirm-dialog'
import { loadStoredDrafts } from '../useComposerDraft'
import './local-data.css'

const categories: Record<UsageCategory, string> = {
  records: '生成与工具记录', images: '图片素材', sessions: '会话与消息',
  resources: '设置与资料', cache: '可重建缓存', system: '应用状态与存储开销',
}
const locations: Record<StorageDirectory, string> = { config: '配置目录', data: '数据目录', state: '状态目录', cache: '缓存目录', legacy: '旧版数据库目录' }
const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
function size(bytes: number) {
  const index = bytes ? Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024))) : 0
  return `${format.format(bytes / 1024 ** index)} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][index]}`
}
function percentage(bytes: number, total: number) {
  const value = total ? 100 * bytes / total : 0
  return value > 0 && value < 0.1 ? '<0.1%' : `${format.format(value)}%`
}
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : '读取本地数据失败'
function draftImageIds(): string[] {
  const ids = new Set<string>()
  for (const draft of Object.values(loadStoredDrafts())) for (const id of draft.images) ids.add(id)
  return [...ids]
}
const cleanTitles: Record<CacheKind, string> = {
  tokenizers: '分词词表',
  electron: '应用磁盘缓存',
  'orphan-images': '未引用的图片',
  database: '数据库空闲空间',
}
const cleanDescriptions: Record<CacheKind, string> = {
  tokenizers: '启用按需下载时，下次需要的词表会重新下载。',
  electron: '应用将按需重建缓存，部分索引可能保留。',
  'orphan-images': '将删除未被任何会话、实体、场景或初始会话引用的图片（自动跳过当前草稿和最近 10 分钟内导入的图片）。此操作无法撤销。',
  database: '将整理并回收 SQLite 数据库中的空闲页，不删除任何消息或记录。过程中界面会短暂停顿，需要预留双倍数据库文件的可用磁盘空间。',
}
const cleanLabels: Record<CacheKind, string> = {
  tokenizers: '清理',
  electron: '清理',
  'orphan-images': '清理',
  database: '回收空间',
}

export function LocalDataSettings() {
  const [report, setReport] = useState<StorageUsage | null>(null), [busy, setBusy] = useState(true)
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const { ask, confirmDialog } = useConfirm()
  useEffect(() => {
    let active = true
    window.chatsupiChat.storageUsage(draftImageIds()).then((result) => { if (active) setReport(result) }, (cause) => { if (active) setError(errorText(cause)) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [])
  async function refresh() {
    setBusy(true); setError(''); setNotice('')
    try { setReport(await window.chatsupiChat.storageUsage(draftImageIds())) } catch (cause) { setError(errorText(cause)) } finally { setBusy(false) }
  }
  async function clean(kind: CacheKind, label: string, bytes: number) {
    const actionLabel = kind === 'database' ? '回收空间' : kind === 'orphan-images' ? '清理图片' : '清理缓存'
    if (!await ask({ title: `${kind === 'database' ? '回收' : '清理'}${cleanTitles[kind]}？`, description: `当前占用 ${size(bytes)}。${cleanDescriptions[kind]}`, confirmLabel: actionLabel, ...(kind === 'orphan-images' ? { tone: 'danger' as const } : {}) })) return
    setError(''); setNotice(''); setBusy(true)
    try {
      const protectedIds = kind === 'orphan-images' ? draftImageIds() : undefined
      await window.chatsupiChat.clearStorageCache(kind, protectedIds)
      const next = await window.chatsupiChat.storageUsage(draftImageIds()); setReport(next)
      const remaining = next.groups.flatMap((g) => g.items).find((item) => item.clean === kind)?.bytes ?? 0
      setNotice(`${label}${kind === 'database' ? '已回收' : '清理完成'}，当前剩余 ${size(remaining)}。`)
    } catch (cause) { setError(errorText(cause)) } finally { setBusy(false) }
  }
  return <section className="storage-ledger" aria-label="空间占用">
    <div className="storage-heading"><div><p>本地数据总量</p><strong>{report ? size(report.total) : '—'}</strong></div>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} />{busy ? '统计中…' : '刷新'}</Button></div>
    {error && <p role="alert" className="error-box">{error}</p>}
    {notice && <p role="status" className="settings-notice">{notice}</p>}
    {report && <><div className="storage-strip" aria-hidden="true">{report.groups.filter((g) => g.bytes > 0).map((g) => <span key={g.id} data-category={g.id} style={{ flex: g.bytes }} />)}</div>
      <div className="storage-column-head"><span>数据类别</span><span>大小</span><span>占比</span></div>
      {report.groups.map(({ id, bytes, items }) => <details className="storage-group" key={id}>
        <summary><span className="storage-name"><ChevronRight size={14} /><i data-category={id} />{categories[id]}</span><strong>{size(bytes)}</strong><span>{percentage(bytes, report.total)}</span></summary>
        <div className="storage-detail">{items.length ? items.map((item, i) => <div className="storage-item" key={i}>
          <span>{item.label}</span><span>{item.estimated && '约 '}{size(item.bytes)}</span>
          {item.clean && item.bytes > 0 && <Button type="button" variant="secondary" disabled={busy} aria-label={`${cleanLabels[item.clean]}${item.label}`} onClick={() => void clean(item.clean!, item.label, item.bytes)}>{cleanLabels[item.clean]}</Button>}
        </div>) : <p>暂无{categories[id]}</p>}
        {[...new Set(items.map((item) => item.directory))].map((key) => <div className="storage-location" key={key}><span>{report.directories[key]}</span><Button variant="secondary" type="button" aria-label={`打开${locations[key]}`} onClick={() => void window.chatsupiChat.openStorageDirectory(key).catch((cause) => setError(errorText(cause)))}><FolderOpen size={14} />打开{locations[key]}</Button></div>)}
        </div></details>)}
      <p className="hint">按应用目录内的文件大小统计。共用数据库或配置文件的内容分别估算，不重复计入总量。</p>
    </>}{confirmDialog}
  </section>
}
