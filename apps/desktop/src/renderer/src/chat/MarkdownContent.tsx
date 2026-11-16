import { memo } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import { externalHttpUrl } from '../../../shared/external-url'

const plugins = [remarkGfm, remarkBreaks]
const components: Components = {
  a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
  img: ({ src, alt }) => typeof src === 'string' && src
    ? <a className="markdown-image-link" href={src} target="_blank" rel="noopener noreferrer">图片：{alt || src}</a>
    : <span>{alt}</span>,
  table: ({ children }) => <div className="markdown-table"><table>{children}</table></div>,
}

export const MarkdownContent = memo(function MarkdownContent({ text, className = 'message-text' }: { text: string; className?: string }) {
  return <div className={`markdown-body ${className}`}><Markdown remarkPlugins={plugins} components={components} urlTransform={externalHttpUrl}>{text}</Markdown></div>
})
