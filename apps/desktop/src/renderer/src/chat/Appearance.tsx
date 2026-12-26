import { SettingsSection } from '../components/ui/settings'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ImagePlus, RotateCcw, Search, Sparkles, X } from 'lucide-react'
import {
  defaultReadingTypography,
  maxBackgroundBlur,
  resolveReadingTypography,
  type AppearancePalette,
  emphasisStyleSchema,
  type ReadingTypography,
  readingWidthSchema,
  type SystemFont,
  type ThemeMode,
} from '@chatsupi/core/appearance'
import type { Entity } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { useMediaQuery } from '../lib/use-media-query'
import { ImageCropDialog } from './ImageCropDialog'
import { ImageViewerTrigger } from './ImageViewer'
import { MarkdownContent } from './MarkdownContent'
import { paletteImageWash } from '../../../shared/appearance-palette'
import { backgroundEffectStyle, classifyBackgroundLuminance, resolveEffectiveTheme, resolveWorkspaceBackgroundTone, typographyStyleVariables, type BackgroundEffects, type BackgroundTone } from './appearance-styles'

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
        const tone = classifyBackgroundLuminance(ctx.getImageData(0, 0, size, size))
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

export function AssetImage({ id, alt, className = '', fallback = '图片不可用', zoomable = false }: { id: string; alt: string; className?: string; fallback?: string; zoomable?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (failed === id) return <span className={`image-unavailable ${className}`} role="img" aria-label={`${alt}读取失败`} title="图片素材不可用，请重新选择或移除引用。">{fallback}</span>
  const image = { className, src: imageUrl(id), alt, loading: 'lazy', decoding: 'async', onError: () => setFailed(id) } as const
  return zoomable ? <ImageViewerTrigger key={id} assetId={id} {...image} /> : <img {...image} />
}

function avatarTone(name: string): number {
  let hash = 0
  for (let index = 0; index < name.length; index++) hash = ((hash << 5) - hash + name.charCodeAt(index)) | 0
  return Math.abs(hash) % 5
}

export function EntityAvatar({ entity, className = '', guide = false }: { entity: Pick<Entity, 'name' | 'appearance'>; className?: string; guide?: boolean }) {
  const hasAvatar = !!entity.appearance?.avatar
  if (guide && !hasAvatar) return <span className={`avatar guide-avatar ${className}`} aria-hidden="true"><Sparkles size={17} /></span>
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

export function ImagePicker({ label, value, change, shape, preview, resetLabel, focus }: {
  focus?: boolean
  label: string; value: string | null; change: (value: string | null) => void; shape: 'background' | 'avatar' | 'portrait'; preview?: ReactNode; resetLabel?: string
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
      <Button type="button" variant="secondary" data-settings-focus={focus || undefined} aria-label={`${value ? '更换' : '选择'}${label}`} onClick={() => input.current!.click()}>
        <ImagePlus size={15} aria-hidden="true" />{value ? '更换图片' : '选择图片'}
      </Button>
      {value && <button type="button" className={resetLabel ? 'text-button' : 'icon-button'} aria-label={resetLabel ?? `移除${label}`} onClick={() => change(null)}>
        {resetLabel ?? <X size={16} aria-hidden="true" />}
      </button>}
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

const typographySample = '晚风吹动石桌上的旧地图，*他垂下眼帘轻轻按住纸角*。\n\n“坐会儿吧，”他声音放轻了些，“你……*真的*想一起往北走吗？”\n\n路线编号为 `O1`。\n\n```js\nif (route === "O1") {\n  go(10) // 向北十步\n}\n```'

const systemFontOption = (family: string) => `system:${family}`

function FontSelect<Preset extends string>({ label, value, inherited, presets, fontFamilies, matchingFonts, change }: {
  label: string
  value: Preset | SystemFont | undefined
  inherited?: Preset | SystemFont
  presets: readonly (readonly [Preset, string])[]
  fontFamilies: readonly string[] | null
  matchingFonts: readonly string[]
  change: (value: Preset | SystemFont | undefined) => void
}) {
  const inheritedName = typeof inherited === 'string' ? presets.find(([id]) => id === inherited)?.[1] : inherited?.family
  const retainedFamily = value && typeof value !== 'string' && !matchingFonts.includes(value.family) ? value.family : null
  return <label className="setting-row">{label}
    <select value={!value ? '' : typeof value === 'string' ? value : systemFontOption(value.family)} onChange={(event) => {
      const selected = event.target.value
      const preset = presets.find(([id]) => id === selected)
      if (!selected) change(undefined)
      else if (preset) change(preset[0])
      else change({ family: selected.slice('system:'.length) })
    }}>
      {inherited && <option value="">跟随全局 · {inheritedName}</option>}
      {presets.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      {(retainedFamily || matchingFonts.length > 0) && <optgroup label="系统字体">
        {retainedFamily && <option value={systemFontOption(retainedFamily)}>{retainedFamily}{fontFamilies && !fontFamilies.includes(retainedFamily) ? '（本机未找到）' : ''}</option>}
        {matchingFonts.map((family) => <option key={family} value={systemFontOption(family)}>{family}</option>)}
      </optgroup>}
    </select>
  </label>
}

export function ReadingTypographyEditor({ value, inherited, change }: {
  value?: ReadingTypography
  inherited?: Required<ReadingTypography>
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

  const resolved = resolveReadingTypography({ ...inherited, ...value })
  const fields = inherited ? value : resolved
  const isDefault = (settings: ReadingTypography) =>
    (Object.keys(defaultReadingTypography) as (keyof ReadingTypography)[])
      .every(key => settings[key] === undefined || settings[key] === defaultReadingTypography[key])

  const update = (patch: Partial<ReadingTypography>) => {
    const next = { ...fields, ...patch }
    for (const key of Object.keys(patch) as (keyof ReadingTypography)[]) {
      if (patch[key] === undefined) delete next[key]
    }
    const reset = inherited ? !Object.keys(next).length : isDefault(next)
    change(reset ? undefined : next)
  }

  return <SettingsSection title="阅读排版" action={(inherited ? !!value : !isDefault(resolved)) && <button type="button" className="text-button settings-manage-link" onClick={() => change(undefined)}><RotateCcw size={12} aria-hidden="true" />{inherited ? '全部跟随全局排版' : '恢复默认排版'}</button>}>
    <p className="settings-description">调整聊天正文的列宽、字号、字体和动作描写质感。仅作用于界面展示，不改变发送给模型的原文。</p>
    {fontFamilies ? <>
      <label className="ui-search settings-inline-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" aria-label="搜索系统字体" placeholder="按名称搜索系统字体…" value={fontQuery} onChange={(event) => setFontQuery(event.target.value)} />
      </label>
      {matchingFonts.length === 0 && <p role="status" className="hint">没有匹配的系统字体。</p>}
    </> : <div>
      <Button type="button" variant="secondary" disabled={loadingFonts} onClick={() => void readFonts()}>{loadingFonts ? '正在读取系统字体…' : '读取系统字体'}</Button>
      {fontError && <p role="status" className="hint">{fontError}</p>}
    </div>}
    <div className="settings-rows">
      <label className="setting-row">阅读列宽
        <select className="settings-choice" value={fields?.readingWidth ?? ''} onChange={(event) => update({ readingWidth: event.target.value ? readingWidthSchema.parse(event.target.value) : undefined })}>
          {inherited && <option value="">跟随全局 · {({ wide: '宽列', balanced: '均衡', compact: '故事列' })[inherited.readingWidth]}</option>}
          <option value="wide">宽列 · 880px（默认）</option>
          <option value="balanced">均衡 · 760px</option>
          <option value="compact">故事列 · 640px</option>
        </select>
      </label>
      <label className="setting-row">动作与心声（*斜体*）
        <select className="settings-choice" value={fields?.emphasisStyle ?? ''} onChange={(event) => update({ emphasisStyle: event.target.value ? emphasisStyleSchema.parse(event.target.value) : undefined })}>
          {inherited && <option value="">跟随全局 · {({ 'soft-roman': '柔灰正体', 'soft-kai': '柔灰轻楷', italic: '柔灰斜体' })[inherited.emphasisStyle]}</option>}
          <option value="soft-roman">柔灰正体（默认，去伪斜切）</option>
          <option value="soft-kai">柔灰轻楷</option>
          <option value="italic">柔灰斜体</option>
        </select>
      </label>
      <FontSelect label="正文字体" value={fields?.bodyFont} inherited={inherited?.bodyFont}
        presets={[
          ['default', 'MiSans（默认）'], ['system-sans', '系统无衬线'], ['serif', '书卷宋体'],
        ]}
        fontFamilies={fontFamilies} matchingFonts={matchingFonts} change={(bodyFont) => update({ bodyFont })} />
      <FontSelect label="对白字体" value={fields?.dialogueFont} inherited={inherited?.dialogueFont}
        presets={[
          ['wenkai', '霞鹜文楷（默认）'], ['serif', '书卷宋体'], ['match-body', '跟随正文字体'],
        ]}
        fontFamilies={fontFamilies} matchingFonts={matchingFonts} change={(dialogueFont) => update({ dialogueFont })} />
      <FontSelect label="代码字体" value={fields?.codeFont} inherited={inherited?.codeFont}
        presets={[
          ['jetbrains-mono', 'JetBrains Mono（默认）'], ['system-mono', '系统等宽字体'],
        ]}
        fontFamilies={fontFamilies} matchingFonts={matchingFonts} change={(codeFont) => update({ codeFont })} />
    </div>
    <div className="settings-field-grid">
      <label className="typography-range-field">
        <span className="typography-range-head"><span>正文字号</span><output>{fields?.fontSize === undefined && '跟随全局 · '}{resolved.fontSize.toFixed(1)} px</output></span>
        <input type="range" min={14} max={18.5} step={0.5} value={resolved.fontSize} onChange={(event) => update({ fontSize: Number(event.target.value) })} />
      </label>
      <label className="typography-range-field">
        <span className="typography-range-head"><span>行高</span><output>{fields?.lineHeight === undefined && '跟随全局 · '}{resolved.lineHeight.toFixed(2)}</output></span>
        <input type="range" min={1.7} max={2.15} step={0.04} value={resolved.lineHeight} onChange={(event) => update({ lineHeight: Number(event.target.value) })} />
      </label>
      {inherited && value?.fontSize !== undefined && <button type="button" className="text-button justify-self-start" onClick={() => update({ fontSize: undefined })}>字号跟随全局</button>}
      {inherited && value?.lineHeight !== undefined && <button type="button" className="text-button justify-self-start" onClick={() => update({ lineHeight: undefined })}>行高跟随全局</button>}
    </div>
    <div className="typography-preview from-assistant" style={typographyStyleVariables(resolved)} data-emphasis={resolved.emphasisStyle} aria-label="阅读排版预览">
      <MarkdownContent text={typographySample} className="message-text chat-prose" />
    </div>
  </SettingsSection>
}
