import { defaultPortraitLayout, portraitWidthLimits, resolveReadingTypography, type EntityAppearance, type GlobalAppearance, type PortraitLayout } from '@chatsupi/core/appearance'
import type { ImageLibrary as ImageAssets } from '@chatsupi/core/illustration'
import { SettingsSection } from '../components/ui/settings'
import { useMediaQuery } from '../lib/use-media-query'
import { paletteVariables } from '../../../shared/appearance-palette'
import { AssetImage, BackgroundBlurSlider, BackgroundPreview, ImagePicker, ReadingTypographyEditor, useBackgroundTone } from './Appearance'
import { resolveBackgroundEffects, resolveEffectiveTheme, resolveEntityPalette, resolveWorkspaceBackgroundTone, typographyStyleVariables } from './appearance-styles'
import { ImageLibrary } from './ImageLibrary'
import { ReadingLayoutField } from './ReplyDisplayField'
import { PortraitLayer } from './PortraitLayer'
import type { VisualLook } from '@chatsupi/core/visuals'
import { VisualEffect } from './VisualLook'
import { PaletteSettings } from './settings/PaletteSettings'
import './entity-appearance.css'

function PortraitControls({ layout, change }: { layout: PortraitLayout; change: (next: PortraitLayout) => void }) {
  return <>
    <label>立绘展示<select value={layout.mode} onChange={event => change({ ...layout, mode: event.target.value as PortraitLayout['mode'] })}>
      <option value="sidecard">仅实体侧卡</option>
      <option value="pinned">常驻立绘</option>
      <option value="blend">背景融合</option>
    </select></label>
    {layout.mode !== 'sidecard' && <>
      <label>立绘位置<select value={layout.side} onChange={event => change({ ...layout, side: event.target.value as PortraitLayout['side'] })}>
        <option value="left">左侧</option><option value="right">右侧</option>
      </select></label>
      <label className="typography-range-field">
        <span className="typography-range-head">立绘宽度<output>{layout.width}%</output></span>
        <input aria-label="立绘宽度" type="range" {...portraitWidthLimits} value={layout.width} onChange={event => change({ ...layout, width: event.target.valueAsNumber })} />
      </label>
      <label className="typography-range-field">
        <span className="typography-range-head">立绘不透明度<output>{layout.opacity}%</output></span>
        <input aria-label="立绘不透明度" type="range" min={10} max={100} value={layout.opacity} onChange={event => change({ ...layout, opacity: event.target.valueAsNumber })} />
      </label>
    </>}
  </>
}

export function AppearancePreview({ value, globalAppearance, label, look }: {
  value?: EntityAppearance; globalAppearance?: GlobalAppearance; label: string; look?: VisualLook
}) {
  const background = value?.background ?? globalAppearance?.background ?? null
  const effects = resolveBackgroundEffects(globalAppearance, value)
  const palette = resolveEntityPalette(globalAppearance?.palette, value?.palette)
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)')
  const tone = resolveWorkspaceBackgroundTone(resolveEffectiveTheme(globalAppearance?.theme, prefersDark), useBackgroundTone(background))
  const style = { ...paletteVariables(palette, tone, !!background && tone === 'dark'), ...typographyStyleVariables({ ...globalAppearance?.typography, ...value?.typography }) }
  return <div className="palette-preview entity-visual-sample" data-theme={tone} data-transition={look?.transition} style={style}>
    <BackgroundPreview id={background} label={label} effects={effects} theme={globalAppearance?.theme} palette={palette} />
    {value?.portrait && <PortraitLayer id={value.portrait} layout={value.portraitLayout ?? defaultPortraitLayout} motion={look?.motion} />}
    <VisualEffect effect={look?.effect} />
    <div className="entity-sample-text" data-reading-layout={value?.readingLayout ?? 'chat'}>
      <p>夜色渐深，远处的灯一盏盏亮了。</p>
      <p className="dialogue-text">「要一起走走吗？」</p>
      <p className="entity-sample-user">好啊，就沿着河岸走吧。</p>
    </div>
  </div>
}

export function EntityAppearanceEditor({ value, saved, globalAppearance, change, assets, changeAssets }: {
  value: EntityAppearance; saved?: EntityAppearance; globalAppearance?: GlobalAppearance; change: (value: EntityAppearance) => void
  assets: ImageAssets; changeAssets: (assets: ImageAssets) => void
}) {
  const patch = <K extends keyof EntityAppearance>(key: K, field: EntityAppearance[K]) => {
    const next = { ...value }
    if (field === undefined || (field === null && saved?.[key] === undefined)) delete next[key]
    else next[key] = field
    if (key === 'background' && !field) {
      delete next.backgroundBlur
      if (saved?.backgroundWash === undefined) delete next.backgroundWash
      else next.backgroundWash = null
    }
    change(next)
  }
  const layout = value.portraitLayout ?? defaultPortraitLayout
  const background = value.background ?? globalAppearance?.background ?? null
  const effects = resolveBackgroundEffects(globalAppearance, value)
  const washPercent = Math.round(effects.wash * 100)
  return <>
    <SettingsSection title="对话外观" aria-label="实体外观">
      <div className="entity-visuals">
        <div className="entity-appearance-group">
          <div className="entity-images">
            <ImagePicker label="实体立绘" shape="portrait" value={value.portrait ?? null} change={id => patch('portrait', id)} />
            <ImagePicker label="实体氛围背景" shape="background" value={value.background ?? null} change={id => patch('background', id)}
              preview={background && <AssetImage id={background} alt={value.background ? '背景原图' : '全局背景原图'} className="image-picker-preview is-backdrop" />} />
          </div>
          {(value.portrait || assets.length > 0) && <div className="settings-field-grid"><PortraitControls layout={layout} change={next => patch('portraitLayout', next)} /></div>}
          {value.background && <>
            <label className="typography-range-field">
              <span className="typography-range-head">此实体背景遮罩浓度<output>{value.backgroundWash != null ? `${washPercent}%` : '跟随全局'}</output></span>
              <input type="range" min={0} max={100} step={1} value={washPercent} onChange={event => patch('backgroundWash', event.target.valueAsNumber / 100)} />
            </label>
            {value.backgroundWash != null && <button type="button" className="text-button self-start" onClick={() => patch('backgroundWash', null)}>恢复跟随全局遮罩</button>}
            <BackgroundBlurSlider label="此实体背景模糊强度" value={effects.blur} mode={value.backgroundBlur === undefined ? '跟随全局' : undefined} change={blur => patch('backgroundBlur', blur)} />
            {value.backgroundBlur !== undefined && <button type="button" className="text-button self-start" onClick={() => patch('backgroundBlur', undefined)}>恢复跟随全局模糊</button>}
          </>}
          <ReadingLayoutField value={value.readingLayout} change={next => patch('readingLayout', next === 'continuous' ? next : undefined)} />
        </div>
        <figure className="entity-visual-proof">
          <figcaption className="palette-group-title"><strong>单聊预览</strong><span>{value.background ? '实体背景' : '背景跟随全局'}</span></figcaption>
          <AppearancePreview value={value} globalAppearance={globalAppearance} label="实体氛围背景预览" />
          <p className="hint">配色和排版仅影响单聊显示，不改变模型输入。{value.portrait && (layout.mode === 'sidecard' ? '从聊天顶栏打开实体侧卡查看立绘。' : '空间不足时自动收起立绘，仍可从实体侧卡查看。')}</p>
        </figure>
      </div>
      <details className="settings-disclosure settings-fold">
        <summary>图片素材 · {assets.length} 张</summary>
        <p className="settings-description">支持 PNG、JPEG、WebP，单张不超过 16 MiB。移除素材不会清除已选的立绘和背景。</p>
        <p className="hint">新素材默认只用于视觉展示。开启绘图参考后，支持参考图的角色绘图工具会向模型提供素材名称和编号。</p>
        <ImageLibrary assets={assets} change={changeAssets} apply={patch} />
      </details>
    </SettingsSection>
    <PaletteSettings palette={value.palette} inherited={globalAppearance?.palette} setPalette={next => patch('palette', next)} />
    <ReadingTypographyEditor value={value.typography} inherited={resolveReadingTypography(globalAppearance?.typography)} change={next => patch('typography', next)} />
  </>
}
