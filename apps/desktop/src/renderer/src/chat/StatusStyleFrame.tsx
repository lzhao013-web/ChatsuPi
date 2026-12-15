import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { imageAssetIdSchema } from '@chatsupi/core/appearance'
import type { ContentSnapshot, DisplayResource } from '@chatsupi/core/entity-content'
import { imageUrl } from './Appearance'
import { createPortal } from 'react-dom'
import themeCss from './status-theme.css?inline'
import layoutCss from './status-layout.css?inline'
import controlsCss from './status-controls.css?inline'

// 仅旧模板使用组件样式。自定义模板共享主题变量和容器，设计 CSS 作为文本节点单独插入。
const legacyCss = `body { font: 13px/1.5 var(--font-sans); color: var(--foreground); }
:where(button) { border: 0; background: none; padding: 0; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
${layoutCss}\n${controlsCss}`
const frameDocument = (images: string, audio: string, custom: boolean) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: ${images}; media-src ${audio || "'none'"}; base-uri 'none'; form-action 'none'">
<style>html { overflow: hidden; } html[data-scroll] { overflow: auto; } :where(body) { margin: 0; display: flow-root; }
${themeCss}\n${custom ? '' : legacyCss}</style>
</head><body></body></html>`
const themeVariables = ['--dialogue-foreground', '--surface', '--foreground', '--muted-foreground', '--border', '--input-border', '--primary', '--danger', '--font-sans', '--font-character', '--font-mono', '--reading-font-dialogue', '--reading-font-code']

export function StatusStyleFrame({ title, css, custom, sources, resources, children }: {
  custom: boolean
  resources?: readonly DisplayResource[]
  sources?: ContentSnapshot
  title: string; css: string; children: ReactNode
}) {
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
    const resize = new ResizeObserver(() => {
      if (!host.clientWidth) {
        host.removeAttribute('data-frame-sized')
        return
      }
      const height = doc.body.getBoundingClientRect().height
      host.style.height = `${Math.ceil(height)}px`
      doc.documentElement.toggleAttribute('data-scroll', height > host.clientHeight + 1)
      host.toggleAttribute('data-frame-sized', true)
    })
    resize.observe(doc.body)
    resize.observe(host)
    return () => {
      resize.disconnect(); theme.disconnect()
      host.removeAttribute('data-frame-sized')
    }
  }, [doc])
  // 仅允许本面板已解析的图片，不向自定义 CSS 开放整个素材协议。
  const permitted = [...Object.values(sources ?? {}), ...resources?.map(r => r.content) ?? []]
  const audio = [...new Set(permitted.flatMap(item => 'kind' in item && item.kind === 'audio' && imageAssetIdSchema.safeParse(item.value).success ? [`chatsupi-audio://local/asset/${item.value}.wav`] : []))].sort().join(' ')
  const images = [...new Set(permitted.flatMap(item => 'kind' in item && item.kind === 'image' && imageAssetIdSchema.safeParse(item.value).success ? [imageUrl(item.value)] : []))].sort().join(' ')
  return <div className={custom || css.trim() ? 'status-style-shell' : 'status-style-shell is-default-surface'}>
    <iframe className="status-style-frame" title={title} ref={frame} sandbox="allow-same-origin" srcDoc={frameDocument(images, audio, custom)}
      onLoad={(event) => setDoc(event.currentTarget.contentDocument)} />
    {doc && createPortal(<style>{css}</style>, doc.head)}
    {doc && createPortal(children, doc.body)}
  </div>
}
