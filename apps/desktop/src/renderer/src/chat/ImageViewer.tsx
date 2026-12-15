import { useRef, useState, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { Check, Download } from 'lucide-react'
import Lightbox, { useController, type ControllerRef } from 'yet-another-react-lightbox'
import Inline from 'yet-another-react-lightbox/plugins/inline'
import Zoom from 'yet-another-react-lightbox/plugins/zoom'
import 'yet-another-react-lightbox/styles.css'
import { Dialog } from '../components/ui/dialog'
import './image-viewer.css'

function SaveImage({ assetId }: { assetId: string }) {
  const { focus } = useController()
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [error, setError] = useState('')
  async function save() {
    focus()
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

type ImageGallery = { slides: { assetId: string; src: string; alt: string }[]; initialIndex: number }

// 打开时按展示顺序取同组缩略图。用按钮定位，同一素材在会话中可以出现多次。
function collectGallery(trigger: HTMLButtonElement): ImageGallery {
  const scope = trigger.closest('[data-image-gallery]')
  const buttons = scope ? [...scope.querySelectorAll<HTMLButtonElement>('button.image-viewer-trigger[value]')]
    .filter(button => button.closest('[data-image-gallery]') === scope) : [trigger]
  const slides = buttons.map(button => {
    const { src, alt } = button.querySelector('img')!
    return { assetId: button.value, src, alt }
  })
  return { slides, initialIndex: buttons.indexOf(trigger) }
}

function ImageViewer({ slides, initialIndex, close }: ImageGallery & { close: () => void }) {
  const controller = useRef<ControllerRef>(null)
  const [index, setIndex] = useState(initialIndex)
  const multiple = slides.length > 1
  return <Dialog title={slides[index].alt} bare className="image-viewer-dialog" closeLabel="关闭大图" closeOnBackdrop onClose={close}
    headerContent={multiple && <span className="image-viewer-count">{index + 1} / {slides.length}</span>}
    onKeyDownCapture={event => {
      if (!multiple || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
      event.preventDefault()
      event.stopPropagation()
      controller.current?.focus()
      if (event.key === 'ArrowLeft') controller.current?.prev()
      else controller.current?.next()
    }}>
    <Lightbox plugins={[Inline, Zoom]} slides={slides} index={initialIndex} on={{ view: ({ index }) => setIndex(index) }}
      carousel={{ finite: true, preload: 1 }} controller={{ ref: controller }} styles={{ container: { touchAction: 'none' } }}
      toolbar={{ buttons: ['zoom', <SaveImage key={index} assetId={slides[index].assetId} />] }} zoom={{ scrollToZoom: true, maxZoomPixelRatio: 4 }}
      render={multiple ? undefined : { buttonPrev: () => null, buttonNext: () => null }}
      labels={{ Previous: '上一张', Next: '下一张', 'Zoom in': '放大', 'Zoom out': '缩小', 'Photo gallery': '图片查看器', Carousel: '图片浏览', Slide: '图片', '{index} of {total}': '第 {index} 张，共 {total} 张' }} />
  </Dialog>
}

export function ImageViewerTrigger({ assetId, ...image }: ComponentProps<'img'> & { assetId: string; src: string; alt: string }) {
  const [gallery, setGallery] = useState<ImageGallery | null>(null)
  return <>
    <button type="button" className="image-viewer-trigger" value={assetId} aria-haspopup="dialog" aria-label={`查看大图：${image.alt}`} title="查看大图"
      onClick={event => setGallery(collectGallery(event.currentTarget))}>
      <img {...image} />
    </button>
    {gallery && createPortal(<ImageViewer {...gallery} close={() => setGallery(null)} />, document.body)}
  </>
}
