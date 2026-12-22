import { SettingsSection } from '../../components/ui/settings'
import type { CSSProperties } from 'react'
import { Check, Moon, Pipette, RotateCcw, Sun } from 'lucide-react'
import type { AppearancePalette, ThemeMode } from '@chatsupi/core/appearance'
import { defaultPaletteSeeds, isSamePalette, palettePresets, paletteVariables, type PaletteMode } from '../../../../shared/appearance-palette'
import { resolveEntityPalette } from '../appearance-styles'
import { MarkdownContent } from '../MarkdownContent'
import './palette-settings.css'

function PalettePreview({ palette, mode }: { palette?: AppearancePalette; mode: PaletteMode }) {
  const isDark = mode === 'dark'
  const Icon = isDark ? Moon : Sun
  return <div className="palette-preview" data-theme={mode} style={paletteVariables(palette, mode) as CSSProperties}>
    <div className="palette-sample-heading"><Icon size={13} aria-hidden="true" />{isDark ? '深色预览' : '浅色预览'}</div>
    <div className="palette-sample-chat">
      <p className="palette-sample-user user-message-bubble">从哪儿开始？</p>
      <div className="palette-sample-reply from-assistant">
        <MarkdownContent text="她说：“先记下*灵感*。”" />
      </div>
      <div className="palette-sample-composer"><span>输入消息…</span><span className="palette-sample-submit">发送</span></div>
    </div>
  </div>
}

function PaletteColor({ name, description, color, change }: {
  name: string; description: string; color: string; change: (color: string) => void
}) {
  return <label className="palette-color-tile" style={{ '--swatch': color } as CSSProperties}>
    <span className="palette-color-swatch" aria-hidden="true" />
    <span className="palette-color-copy"><strong>{name}</strong><span>{description}</span></span>
    <code aria-hidden="true">{color.toUpperCase()}</code>
    <Pipette size={14} aria-hidden="true" />
    <input type="color" aria-label={name} value={color} onChange={(event) => change(event.currentTarget.value)} />
  </label>
}

type PaletteProps = { palette?: AppearancePalette; setPalette: (palette: AppearancePalette | undefined) => void } & (
  | { inherited?: never; theme?: ThemeMode; setTheme: (mode: ThemeMode) => void }
  | { inherited?: AppearancePalette; theme?: never; setTheme?: never }
)

export function PaletteSettings({ palette: value, inherited, theme, setPalette, setTheme }: PaletteProps) {
  const palette = setTheme ? value : resolveEntityPalette(inherited, value)
  const selected = palettePresets.find(({ palette: preset }) => isSamePalette(palette, preset))
  const setColor = (key: keyof AppearancePalette, color: string | undefined) => {
    const next = { ...value }
    if (color === undefined || (setTheme && color === defaultPaletteSeeds[key])) delete next[key]
    else next[key] = color
    setPalette(next.accent || next.base ? next : undefined)
  }

  return <SettingsSection className="palette-settings" aria-label="界面配色">
    <div className="palette-settings-heading">
      <div><h4>界面配色</h4><p className="settings-description">{setTheme ? '浅色和深色共用你的选色。显示背景图时，界面明暗优先跟随图片。' : '未单独设置的颜色跟随全局。界面明暗优先跟随背景图。'}</p></div>
      {setTheme && <label className="palette-mode-label">界面主题
        <select className="settings-choice" value={theme ?? 'light'} onChange={(event) => setTheme(event.currentTarget.value as ThemeMode)}>
          <option value="light">浅色（默认）</option>
          <option value="dark">深色</option>
          <option value="system">跟随系统</option>
        </select>
      </label>}
    </div>
    <div className="palette-workbench">
      <div className="palette-controls">
        <div className="palette-group-title"><h5>配色预设</h5>{!selected && <span>自定义</span>}</div>
        <div className="palette-presets" role="group" aria-label="配色预设">
          {palettePresets.map((preset) => <button type="button" key={preset.id} aria-pressed={preset === selected} className="palette-preset"
            onClick={() => setPalette(setTheme ? preset.palette : preset.palette ?? defaultPaletteSeeds)}>
            <span className="palette-preview palette-preset-swatches" data-theme="light" aria-hidden="true"
              style={paletteVariables(preset.palette, 'light') as CSSProperties}><i /><i /><i /></span>
            <span className="palette-preset-caption">{preset.name}{preset === selected && <Check size={12} aria-hidden="true" />}</span>
          </button>)}
        </div>
        <div className="palette-color-fields">
          <PaletteColor name="强调色" description="按钮、选中、焦点、对白" color={palette?.accent ?? defaultPaletteSeeds.accent} change={(value) => setColor('accent', value)} />
          <PaletteColor name="底色基调" description="画布和面板的色调，可选" color={palette?.base ?? defaultPaletteSeeds.base} change={(value) => setColor('base', value)} />
        </div>
        {!setTheme && <div className="flex flex-wrap gap-3">
          {value?.accent && <button type="button" className="text-button" onClick={() => setColor('accent', undefined)}>强调色跟随全局</button>}
          {value?.base && <button type="button" className="text-button" onClick={() => setColor('base', undefined)}>底色跟随全局</button>}
        </div>}
        {setTheme && palette?.base && <button type="button" className="text-button palette-base-reset" onClick={() => setColor('base', undefined)}><RotateCcw size={12} aria-hidden="true" />恢复暖色底色</button>}
      </div>
      <figure className="palette-proof">
        <figcaption className="palette-group-title"><strong>实时预览</strong><span>保存后应用</span></figcaption>
        <div className="palette-previews">
          <PalettePreview palette={palette} mode="light" />
          <PalettePreview palette={palette} mode="dark" />
        </div>
      </figure>
    </div>
  </SettingsSection>
}
