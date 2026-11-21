import { useEffect, useRef, useState } from 'react'
import { ImagePlus, LoaderCircle, Maximize2, RotateCcw, Search, X } from 'lucide-react'
import {
  defaultReadingTypography,
  maxBackgroundBlur,
  maxImageImportBytes,
  resolveReadingTypography,
  type EmphasisStyle,
  type EntityAppearance,
  type GlobalAppearance,
  type ReadingTypography,
  type ReadingWidth,
  type SystemFont,
} from '@chatsupi/core/appearance'
import type { Entity } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { MarkdownContent } from './MarkdownContent'
import { classifyBackgroundLuminance, defaultBackgroundWash, resolveBackgroundEffects, typographyStyleVariables, type BackgroundTone } from './appearance-styles'

export const imageUrl = (id: string) => `chatsupi-image://local/${id}.png`

const backgroundToneCache = new Map<string, BackgroundTone>()

export function useBackgroundTone(backgroundId: string | null): BackgroundTone | null {
  const [resolved, setResolved] = useState<{ id: string; tone: BackgroundTone } | null>(null)
  const cached = backgroundId ? backgroundToneCache.get(backgroundId) ?? null : null
  useEffect(() => {
    if (!backgroundId || backgroundToneCache.has(backgroundId)) return
    let cancelled = false
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.decoding = 'async'
    image.onload = () => {
      if (cancelled) return
      try {
        const size = 32
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return
        ctx.drawImage(image, 0, 0, size, size)
        const tone = classifyBackgroundLuminance(ctx.getImageData(0, 0, size, size).data, size, size)
        if (!tone) return
        backgroundToneCache.set(backgroundId, tone)
        setResolved({ id: backgroundId, tone })
      } catch {
        // 采样失败时保持回退到当前主题，不阻塞背景展示。
      }
    }
    image.src = imageUrl(backgroundId)
    return () => { cancelled = true }
  }, [backgroundId])
  if (!backgroundId) return null
  if (cached) return cached
  return resolved?.id === backgroundId ? resolved.tone : null
}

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
  label: string; value: string | null; change: (value: string | null) => void; importing: (busy: boolean) => void; shape?: 'background' | 'avatar' | 'portrait'
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const previewClass = shape === 'avatar' || (!shape && label.includes('头像'))
    ? 'is-avatar'
    : shape === 'portrait' ? 'is-portrait' : ''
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
    {value && <AssetImage id={value} alt={`${label}预览`} className={`image-picker-preview ${previewClass}`} />}
    <input hidden ref={input} type="file" accept="image/png,image/jpeg,image/webp" aria-label={label} onChange={(event) => void choose(event.target.files?.[0])} />
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="secondary" aria-label={`${value ? '更换' : '选择'}${label}`} disabled={busy} onClick={() => input.current!.click()}>{busy ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <ImagePlus size={15} aria-hidden="true" />}{busy ? '正在导入' : value ? '更换图片' : '选择图片'}</Button>
      {value && <button type="button" className="icon-button" aria-label={`移除${label}`} disabled={busy} onClick={() => { change(null); setError('') }}><X size={16} aria-hidden="true" /></button>}
    </div>
    {error && <p role="alert" className="error-box">{error}</p>}
  </section>
}

export function BackgroundBlurSlider({ label, value, mode, change }: {
  label: string; value: number; mode?: '自动' | '跟随全局'; change: (value: number) => void
}) {
  const radius = `${Number(value.toFixed(2))} px`
  const display = mode ? `${mode} · ${radius}` : radius
  return <label className="typography-range-field">
    <span className="typography-range-head"><span>{label}</span><output>{display}</output></span>
    <input type="range" min={0} max={maxBackgroundBlur} step={1} value={Math.round(value)} aria-label={label} aria-valuetext={display}
      onChange={(event) => change(event.currentTarget.valueAsNumber)} />
  </label>
}

export function EntityAppearanceEditor({ value, saved, globalAppearance, change, importing }: {
  value: EntityAppearance; saved?: EntityAppearance; globalAppearance?: GlobalAppearance; change: (value: EntityAppearance) => void; importing: (busy: boolean) => void
}) {
  const patchOptional = <K extends 'portrait' | 'background' | 'backgroundWash'>(key: K, nextValue: EntityAppearance[K]) => {
    const next: EntityAppearance = { ...value }
    if (nextValue === null && saved?.[key] === undefined) delete next[key]
    else next[key] = nextValue
    change(next)
  }
  const hasEntityBackground = !!value.background
  const washPercent = Math.round((value.backgroundWash ?? defaultBackgroundWash) * 100)
  const { blur } = resolveBackgroundEffects(globalAppearance, value)
  const changeBlur = (backgroundBlur: number | undefined) => {
    const next = { ...value, backgroundBlur }
    if (backgroundBlur === undefined) delete next.backgroundBlur
    change(next)
  }
  return <section className="entity-appearance" aria-label="实体外观">
    <ImagePicker label="实体头像" shape="avatar" value={value.avatar} change={(avatar) => change({ ...value, avatar })} importing={importing} />
    <div className="entity-appearance-divider" role="separator" />
    <div className="entity-appearance-group">
      <ImagePicker label="实体立绘" shape="portrait" value={value.portrait ?? null} change={(portrait) => patchOptional('portrait', portrait)} importing={importing} />
      <p className="hint">用于右侧可折叠的立绘侧景展示；未设置时顶栏不显示立绘入口。</p>
    </div>
    <div className="entity-appearance-divider" role="separator" />
    <div className="entity-appearance-group">
      <ImagePicker label="实体氛围背景" shape="background" value={value.background ?? null} change={(background) => {
        const next: EntityAppearance = { ...value }
        if (background === null && saved?.background === undefined) delete next.background
        else next.background = background
        if (background === null) {
          delete next.backgroundBlur
          if (saved?.backgroundWash === undefined) delete next.backgroundWash
          else next.backgroundWash = null
        }
        change(next)
      }} importing={importing} />
      <p className="hint">仅作用于此实体的会话，未设置时跟随全局应用背景。</p>
      {(hasEntityBackground || value.backgroundWash !== undefined) && <label className="typography-range-field mt-1">
        <span className="typography-range-head">
          <span>此实体背景遮罩浓度</span>
          <output>{value.backgroundWash != null ? `${washPercent}%` : '跟随全局'}</output>
        </span>
        <input type="range" min={0} max={100} step={1} value={washPercent}
          onChange={(event) => patchOptional('backgroundWash', Number(event.target.value) / 100)} />
        {value.backgroundWash != null && <button type="button" className="text-button self-start" onClick={() => patchOptional('backgroundWash', null)}>恢复跟随全局遮罩</button>}
      </label>}
      {hasEntityBackground && <>
        <BackgroundBlurSlider label="此实体背景模糊强度" value={blur} mode={value.backgroundBlur === undefined ? '跟随全局' : undefined} change={changeBlur} />
        {value.backgroundBlur !== undefined && <button type="button" className="text-button self-start" onClick={() => changeBlur(undefined)}>恢复跟随全局模糊</button>}
      </>}
    </div>
    <p className="hint">外观与模块无关，预设不保存外观。支持 PNG、JPEG、WebP，最大 16 MiB，导入副本最长边不超过 4096 像素。只用于界面，不发送给模型。</p>
  </section>
}

const typographySample = '晚风吹动石桌上的旧地图，*他垂下眼帘轻轻按住纸角*。\n\n“坐会儿吧，”他声音放轻了些，“你……*真的*想一起往北走吗？”'

const systemFontOption = (family: string) => `system:${family}`

function FontSelect<Preset extends string>({ label, value, presets, fontFamilies, matchingFonts, change }: {
  label: string
  value: Preset | SystemFont
  presets: readonly (readonly [Preset, string])[]
  fontFamilies: readonly string[] | null
  matchingFonts: readonly string[]
  change: (value: Preset | SystemFont) => void
}) {
  const retainedFamily = typeof value !== 'string' && !matchingFonts.includes(value.family) ? value.family : null
  return <label>{label}
    <select value={typeof value === 'string' ? value : systemFontOption(value.family)} onChange={(event) => {
      const selected = event.target.value
      const preset = presets.find(([id]) => id === selected)
      if (preset) change(preset[0])
      else change({ family: selected.slice('system:'.length) })
    }}>
      {presets.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      {(retainedFamily || matchingFonts.length > 0) && <optgroup label="系统字体">
        {retainedFamily && <option value={systemFontOption(retainedFamily)}>{retainedFamily}{fontFamilies && !fontFamilies.includes(retainedFamily) ? '（本机未找到）' : ''}</option>}
        {matchingFonts.map((family) => <option key={family} value={systemFontOption(family)}>{family}</option>)}
      </optgroup>}
    </select>
  </label>
}

export function ReadingTypographyEditor({ value, change }: {
  value?: ReadingTypography
  change: (value: ReadingTypography | undefined) => void
}) {
  const [fontFamilies, setFontFamilies] = useState<string[] | null>(null)
  const [fontQuery, setFontQuery] = useState('')
  const [loadingFonts, setLoadingFonts] = useState(false)
  const [fontError, setFontError] = useState('')
  const query = fontQuery.trim().toLowerCase()
  const matchingFonts = fontFamilies?.filter((family) => family.toLowerCase().includes(query)) ?? []

  const readFonts = async () => {
    if (!window.queryLocalFonts) {
      setFontError('当前环境不支持读取系统字体，仍可使用预设字体。')
      return
    }
    setLoadingFonts(true)
    setFontError('')
    try {
      const fonts = await window.queryLocalFonts()
      const families = [...new Set(fonts.map(({ family }) => family).filter(Boolean))]
      families.sort((a, b) => a.localeCompare(b, 'zh-CN'))
      if (families.length > 0) setFontFamilies(families)
      else setFontError('未读取到系统字体，仍可使用预设字体。')
    } catch {
      setFontError('无法读取系统字体，仍可使用预设字体。')
    } finally {
      setLoadingFonts(false)
    }
  }

  const resolved = resolveReadingTypography(value)
  const isDefault = resolved.readingWidth === defaultReadingTypography.readingWidth
    && resolved.fontSize === defaultReadingTypography.fontSize
    && resolved.lineHeight === defaultReadingTypography.lineHeight
    && resolved.bodyFont === defaultReadingTypography.bodyFont
    && resolved.dialogueFont === defaultReadingTypography.dialogueFont
    && resolved.emphasisStyle === defaultReadingTypography.emphasisStyle

  const update = (patch: Partial<ReadingTypography>) => {
    const next = { ...resolved, ...patch }
    const backToDefault = next.readingWidth === defaultReadingTypography.readingWidth
      && next.fontSize === defaultReadingTypography.fontSize
      && next.lineHeight === defaultReadingTypography.lineHeight
      && next.bodyFont === defaultReadingTypography.bodyFont
      && next.dialogueFont === defaultReadingTypography.dialogueFont
      && next.emphasisStyle === defaultReadingTypography.emphasisStyle
    change(backToDefault ? undefined : next)
  }

  return <section className="settings-section" aria-label="阅读排版">
    <div className="settings-section-heading">
      <h4>阅读排版</h4>
      {!isDefault && <button type="button" className="text-button settings-manage-link" onClick={() => change(undefined)}><RotateCcw size={12} aria-hidden="true" />恢复默认排版</button>}
    </div>
    <p className="settings-description">调整聊天正文的列宽、字号、字体和动作描写质感。仅作用于界面展示，不改变发送给模型的原文。</p>
    {fontFamilies ? <>
      <label className="settings-inline-search">
        <Search size={13} aria-hidden="true" />
        <input type="search" aria-label="搜索系统字体" placeholder="按名称搜索系统字体…" value={fontQuery} onChange={(event) => setFontQuery(event.target.value)} />
      </label>
      {matchingFonts.length === 0 && <p role="status" className="hint">没有匹配的系统字体。</p>}
    </> : <div>
      <Button type="button" variant="secondary" disabled={loadingFonts} onClick={() => void readFonts()}>{loadingFonts ? '正在读取系统字体…' : '读取系统字体'}</Button>
      {fontError && <p role="status" className="hint">{fontError}</p>}
    </div>}
    <div className="settings-field-grid">
      <label>阅读列宽
        <select value={resolved.readingWidth} onChange={(event) => update({ readingWidth: event.target.value as ReadingWidth })}>
          <option value="wide">宽列 · 1000px（默认）</option>
          <option value="balanced">均衡 · 760px</option>
          <option value="compact">故事列 · 640px</option>
        </select>
      </label>
      <label>动作与心声（*斜体*）
        <select value={resolved.emphasisStyle} onChange={(event) => update({ emphasisStyle: event.target.value as EmphasisStyle })}>
          <option value="soft-roman">柔灰正体（默认，去伪斜切）</option>
          <option value="soft-kai">柔灰轻楷</option>
          <option value="italic">柔灰斜体</option>
        </select>
      </label>
      <FontSelect label="正文字体" value={resolved.bodyFont}
        presets={[
          ['default', 'MiSans（默认）'], ['system-sans', '系统无衬线'], ['serif', '书卷宋体'],
        ]}
        fontFamilies={fontFamilies} matchingFonts={matchingFonts} change={(bodyFont) => update({ bodyFont })} />
      <FontSelect label="对白字体（“…” / 「…」）" value={resolved.dialogueFont}
        presets={[
          ['wenkai', '霞鹜文楷（默认）'], ['serif', '书卷宋体'], ['match-body', '跟随正文字体'],
        ]}
        fontFamilies={fontFamilies} matchingFonts={matchingFonts} change={(dialogueFont) => update({ dialogueFont })} />
      <label className="typography-range-field">
        <span className="typography-range-head"><span>正文字号</span><output>{resolved.fontSize.toFixed(1)} px</output></span>
        <input type="range" min={14} max={18.5} step={0.5} value={resolved.fontSize} onChange={(event) => update({ fontSize: Number(event.target.value) })} />
      </label>
      <label className="typography-range-field">
        <span className="typography-range-head"><span>行高</span><output>{resolved.lineHeight.toFixed(2)}</output></span>
        <input type="range" min={1.7} max={2.15} step={0.04} value={resolved.lineHeight} onChange={(event) => update({ lineHeight: Number(event.target.value) })} />
      </label>
    </div>
    <div className="typography-preview from-assistant" style={typographyStyleVariables(resolved)} data-emphasis={resolved.emphasisStyle} aria-label="阅读排版预览">
      <MarkdownContent text={typographySample} />
    </div>
  </section>
}

export function PortraitSidebar({ entity, portraitId, close }: {
  entity: Pick<Entity, 'name'>
  portraitId: string
  close: () => void
}) {
  const [zoomOpen, setZoomOpen] = useState(false)
  return <><aside className="portrait-panel" aria-label="实体立绘" onKeyDown={(event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], :popover-open')) {
      event.preventDefault()
      close()
    }
  }}>
    <header className="portrait-panel-header">
      <strong>实体立绘</strong>
      <button type="button" className="icon-button" aria-label="关闭实体立绘" title="关闭实体立绘" onClick={close}><X size={16} aria-hidden="true" /></button>
    </header>
    <div className="portrait-panel-body">
      <button type="button" className="portrait-frame-button" aria-label={`查看大图：${entity.name}`} title="点击放大查看立绘" onClick={() => setZoomOpen(true)}>
        <AssetImage id={portraitId} alt={`${entity.name}的立绘`} className="portrait-frame-image" />
        <span className="portrait-frame-caption">
          <strong>{entity.name}</strong>
          <Maximize2 size={13} aria-hidden="true" />
        </span>
      </button>
      <p className="hint portrait-panel-note">仅用于界面展示，不写入模型上下文。</p>
    </div>
  </aside>
  {zoomOpen && <Dialog title={`${entity.name} · 立绘`} closeLabel="关闭立绘预览" closeOnBackdrop className="portrait-zoom-dialog" onClose={() => setZoomOpen(false)}>
    <div className="portrait-zoom-stage">
      <AssetImage id={portraitId} alt={`${entity.name}的立绘大图`} className="portrait-zoom-image" />
    </div>
  </Dialog>}</>
}
