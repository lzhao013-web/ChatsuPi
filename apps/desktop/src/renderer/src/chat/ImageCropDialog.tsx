import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import Cropper, { type Area } from 'react-easy-crop'
import 'react-easy-crop/react-easy-crop.css'
import { maxImageImportBytes } from '@chatsupi/core/appearance'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'

const fullImage: Area = { x: 0, y: 0, width: 100, height: 100 }
const maxZoom = 3

async function imageFormat(file: File) {
  if (file.size > maxImageImportBytes) throw new Error('图片不能超过 16 MiB。')
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp'
  throw new Error('请选择 PNG、JPEG 或 WebP 图片。')
}

type SourceImage = { image: HTMLImageElement; format: Awaited<ReturnType<typeof imageFormat>> }

async function exportImage({ image, format }: SourceImage, area: Area) {
  const { naturalWidth, naturalHeight } = image
  const width = naturalWidth * area.width / 100
  const height = naturalHeight * area.height / 100
  const scale = Math.min(1, 4096 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  canvas.getContext('2d')!.drawImage(image, naturalWidth * area.x / 100, naturalHeight * area.y / 100, width, height, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob)
    else reject(new Error('图片导出失败，请重新选择。'))
  }, format === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.95))
  if (blob.size > maxImageImportBytes) throw new Error('导出的图片超过 16 MiB，请缩小裁剪范围或换一张图片。')
  return blob.arrayBuffer()
}

async function decodeImage(url: string) {
  const image = new Image()
  image.src = url
  await image.decode().catch(() => { throw new Error('图片无法解码，请选择完整的 PNG、JPEG 或 WebP。') })
  const { naturalWidth: width, naturalHeight: height } = image
  if (width > 8192 || height > 8192 || width * height > 32_000_000) {
    throw new Error('图片尺寸过大，请使用边长不超过 8192 像素、总计不超过 3200 万像素的图片。')
  }
  return image
}

export async function importOriginal(file: File) {
  const format = await imageFormat(file)
  if (format !== 'image/webp') return window.chatsupiImages.importImage(new Uint8Array(await file.arrayBuffer()))
  const url = URL.createObjectURL(file.slice(0, file.size, format))
  try {
    const bytes = await exportImage({ image: await decodeImage(url), format }, fullImage)
    return await window.chatsupiImages.importImage(new Uint8Array(bytes))
  } finally { URL.revokeObjectURL(url) }
}

export function ImageCropDialog({ label, file, square, apply, close }: {
  label: string; file: File; square: boolean; apply: (id: string) => void; close: () => void
}) {
  const instructionsId = useId()
  const { discard, confirmDialog } = useConfirm()
  const [source, setSource] = useState<SourceImage | null>(null)
  const [crop, setCrop] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [area, setArea] = useState<Area | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    let url: string | undefined
    const load = async () => {
      try {
        const format = await imageFormat(file)
        if (cancelled) return
        url = URL.createObjectURL(file.slice(0, file.size, format))
        const image = await decodeImage(url)
        if (cancelled) return
        setSource({ image, format })
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : '图片读取失败。')
      }
    }
    void load()
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [file])

  const confirm = async (source: SourceImage, cropArea?: Area) => {
    setBusy(true)
    setError('')
    try {
      const buffer = cropArea || source.format === 'image/webp'
        ? await exportImage(source, cropArea ?? fullImage)
        : await file.arrayBuffer()
      apply(await window.chatsupiImages.importImage(new Uint8Array(buffer)))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '图片导入失败。')
      setBusy(false)
    }
  }
  const percent = `${Math.round(zoom * 100)}%`
  const cancel = async () => {
    if (!busy && ((zoom === 1 && !crop.x && !crop.y) || await discard('关闭后不会保留本次裁剪调整。'))) close()
  }
  return <>{createPortal(<Dialog title={`编辑${label}`} descriptionId={source ? instructionsId : undefined} className="image-crop-dialog"
    closeLabel="关闭图片编辑" onClose={() => void cancel()} footer={<div className="app-dialog-actions">
      <Button type="button" variant="quiet" className="me-auto" disabled={busy || !source} onClick={() => source && void confirm(source)}>使用原图</Button>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
      <Button type="button" disabled={busy || !source || !area} onClick={() => source && area && void confirm(source, area)}>{busy ? '正在导入…' : '应用裁剪'}</Button>
    </div>}>
    {source ? <div className="image-crop-editor" aria-busy={busy}>
      <p id={instructionsId} className="hint">拖动图片或使用方向键调整位置，滚轮或滑块可缩放。</p>
      <div className="image-crop-stage" inert={busy}>
        <Cropper image={source.image.src} aspect={square ? 1 : source.image.naturalWidth / source.image.naturalHeight}
          crop={crop} zoom={zoom} maxZoom={maxZoom} onCropChange={setCrop} onZoomChange={setZoom} onCropAreaChange={setArea}
          mediaProps={{ alt: '' }} cropperProps={{ role: 'group', 'aria-label': '裁剪框', 'aria-describedby': instructionsId }} disableAutomaticStylesInjection />
      </div>
      <label className="typography-range-field">
        <span className="typography-range-head"><span>缩放</span><output>{percent}</output></span>
        <input type="range" min={1} max={maxZoom} step={0.01} value={zoom} disabled={busy} aria-label="缩放" aria-valuetext={percent}
          onChange={(event) => setZoom(event.currentTarget.valueAsNumber)} />
      </label>
    </div> : !error && <p role="status" className="hint">正在读取图片…</p>}
    {error && <p role="alert" className="error-box">{error}</p>}
  </Dialog>, document.body)}{confirmDialog}</>
}
