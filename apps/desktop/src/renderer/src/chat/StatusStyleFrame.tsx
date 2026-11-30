import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import layoutCss from './status-layout.css?inline'

// 文档骨架不插入设计内容。样式表作为文本节点传入，字段和控件仍由应用渲染。
const frameDocument = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<style>body { margin: 0; display: flow-root; font: 13px/1.5 var(--font-sans); } button { border: 0; background: none; padding: 0; } ${layoutCss}</style>
</head><body></body></html>`
const themeVariables = ['--dialogue-foreground', '--surface', '--foreground', '--muted-foreground', '--border', '--font-sans', '--font-character', '--font-mono', '--reading-font-dialogue', '--reading-font-code']

export function StatusStyleFrame({ title, css, children }: { title: string; css: string; children: ReactNode }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [doc, setDoc] = useState<Document | null>(null)
  useLayoutEffect(() => {
    const host = frame.current
    if (!doc || !host) return
    const syncTheme = () => {
      const style = getComputedStyle(host)
      doc.documentElement.dataset.theme = style.colorScheme
      doc.documentElement.style.colorScheme = style.colorScheme
      for (const key of themeVariables) doc.documentElement.style.setProperty(key, style.getPropertyValue(key))
    }
    syncTheme()
    const theme = new MutationObserver(syncTheme)
    for (let el = host.parentElement; el; el = el.parentElement) {
      theme.observe(el, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    }
    const resize = new ResizeObserver(() => { host.style.height = `${Math.ceil(doc.body.getBoundingClientRect().height)}px` })
    resize.observe(doc.body)
    return () => { resize.disconnect(); theme.disconnect() }
  }, [doc])
  return <>
    <iframe className="status-style-frame" title={title} ref={frame} sandbox="allow-same-origin" srcDoc={frameDocument}
      onLoad={(event) => setDoc(event.currentTarget.contentDocument)} />
    {doc && createPortal(<style>{css}</style>, doc.head)}
    {doc && createPortal(children, doc.body)}
  </>
}
