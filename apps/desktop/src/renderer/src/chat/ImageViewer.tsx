import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Download } from 'lucide-react'
import Lightbox from 'yet-another-react-lightbox'
import Inline from 'yet-another-react-lightbox/plugins/inline'
import Zoom from 'yet-another-react-lightbox/plugins/zoom'
import 'yet-another-react-lightbox/styles.css'
import { Dialog } from '../components/ui/dialog'
import './image-viewer.css'

function SaveImage({ assetId }: { assetId: string }) {
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [error, setError] = useState('')
  async function save() {
    setError(''); setStatus('saving')
    try { setStatus(await window.chatsupiImages.saveImageAs(assetId) ? 'saved' : 'idle') }
    catch (cause) { setStatus('idle'); setError(cause instanceof Error ? cause.message : '图片保存失败。') }
  }
  return <>
    <button type="button" className="image-viewer-save" aria-label="保存原图…" title="保存原图…" disabled={status === 'saving'} onClick={() => void save()}>
      {status === 'saved' ? <Check size={17} aria-hidden="true" /> : <Download size={17} aria-hidden="true" />}
      <span role="status">{status === 'saved' ? '已保存' : status === 'saving' ? '正在保存…' : '保存原图…'}</span>
    </button>
    {error && <p role="alert" className="image-viewer-error error-box">{error}</p>}
  </>
}

export function ImageViewerTrigger({ assetId, src, label, children }: { assetId: string; src: string; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="image-viewer-trigger" aria-haspopup="dialog" aria-label={`查看大图：${label}`} title="查看大图" onClick={() => setOpen(true)}>{children}</button>
    {open && createPortal(<Dialog title={label} bare className="image-viewer-dialog" closeLabel="关闭大图" closeOnBackdrop onClose={() => setOpen(false)}>
      <Lightbox plugins={[Inline, Zoom]} slides={[{ src, alt: label }]} carousel={{ finite: true }} controller={{ touchAction: 'none' }}
        toolbar={{ buttons: ['zoom', <SaveImage key="save" assetId={assetId} />] }} zoom={{ scrollToZoom: true, maxZoomPixelRatio: 4 }} render={{ buttonPrev: () => null, buttonNext: () => null }}
        labels={{ 'Zoom in': '放大', 'Zoom out': '缩小', 'Photo gallery': '图片查看器', Carousel: '图片浏览', Slide: '图片', '{index} of {total}': '第 {index} 张，共 {total} 张' }} />
    </Dialog>, document.body)}
  </>
}
