import { useState } from 'react'
import { ImagePlus } from 'lucide-react'
import type { ChatState } from '@chatsupi/core/chat-contracts'
import { imageSources } from '@chatsupi/core/illustration'
import { Dialog } from '../components/ui/dialog'
import { Button, type ButtonVariant } from '../components/ui/button'
import { ResourceItem, SettingsSection } from '../components/ui/settings'
import { AssetImage, ImagePicker } from './Appearance'

function availableImages(state: ChatState) {
  const images = new Map<string, string>()
  for (const entity of state.entities) {
    for (const { id, name } of [...imageSources([], entity.appearance), ...entity.imageLibrary ?? []]) images.set(id, `${entity.name} · ${name}`)
    if (entity.appearance?.background) images.set(entity.appearance.background, `${entity.name} · 氛围背景`)
  }
  for (const r of state.replyResources ?? []) if (r.content.kind === 'image') images.set(r.content.value, r.label)
  for (const call of state.toolCalls) {
    const image = !('result' in call) ? call.configuration?.image : call.changePreview?.kind === 'configuration' ? call.changePreview.image : undefined
    if (image && !images.has(image.id)) images.set(image.id, `此前选过 · ${image.label}`)
  }
  return images
}

/** 只在工具请求图片时出现。输入框工具栏没有常驻入口。 */
export function LocalImagePicker({ state, choose, disabled = false, square = false, variant = 'secondary' }: {
  state: ChatState; choose: (id: string) => void; disabled?: boolean; square?: boolean; variant?: ButtonVariant
}) {
  const [open, setOpen] = useState(false)
  const select = (id: string) => { setOpen(false); choose(id) }
  const images = open ? availableImages(state) : null
  return <>
    <Button type="button" variant={variant} disabled={disabled} aria-haspopup="dialog" onClick={() => setOpen(true)}><ImagePlus size={15} aria-hidden="true" />选择图片</Button>
    {images && <Dialog title="选择配置用图片" onClose={() => setOpen(false)}>
      <div className="grid gap-3">
        <p className="hint">图片只用于本机配置，不发送给模型。选好后仍需确认修改。</p>
        <ImagePicker label="本机图片" value={null} change={id => { if (id) select(id) }} shape={square ? 'avatar' : 'portrait'} />
        {images.size > 0 && <SettingsSection title="已有图片">
          <div className="resource-list">{Array.from(images, ([id, name]) =>
            <ResourceItem key={id} onClick={() => select(id)}><span className="flex items-center gap-2"><AssetImage id={id} alt="" className="size-10 rounded object-contain" />{name}</span></ResourceItem>)}
          </div>
        </SettingsSection>}
      </div>
    </Dialog>}
  </>
}
