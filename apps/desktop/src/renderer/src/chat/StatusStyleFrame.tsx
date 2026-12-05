import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import layoutCss from './status-layout.css?inline'
import controlsCss from './status-controls.css?inline'

// 文档骨架不插入设计内容。样式表作为文本节点传入，字段和控件仍由应用渲染。
const frameDocument = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<style>html { overflow: hidden; } html[data-scroll] { overflow: auto; } body { margin: 0; display: flow-root; font: 13px/1.5 var(--font-sans); color: var(--foreground); } :where(button) { border: 0; background: none; padding: 0; } .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } ${layoutCss}\r\n${controlsCss}</style>
</head><body></body></html>`
const themeVariables = ['--dialogue-foreground', '--surface', '--foreground', '--muted-foreground', '--border', '--primary', '--destructive', '--font-sans', '--font-character', '--font-mono', '--reading-font-dialogue', '--reading-font-code']

export type StatusChrome = { background: string; ink: string; border?: string }

export function StatusStyleFrame({ title, css, children, onChrome }: {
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
  return <>
    <iframe className="status-style-frame" title={title} ref={frame} sandbox="allow-same-origin" srcDoc={frameDocument}
      onLoad={(event) => setDoc(event.currentTarget.contentDocument)} />
    {doc && createPortal(<style>{css}</style>, doc.head)}
    {doc && createPortal(children, doc.body)}
  </>
}
