import { type CSSProperties, type ReactNode } from 'react'
import type { EntityAppearance } from '@chatsupi/core/appearance'
import type { ImageLibrary } from '@chatsupi/core/illustration'
import { visualAssets, visualKeys, visualLabels, visualOptions, type VisualLook } from '@chatsupi/core/visuals'
import { paletteVariables } from '../../../shared/appearance-palette'
import { SettingSelect } from '../components/ui/settings'
import { AssetImage } from './Appearance'
import './visuals.css'

export function VisualAssetOptions({ assets }: { assets: ImageLibrary }) {
  return assets.map(a => <option key={a.id} value={a.id}>{[a.group, a.name, ...a.tags ?? []].filter(Boolean).join(' · ')}</option>)
}

export function LookFields({ value, library, change, extra, environment, keys = visualKeys }: {
  keys?: readonly (keyof VisualLook)[]; environment?: boolean; value: VisualLook; library: ImageLibrary
  change: (look: VisualLook) => void; extra?: (key: keyof VisualLook) => ReactNode
}) {
  const available = visualAssets(library)
  const patch = <K extends keyof VisualLook>(key: K, field: VisualLook[K]) => {
    const next = { ...value }
    if (field == null) delete next[key]
    else next[key] = field
    change(next)
  }
  return <div className="look-fields">{keys.map(key => {
    if (environment && (key === 'portrait' || key === 'motion')) return null
    const title = visualLabels[key]
    let input: ReactNode
    if (key === 'portrait' || key === 'background') {
      const id = value[key]?.$image
      input = <label>{title}<SettingSelect value={id ?? ''} onChange={e => patch(key, e.target.value ? { $image: e.target.value } : undefined)}>
        <option value="">{available.length ? '不指定' : '请先在外观中添加素材'}</option>
        {id && !available.some(a => a.id === id) && <option value={id}>素材不可用</option>}
        <VisualAssetOptions assets={available} />
      </SettingSelect></label>
    } else if (key === 'palette') {
      input = <div className="grid gap-1"><span>配色</span><div className="flex flex-wrap gap-2">{(['accent', 'base'] as const).map(k => {
        const color = value.palette?.[k], label = k === 'accent' ? '强调色' : '底色'
        return <div className="look-color" key={k}>
          <label><input type="color" aria-label={label} value={color ?? (k === 'accent' ? '#955c31' : '#f6f0e2')} onChange={e => patch(key, { ...value.palette, [k]: e.target.value })} />{color ? label : `选${label}`}</label>
          {color && <button type="button" className="text-button" aria-label={`清除${label}`} onClick={() => {
            const rest = { ...value.palette }; delete rest[k]; patch(key, Object.keys(rest).length ? rest : undefined)
          }}>×</button>}
        </div>
      })}</div></div>
    } else {
      input = <label>{title}<select value={value[key] ?? ''} onChange={e => patch(key, (e.target.value || undefined) as VisualLook[typeof key])}>
        <option value="">不指定</option>{Object.entries(visualOptions[key]).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
    }
    return <div className="grid min-w-0 content-start gap-1" key={key} data-field={key}>{input}{extra?.(key)}</div>
  })}</div>
}

export function VisualEffect({ effect }: Pick<VisualLook, 'effect'>) {
  if (!effect || effect === 'none') return null
  return <div className="visual-effect" data-effect={effect} aria-hidden="true">{Array.from({ length: 28 }, (_, i) => <i key={i} style={{
    left: `${(i * 37) % 103}%`, animationDelay: `${-i * 1.71}s`, '--pace': 1 + (i % 7) / 7, opacity: 0.22 + (i % 4) / 10,
  } as CSSProperties} />)}</div>
}

export function LookSample({ look, appearance }: { look: VisualLook; appearance?: EntityAppearance }) {
  const background = look.background?.$image ?? appearance?.background, portrait = look.portrait?.$image ?? appearance?.portrait
  return <div className="look-sample" data-transition={look.transition ?? 'fade'} style={paletteVariables({ ...appearance?.palette, ...look.palette }, 'light')}>
    {background && <AssetImage id={background} key={background} className="look-backdrop" alt="联动背景预览" />}
    <VisualEffect effect={look.effect} />
    <div><small>画面预览</small><p>远处的灯，亮了起来。</p></div>
    {portrait && <div className="look-character" data-motion={look.motion} key={`${portrait}:${look.motion}`}><AssetImage id={portrait} alt="联动立绘预览" /></div>}
  </div>
}
