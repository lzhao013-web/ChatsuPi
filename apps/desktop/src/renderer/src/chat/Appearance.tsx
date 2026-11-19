import { useRef, useState } from 'react'
import { ImagePlus, LoaderCircle, X } from 'lucide-react'
import { maxImageImportBytes, type EntityAppearance } from '@chatsupi/core/appearance'
import type { Entity } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'

export const imageUrl = (id: string) => `chatsupi-image://local/${id}.png`

async function importBytes(file: File): Promise<Uint8Array> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const webp = String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP'
  if (!webp) return bytes
  // nativeImage 只解码 PNG/JPEG，WebP 使用 Chromium 解码后统一传入 PNG。
  const bitmap = await createImageBitmap(file)
  try {
    if (bitmap.width > 8192 || bitmap.height > 8192 || bitmap.width * bitmap.height > 32_000_000) throw new Error('图片尺寸过大，请缩小后重新选择。')
    const scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('图片转换失败，请重新选择。')), 'image/png'))
    if (png.size > maxImageImportBytes) throw new Error('WebP 转换为 PNG 后超过 16 MiB，请缩小图片后重试。')
    return new Uint8Array(await png.arrayBuffer())
  } finally { bitmap.close() }
}

export function AssetImage({ id, alt, className = '', fallback = '图片不可用' }: { id: string; alt: string; className?: string; fallback?: string }) {
  const [failed, setFailed] = useState<string | null>(null)
  return failed === id
    ? <span className={`image-unavailable ${className}`} role="img" aria-label={`${alt}读取失败`} title="图片素材不可用，请重新选择或移除引用。">{fallback}</span>
    : <img className={className} src={imageUrl(id)} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(id)} />
}

function avatarTone(name: string): number {
  let hash = 0
  for (let index = 0; index < name.length; index++) hash = ((hash << 5) - hash + name.charCodeAt(index)) | 0
  return Math.abs(hash) % 5
}

export function EntityAvatar({ entity, className = '' }: { entity: Pick<Entity, 'name' | 'appearance'>; className?: string }) {
  const hasAvatar = !!entity.appearance?.avatar
  return <span className={`avatar ${className}`} data-tone={hasAvatar ? undefined : avatarTone(entity.name)} aria-hidden="true">{hasAvatar
    ? <AssetImage id={entity.appearance!.avatar!} alt="实体头像" fallback={entity.name.slice(0, 1)} /> : entity.name.slice(0, 1)}</span>
}

export function ImagePicker({ label, value, change, importing, shape }: {
  label: string; value: string | null; change: (value: string | null) => void; importing: (busy: boolean) => void; shape?: 'background' | 'avatar'
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const isAvatar = shape ? shape === 'avatar' : label.includes('头像')
  const choose = async (file: File | undefined) => {
    if (!file) return
    setBusy(true); importing(true); setError('')
    try {
      if (file.size > maxImageImportBytes) throw new Error('图片不能超过 16 MiB。')
      change(await window.chatsupiImages.importImage(await importBytes(file)))
    } catch (cause) { setError(cause instanceof Error ? cause.message : '图片导入失败') }
    finally { setBusy(false); importing(false); if (input.current) input.current.value = '' }
  }
  return <section className="image-picker" role="group" aria-label={label}>
    <strong className="text-sm">{label}</strong>
    {value && <AssetImage id={value} alt={`${label}预览`} className={`image-picker-preview ${isAvatar ? 'is-avatar' : ''}`} />}
    <input hidden ref={input} type="file" accept="image/png,image/jpeg,image/webp" aria-label={label} onChange={(event) => void choose(event.target.files?.[0])} />
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="secondary" aria-label={`${value ? '更换' : '选择'}${label}`} disabled={busy} onClick={() => input.current!.click()}>{busy ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <ImagePlus size={15} aria-hidden="true" />}{busy ? '正在导入' : value ? '更换图片' : '选择图片'}</Button>
      {value && <button type="button" className="icon-button" aria-label={`移除${label}`} disabled={busy} onClick={() => { change(null); setError('') }}><X size={16} aria-hidden="true" /></button>}
    </div>
    {error && <p role="alert" className="error-box">{error}</p>}
  </section>
}

export function EntityAppearanceEditor({ value, change, importing }: {
  value: EntityAppearance; change: (value: EntityAppearance) => void; importing: (busy: boolean) => void
}) {
  return <section className="entity-appearance" aria-label="实体外观">
    <ImagePicker label="实体头像" shape="avatar" value={value.avatar} change={(avatar) => change({ ...value, avatar })} importing={importing} />
    <p className="hint">外观与模块无关。支持 PNG、JPEG、WebP，最大 16 MiB，导入副本最长边不超过 4096 像素。只用于界面，不发送给模型。</p>
  </section>
}
