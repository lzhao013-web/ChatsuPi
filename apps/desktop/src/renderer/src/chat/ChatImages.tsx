import { useRef, useState } from 'react'
import { ImagePlus } from 'lucide-react'
import type { SessionChatState } from '@chatsupi/core/chat-contracts'
import { maxImageImportBytes } from '@chatsupi/core/appearance'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import { tooltipProps } from '../components/ui/tooltip'
import { AssetImage } from './Appearance'

export async function importImageFiles(files: File[], add: (ids: string[]) => void, report: (error: string) => void, pending: (busy: boolean) => void) {
  if (!files.length) return
  pending(true)
  try {
    const ids: string[] = []
    for (const file of files) {
      if (file.size > maxImageImportBytes) throw new Error(`「${file.name || '图片'}」超过 16 MiB，请缩小后再添加。`)
      ids.push(await window.chatsupiImages.importImage(new Uint8Array(await file.arrayBuffer())))
    }
    add(ids)
  } catch (cause) { report(cause instanceof Error ? cause.message : '图片导入失败。') }
  finally { pending(false) }
}

export function AttachImageButton({ add, report, pending, disabled = false }: { add: (ids: string[]) => void; report: (error: string) => void; pending: (busy: boolean) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const locked = busy || disabled
  async function attach(files: File[]) {
    setBusy(true)
    try { await importImageFiles(files, add, report, pending) }
    finally { setBusy(false) }
  }
  return <><button type="button" className="icon-button" aria-label="添加图片" title={locked ? '正在导入图片…' : '添加图片（支持粘贴或拖拽 PNG / JPEG）'} {...tooltipProps({ label: locked ? '正在导入图片…' : '添加图片', detail: locked ? undefined : '支持粘贴或拖拽', side: 'top' })} disabled={locked} onClick={() => input.current?.click()}><ImagePlus size={17} aria-hidden="true" /></button>
    <input ref={input} hidden type="file" aria-label="选择本地图片" multiple accept="image/png,image/jpeg" onChange={e => {
      const files = Array.from(e.target.files ?? []); e.target.value = ''; if (files.length) void attach(files)
    }} /></>
}

export function AttachToChat({ state, image, close, attach }: { state: SessionChatState; image: string; close: () => void; attach: (target: string) => void }) {
  const [target, setTarget] = useState(state.session.id)
  const others = state.sessions.filter(s => s.id !== state.session.id)
  return <Dialog title="附到对话" onClose={close} footer={<div className="app-dialog-actions">
    <Button type="button" variant="secondary" onClick={close}>取消</Button>
    <Button type="button" onClick={() => attach(target)}>加入草稿</Button>
  </div>}>
    <AssetImage id={image} alt="待附加的插画" className="attach-dialog-image" />
    <label>目标对话<select value={target} onChange={e => setTarget(e.target.value)}>
      <option value={state.session.id}>当前对话 · {state.session.title}</option>
      {state.guideEntityId && !state.sessions.some(s => s.sceneId === state.guideEntityId) && <option value="guide">ChatsuPi 向导</option>}
      {others.map(s => <option value={s.id} key={s.id}>{(s.kind === 'group' ? state.scenes : state.entities).find(e => e.id === s.sceneId)?.name} · {s.title}</option>)}
    </select></label>
  </Dialog>
}
