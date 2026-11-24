import { Children, cloneElement, isValidElement, memo, useMemo, type ReactElement, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import { externalHttpUrl } from '../../../shared/external-url'
import { replyFontColorPlugins } from './reply-font-color'

const plugins = [remarkGfm, remarkBreaks]
const openToClose: Record<string, string> = { '"': '"', '“': '”', '「': '」', '『': '』' }
const literalTagWithAttributes = /<[a-z][\w-]*(?=\s)(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi
const opaqueTags = new Set(['code', 'pre', 'a'])

type Span = { start: number; end: number }

function isBreak(node: ReactNode): boolean {
  return isValidElement(node) && node.type === 'br'
}

function isOpaque(node: ReactNode): boolean {
  if (!isValidElement<{ node?: { tagName: string } }>(node)) return false
  const tag = typeof node.type === 'string' ? node.type : node.props.node?.tagName
  return tag !== undefined && opaqueTags.has(tag)
}

/** 收集单行逻辑段中可参与对白匹配的纯文本（跳过 code / pre / a）。 */
function collectSegmentText(nodes: ReactNode[]): string {
  let out = ''
  const walk = (node: ReactNode) => {
    if (typeof node === 'string') { out += node; return }
    if (typeof node === 'number') { out += String(node); return }
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (isValidElement<{ children?: ReactNode }>(node) && !isOpaque(node) && !isBreak(node)) {
      walk(node.props.children)
    }
  }
  for (const node of nodes) walk(node)
  return out
}

/** 计算单行对白区间，流式末尾允许引号尚未闭合。 */
function findDialogueSpans(text: string, allowUnclosed: boolean): Span[] {
  // Markdown 中按原文显示的标签也会出现在文本里。用等长空格屏蔽属性引号，不改变渲染偏移。
  text = text.replace(literalTagWithAttributes, (tag) => tag.replaceAll('"', ' '))
  const spans: Span[] = []
  let i = 0
  while (i < text.length) {
    const closeChar = openToClose[text[i]]
    if (!closeChar) { i++; continue }
    const start = i
    // 不同类型的弯引号和角引号可嵌套。对白内的半角双引号也可能是英寸符号，不另开一层。
    const stack = [closeChar]
    let j = i + 1
    let closedAt = -1
    while (j < text.length) {
      const ch = text[j]
      if (ch === '\n') break
      if (ch === stack[stack.length - 1]) {
        stack.pop()
        if (stack.length === 0) { closedAt = j; break }
      } else if (ch !== '"' && openToClose[ch] && openToClose[ch] !== stack[stack.length - 1]) {
        stack.push(openToClose[ch])
      }
      j++
    }
    if (closedAt !== -1) {
      if (closedAt > start + 1) spans.push({ start, end: closedAt + 1 })
      i = closedAt + 1
    } else if (allowUnclosed && j === text.length && text.length > start + 1) {
      spans.push({ start, end: text.length })
      break
    } else {
      i++
    }
  }
  return spans
}

function spanContains(spans: Span[], start: number, end: number): boolean {
  return end > start && spans.some((span) => span.start <= start && span.end >= end)
}

function spanOverlaps(spans: Span[], start: number, end: number): boolean {
  return end > start && spans.some((span) => span.start < end && span.end > start)
}

type AnnotatedPiece = { dialogue: boolean; node: ReactNode }

function measureNodeLength(node: ReactNode): number {
  if (typeof node === 'string') return node.length
  if (typeof node === 'number') return String(node).length
  if (Array.isArray(node)) return node.reduce((sum, item) => sum + measureNodeLength(item), 0)
  if (isValidElement<{ children?: ReactNode }>(node) && !isOpaque(node) && !isBreak(node)) {
    return measureNodeLength(node.props.children)
  }
  return 0
}

function mergeDialoguePieces(pieces: AnnotatedPiece[], keyPrefix: string): ReactNode[] {
  const result: ReactNode[] = []
  let buffer: ReactNode[] = []
  let groupIndex = 0
  const flush = () => {
    if (!buffer.length) return
    result.push(<span key={`${keyPrefix}-d-${groupIndex++}`} className="dialogue-text">{buffer.length === 1 ? buffer[0] : buffer}</span>)
    buffer = []
  }
  for (const piece of pieces) {
    if (piece.dialogue) buffer.push(piece.node)
    else { flush(); result.push(piece.node) }
  }
  flush()
  return result
}

function annotateSegment(nodes: ReactNode[], allowUnclosed: boolean, segmentIndex: number): ReactNode[] {
  const spans = findDialogueSpans(collectSegmentText(nodes), allowUnclosed)
  if (!spans.length) return nodes

  let offset = 0
  let pieceKey = 0

  const transformNode = (node: ReactNode): AnnotatedPiece[] => {
    if (typeof node === 'string' || typeof node === 'number') {
      const value = String(node)
      const start = offset
      const end = start + value.length
      offset = end
      if (!spanOverlaps(spans, start, end)) return [{ dialogue: false, node }]
      if (spanContains(spans, start, end)) return [{ dialogue: true, node: value }]
      const out: AnnotatedPiece[] = []
      let cursor = start
      for (const span of spans) {
        if (span.end <= cursor) continue
        if (span.start >= end) break
        if (span.start > cursor) {
          out.push({ dialogue: false, node: value.slice(cursor - start, span.start - start) })
        }
        const sliceStart = Math.max(cursor, span.start)
        const sliceEnd = Math.min(end, span.end)
        if (sliceEnd > sliceStart) {
          out.push({ dialogue: true, node: value.slice(sliceStart - start, sliceEnd - start) })
        }
        cursor = sliceEnd
      }
      if (cursor < end) {
        out.push({ dialogue: false, node: value.slice(cursor - start) })
      }
      return out
    }
    if (Array.isArray(node)) {
      return node.flatMap(transformNode)
    }
    if (isValidElement<{ children?: ReactNode }>(node)) {
      if (isOpaque(node) || isBreak(node)) return [{ dialogue: false, node }]
      const len = measureNodeLength(node.props.children)
      const start = offset
      const end = start + len
      if (!spanOverlaps(spans, start, end)) {
        offset = end
        return [{ dialogue: false, node }]
      }
      if (spanContains(spans, start, end)) {
        offset = end
        const keyed = node.key !== null ? node : cloneElement(node as ReactElement, { key: `n-${segmentIndex}-${pieceKey++}` })
        return [{ dialogue: true, node: keyed }]
      }
      const childPieces = Children.toArray(node.props.children).flatMap(transformNode)
      const merged = mergeDialoguePieces(childPieces, `c-${segmentIndex}-${pieceKey++}`)
      const cloned = cloneElement(node as ReactElement<{ children?: ReactNode }>, {
        key: node.key ?? `el-${segmentIndex}-${pieceKey++}`,
      }, merged)
      return [{ dialogue: false, node: cloned }]
    }
    return [{ dialogue: false, node }]
  }

  const pieces = nodes.flatMap(transformNode)
  return mergeDialoguePieces(pieces, `s-${segmentIndex}`)
}

function renderDialogueBlock(children: ReactNode, allowUnclosedTrailing: boolean): ReactNode {
  const flat = Children.toArray(children)
  if (!flat.length) return children
  const segments: ({ kind: 'run'; nodes: ReactNode[] } | { kind: 'br'; node: ReactNode })[] = []
  let current: ReactNode[] = []
  for (const child of flat) {
    if (isBreak(child)) {
      if (current.length) { segments.push({ kind: 'run', nodes: current }); current = [] }
      segments.push({ kind: 'br', node: child })
    } else {
      current.push(child)
    }
  }
  if (current.length) segments.push({ kind: 'run', nodes: current })

  const lastRunIndex = segments.reduce((last, seg, index) => seg.kind === 'run' ? index : last, -1)
  return segments.flatMap((seg, index) =>
    seg.kind === 'br'
      ? [seg.node]
      : annotateSegment(seg.nodes, allowUnclosedTrailing && index === lastRunIndex, index),
  )
}

function createComponents(streaming: boolean, trimmedEndOffset: number): Components & { font: NonNullable<Components['span']> } {
  const isTrailingNode = (node?: { position?: { end?: { offset?: number } } }) =>
    streaming && (node?.position?.end?.offset === undefined || node.position.end.offset >= trimmedEndOffset)

  return {
    p: ({ children, node }) => <p>{renderDialogueBlock(children, isTrailingNode(node))}</p>,
    li: ({ children, className, node }) => <li className={className}>{renderDialogueBlock(children, isTrailingNode(node))}</li>,
    blockquote: ({ children }) => <blockquote>{children}</blockquote>,
    a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
    img: ({ src, alt }) => typeof src === 'string' && src
      ? <a className="markdown-image-link" href={src} target="_blank" rel="noopener noreferrer">图片：{alt || src}</a>
      : <span>{alt}</span>,
    table: ({ children }) => <div className="markdown-table"><table>{children}</table></div>,
    font: ({ children, node }) => typeof node?.properties.color === 'string'
      ? <span className="reply-font-color" style={{ color: node.properties.color }}>{children}</span>
      : <>{children}</>,
  }
}

export const MarkdownContent = memo(function MarkdownContent({
  text,
  className = 'message-text',
  streaming = false,
  allowFontColor = false,
}: {
  text: string
  className?: string
  streaming?: boolean
  allowFontColor?: boolean
}) {
  const trimmedEndOffset = text.trimEnd().length
  const components = useMemo(() => createComponents(streaming, trimmedEndOffset), [streaming, trimmedEndOffset])
  return <div className={`markdown-body ${className}`}><Markdown remarkPlugins={plugins} rehypePlugins={allowFontColor ? replyFontColorPlugins : undefined} components={components} urlTransform={externalHttpUrl}>{text}</Markdown></div>
})
