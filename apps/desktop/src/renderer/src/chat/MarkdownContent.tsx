import { Children, memo, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import { externalHttpUrl } from '../../../shared/external-url'

const plugins = [remarkGfm, remarkBreaks]
const hasDialogue = /[“「『][^”」』\n]+[”」』]/
const splitDialogue = /([“「『][^”」』\n]+[”」』])/g

function renderDialogue(children: ReactNode): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child !== 'string' || !hasDialogue.test(child)) return child
    return child.split(splitDialogue).map((part, index) =>
      index % 2 === 1 ? <span key={index} className="dialogue-text">{part}</span> : part,
    )
  })
}

const components: Components = {
  p: ({ children }) => <p>{renderDialogue(children)}</p>,
  li: ({ children, className }) => <li className={className}>{renderDialogue(children)}</li>,
  blockquote: ({ children }) => <blockquote>{renderDialogue(children)}</blockquote>,
  strong: ({ children }) => <strong>{renderDialogue(children)}</strong>,
  em: ({ children }) => <em>{renderDialogue(children)}</em>,
  a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
  img: ({ src, alt }) => typeof src === 'string' && src
    ? <a className="markdown-image-link" href={src} target="_blank" rel="noopener noreferrer">图片：{alt || src}</a>
    : <span>{alt}</span>,
  table: ({ children }) => <div className="markdown-table"><table>{children}</table></div>,
}

export const MarkdownContent = memo(function MarkdownContent({ text, className = 'message-text' }: { text: string; className?: string }) {
  return <div className={`markdown-body ${className}`}><Markdown remarkPlugins={plugins} components={components} urlTransform={externalHttpUrl}>{text}</Markdown></div>
})
