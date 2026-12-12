import type { VisualLook } from '@chatsupi/core/visuals'
import type { PortraitLayout } from '@chatsupi/core/appearance'
import { AssetImage } from './Appearance'
import './portrait-layer.css'

export function PortraitLayer({ id, layout, open, motion }: { motion?: VisualLook['motion']; id: string; layout: PortraitLayout; open?: () => void }) {
  if (layout.mode === 'sidecard') return null
  const style = { width: `${layout.width}%`, opacity: layout.opacity / 100 }
  const props = { className: 'portrait-layer', style, 'data-motion': motion, 'data-mode': layout.mode, 'data-side': layout.side }
  const image = <AssetImage key={`${id}:${motion}`} id={id} alt="" />
  return open && layout.mode === 'pinned'
    ? <button type="button" {...props} aria-label="查看实体侧卡" onClick={open}>{image}</button>
    : <div {...props} aria-hidden="true">{image}</div>
}
