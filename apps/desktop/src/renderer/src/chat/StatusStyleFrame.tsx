import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { imageAssetIdSchema } from '@chatsupi/core/appearance'
import type { ContentSnapshot, DisplayResource } from '@chatsupi/core/entity-content'
import { imageUrl } from './Appearance'
import { createPortal } from 'react-dom'
import layoutCss from './status-layout.css?inline'
import controlsCss from './status-controls.css?inline'

// 文档骨架不插入设计内容。样式表作为文本节点传入，字段和控件仍由应用渲染。
const frameDocument = (images: string, audio: string) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: ${images}; media-src ${audio || "'none'"}; base-uri 'none'; form-action 'none'">
<style>html { overflow: hidden; } html[data-scroll] { overflow: auto; } body { margin: 0; display: flow-root; font: 13px/1.5 var(--font-sans); color: var(--foreground); } :where(button) { border: 0; background: none; padding: 0; } .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } ${layoutCss}\r\n${controlsCss}</style>
</head><body></body></html>`
const themeVariables = ['--dialogue-foreground', '--surface', '--foreground', '--muted-foreground', '--border', '--primary', '--destructive', '--font-sans', '--font-character', '--font-mono', '--reading-font-dialogue', '--reading-font-code']

export type StatusChrome = { background: string; ink: string; border?: string }

export function StatusStyleFrame({ title, css, sources, resources, children, onChrome }: {
  resources?: readonly DisplayResource[]
  sources?: ContentSnapshot
  title: string; css: string; children: ReactNode; onChrome?: (colors: StatusChrome | null) => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [doc, setDoc] = useState<Document | null>(null)
  useLayoutEffect(() => {
    const host = frame.current
    if (!doc || !host) return
    const panel = onChrome ? doc.querySelector('.status-panel-content') : null
    const syncChrome = () => {
      if (!onChrome) return
      const root = panel?.firstElementChild
      if (!root) { onChrome(null); return }
      // 未定义操作区配色的面板仍可沿用布局背景。
      const { backgroundColor, color, borderTopColor, borderTopStyle } = doc.defaultView!.getComputedStyle(root)
      onChrome(backgroundColor === 'rgba(0, 0, 0, 0)' ? null : {
        background: backgroundColor, ink: color, border: borderTopStyle !== 'none' ? borderTopColor : undefined,
      })
    }
    const syncTheme = () => {
      const style = getComputedStyle(host)
      doc.documentElement.dataset.theme = style.colorScheme
      doc.documentElement.style.colorScheme = style.colorScheme
      for (const key of themeVariables) doc.documentElement.style.setProperty(key, style.getPropertyValue(key))
      syncChrome()
    }
    syncTheme()
    const theme = new MutationObserver(syncTheme)
    for (let el = host.parentElement; el; el = el.parentElement) {
      theme.observe(el, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    }
    const resize = new ResizeObserver(() => {
      const height = doc.body.getBoundingClientRect().height
      host.style.height = `${Math.ceil(height)}px`
      doc.documentElement.toggleAttribute('data-scroll', height > host.clientHeight + 1)
      syncChrome()
    })
    resize.observe(doc.body)
    resize.observe(host)
    const colors = panel ? new MutationObserver(records => {
      if (records.some(({ target }) => target === panel || target === panel.firstElementChild)) syncChrome()
    }) : null
    if (panel) colors?.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] })
    return () => { resize.disconnect(); theme.disconnect(); colors?.disconnect() }
  }, [doc, css, onChrome])
  // 仅允许本面板已解析的图片，不向自定义 CSS 开放整个素材协议。
  const permitted = [...Object.values(sources ?? {}), ...resources?.map(r => r.content) ?? []]
  const audio = [...new Set(permitted.flatMap(item => 'kind' in item && item.kind === 'audio' && imageAssetIdSchema.safeParse(item.value).success ? [`chatsupi-audio://local/asset/${item.value}.wav`] : []))].sort().join(' ')
  const images = [...new Set(permitted.flatMap(item => 'kind' in item && item.kind === 'image' && imageAssetIdSchema.safeParse(item.value).success ? [imageUrl(item.value)] : []))].sort().join(' ')
  return <>
    <iframe className="status-style-frame" title={title} ref={frame} sandbox="allow-same-origin" srcDoc={frameDocument(images, audio)}
      onLoad={(event) => setDoc(event.currentTarget.contentDocument)} />
    {doc && createPortal(<style>{css}</style>, doc.head)}
    {doc && createPortal(children, doc.body)}
  </>
}
