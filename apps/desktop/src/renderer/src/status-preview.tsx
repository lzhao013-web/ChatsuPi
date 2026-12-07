import { createRoot } from 'react-dom/client'
import { statusValues, type StatusPanel, type StatusPreviewSurface, type StatusPreviewTheme } from '@chatsupi/core/status-panel'
import { StatusPanelContent } from './chat/StatusPanel'
import { StatusActionList, statusReplyActionTrial } from './chat/StatusActions'
import './style.css'

const root = document.getElementById('root')!

// 隐藏预览页没有 preload，只接收设计和主题，从不接收会话状态或实体绑定。
async function previewStatusPanel(design: StatusPanel, theme: StatusPreviewTheme): Promise<StatusPreviewSurface[]> {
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
  return new Promise(resolve => {
    const measure = () => {
      const frames = Array.from(root.querySelectorAll('iframe'))
      const panels = frames.map(frame => frame.contentDocument?.querySelector('[data-layout-root]'))
      if (frames.length !== 2 || panels.some(panel => !panel)) { requestAnimationFrame(measure); return }
      resolve(frames.map((frame, index) => {
        const { x, y, width, height: visibleHeight } = frame.getBoundingClientRect()
        const panel = panels[index]!
        const body = frame.contentDocument!.body
        return { x, y, width, height: Math.ceil(body.getBoundingClientRect().height), visibleHeight,
          overflowPixels: Math.max(0, panel.scrollWidth - panel.clientWidth, body.scrollWidth - frame.clientWidth) }
      }))
    }
    requestAnimationFrame(measure)
  })
}

Object.assign(window, { previewStatusPanel })
