import { createRoot } from 'react-dom/client'
import { statusValues, type StatusPanel, type StatusPreviewSurface, type StatusPreviewTheme } from '@chatsupi/core/status-panel'
import { StatusPanelContent } from './chat/StatusPanel'
import { StatusActionList, statusReplyActionTrial } from './chat/StatusActions'
import './style.css'

const root = document.getElementById('root')!

// 隐藏预览页没有 preload，只接收设计和主题，从不接收会话状态或实体绑定。
async function previewStatusPanel(design: StatusPanel, theme: StatusPreviewTheme, useImages: boolean) {
  const values = statusValues(design.fields)
  createRoot(root).render(<div className="palette-preview status-preview-stage" data-theme={theme}
    style={{ display: 'flex', gap: 16, padding: 8, alignItems: 'start' }}>
    {[640, 320].map(width => <div key={width} style={{ width, flex: 'none' }}>
      <StatusPanelContent design={design} values={values} name="样式复核" controls={{
        fixed: !!design.actions?.length && <StatusActionList design={design} values={values} preview locked={false} perform={() => {}} />,
        reply: statusReplyActionTrial(design, values, false),
      }} />
    </div>)}
  </div>)
  const frames = await new Promise<HTMLIFrameElement[]>(resolve => {
    const checkLayout = () => {
      const sized = Array.from(root.querySelectorAll<HTMLIFrameElement>('iframe[data-frame-sized]'))
      if (sized.length === 2 && sized.every(frame => frame.contentDocument?.querySelector('[data-layout-root]'))) resolve(sized)
      else requestAnimationFrame(checkLayout)
    }
    requestAnimationFrame(checkLayout)
  })
  // 动画帧回调在绘制前执行。跨过一轮绘制再截图，避免拿到只有背景的上一帧。
  if (useImages) await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  const surfaces: StatusPreviewSurface[] = frames.map(frame => {
    const { x, y, width, height: visibleHeight } = frame.getBoundingClientRect()
    const body = frame.contentDocument!.body
    const panel = body.querySelector('[data-layout-root]')!
    return { x, y, width, height: Math.ceil(body.getBoundingClientRect().height), visibleHeight,
      overflowPixels: Math.max(0, panel.scrollWidth - panel.clientWidth, body.scrollWidth - frame.clientWidth) }
  })
  return { surfaces, viewport: { width: window.innerWidth, height: window.innerHeight } }
}

Object.assign(window, { previewStatusPanel })
