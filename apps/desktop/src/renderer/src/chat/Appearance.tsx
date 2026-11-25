import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ImagePlus, Maximize2, RotateCcw, Search, X } from 'lucide-react'
import {
  defaultReadingTypography,
  maxBackgroundBlur,
  resolveReadingTypography,
  type AppearancePalette,
  type EmphasisStyle,
  type EntityAppearance,
  type GlobalAppearance,
  type ReadingTypography,
  type ReadingWidth,
  type SystemFont,
  type ThemeMode,
} from '@chatsupi/core/appearance'
import type { Entity } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { useMediaQuery } from '../lib/use-media-query'
import { ImageCropDialog } from './ImageCropDialog'
import { MarkdownContent } from './MarkdownContent'
import { paletteImageWash } from '../../../shared/appearance-palette'
import { backgroundEffectStyle, classifyBackgroundLuminance, resolveBackgroundEffects, resolveEffectiveTheme, resolveWorkspaceBackgroundTone, typographyStyleVariables, type BackgroundEffects, type BackgroundTone } from './appearance-styles'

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

export function BackgroundPreview({ id, label, effects, theme, palette }: {
  id: string | null; label: string; effects: BackgroundEffects; theme?: ThemeMode; palette?: AppearancePalette
}) {
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)')
  const detectedTone = useBackgroundTone(id)
  const tone = resolveWorkspaceBackgroundTone(resolveEffectiveTheme(theme, prefersDark), detectedTone)
  if (!id) return null
  return <div className="background-preview" data-bg-tone={tone} style={backgroundEffectStyle(effects, paletteImageWash(palette, tone))}>
    <AssetImage id={id} alt={label} />
  </div>
}

export function ImagePicker({ label, value, change, shape, preview }: {
  label: string; value: string | null; change: (value: string | null) => void; shape: 'background' | 'avatar' | 'portrait'; preview?: ReactNode
}) {
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  return <section className="image-picker" role="group" aria-label={label}>
    <strong className="text-sm">{label}</strong>
    {preview ?? (value && <AssetImage id={value} alt={`${label}预览`} className={`image-picker-preview is-${shape}`} />)}
    <input hidden ref={input} type="file" accept="image/png,image/jpeg,image/webp" aria-label={label} onChange={(event) => {
      const selected = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (selected) setFile(selected)
    }} />
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="secondary" aria-label={`${value ? '更换' : '选择'}${label}`} onClick={() => input.current!.click()}>
        <ImagePlus size={15} aria-hidden="true" />{value ? '更换图片' : '选择图片'}
      </Button>
      {value && <button type="button" className="icon-button" aria-label={`移除${label}`} onClick={() => change(null)}><X size={16} aria-hidden="true" /></button>}
    </div>
    {file && <ImageCropDialog label={label} file={file} square={shape === 'avatar'} close={() => setFile(null)} apply={(id) => {
      change(id)
      setFile(null)
    }} />}
  </section>
}

export function BackgroundBlurSlider({ label, value, mode, change }: {
  label: string; value: number; mode?: '自动' | '跟随全局'; change: (value: number) => void
}) {
  const radius = `${Number(value.toFixed(2))} px`
  const display = mode ? `${mode} · ${radius}` : radius
  return <label className="typography-range-field">
    <span className="typography-range-head"><span>{label}</span><output>{display}</output></span>
    <input type="range" min={0} max={maxBackgroundBlur} step={0.1} value={value} aria-label={label} aria-valuetext={display}
      onChange={(event) => change(event.currentTarget.valueAsNumber)} />
  </label>
}

export function EntityAppearanceEditor({ value, saved, globalAppearance, change }: {
  value: EntityAppearance; saved?: EntityAppearance; globalAppearance?: GlobalAppearance; change: (value: EntityAppearance) => void
}) {
  const patchOptional = <K extends 'portrait' | 'background' | 'backgroundWash'>(key: K, nextValue: EntityAppearance[K]) => {
    const next: EntityAppearance = { ...value }
    if (nextValue === null && saved?.[key] === undefined) delete next[key]
    else next[key] = nextValue
    change(next)
  }
  const hasEntityBackground = !!value.background
  const effects = resolveBackgroundEffects(globalAppearance, value)
  const washPercent = Math.round(effects.wash * 100)
  const changeBlur = (backgroundBlur: number | undefined) => {
    const next = { ...value, backgroundBlur }
    if (backgroundBlur === undefined) delete next.backgroundBlur
    change(next)
  }
  return <section className="entity-appearance" aria-label="实体外观">
    <ImagePicker label="实体头像" shape="avatar" value={value.avatar} change={(avatar) => change({ ...value, avatar })} />
    <div className="entity-appearance-divider" role="separator" />
    <div className="entity-appearance-group">
      <ImagePicker label="实体立绘" shape="portrait" value={value.portrait ?? null} change={(portrait) => patchOptional('portrait', portrait)} />
      <p className="hint">用于右侧可折叠的立绘侧景展示；未设置时顶栏不显示立绘入口。</p>
    </div>
    <div className="entity-appearance-divider" role="separator" />
    <div className="entity-appearance-group">
      <ImagePicker label="实体氛围背景" shape="background" value={value.background ?? null}
        preview={<BackgroundPreview id={value.background ?? globalAppearance?.background ?? null} label="实体氛围背景预览" effects={effects} theme={globalAppearance?.theme} palette={globalAppearance?.palette} />}
        change={(background) => {
          const next: EntityAppearance = { ...value }
          if (background === null && saved?.background === undefined) delete next.background
          else next.background = background
          if (background === null) {
            delete next.backgroundBlur
            if (saved?.backgroundWash === undefined) delete next.backgroundWash
            else next.backgroundWash = null
          }
          change(next)
        }} />
      <p className="hint">{!hasEntityBackground && globalAppearance?.background
        ? '正在预览继承的全局应用背景。' : '仅作用于此实体的会话，未设置时跟随全局应用背景。'}</p>
      {hasEntityBackground && <>
        <label className="typography-range-field mt-1">
          <span className="typography-range-head">
            <span>此实体背景遮罩浓度</span>
            <output>{value.backgroundWash != null ? `${washPercent}%` : '跟随全局'}</output>
          </span>
          <input type="range" min={0} max={100} step={1} value={washPercent}
            onChange={(event) => patchOptional('backgroundWash', Number(event.target.value) / 100)} />
        </label>
        {value.backgroundWash != null && <button type="button" className="text-button self-start" onClick={() => patchOptional('backgroundWash', null)}>恢复跟随全局遮罩</button>}
        <BackgroundBlurSlider label="此实体背景模糊强度" value={effects.blur} mode={value.backgroundBlur === undefined ? '跟随全局' : undefined} change={changeBlur} />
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
      <FontSelect label="对白字体" value={resolved.dialogueFont}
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
