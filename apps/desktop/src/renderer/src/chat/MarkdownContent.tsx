import { Children, cloneElement, createContext, Fragment, isValidElement, memo, useContext, useLayoutEffect, useMemo, useRef, type ReactElement, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import { externalHttpUrl } from '../../../shared/external-url'
import { replyFontColorPlugins } from '../../../shared/reply-font-color'
import { findDialogueSpans, type DialogueSpan as Span } from '../../../shared/dialogue'
import { advanceMarkdown, type MarkdownStream } from './stream-markdown'

const plugins = [remarkGfm, remarkBreaks]
const opaqueTags = new Set(['code', 'pre', 'a'])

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

function renderDialogueBlock(children: ReactNode, allowUnclosedTrailing: boolean, progressive = false): ReactNode {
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
  const render = (seg: typeof segments[number], index: number) => seg.kind === 'br'
    ? [seg.node]
    : annotateSegment(seg.nodes, allowUnclosedTrailing && index === lastRunIndex, index)
  const linesPerBlock = 8
  if (!progressive || segments.length < linesPerBlock * 2) return segments.flatMap(render)

  // 只在 Markdown 已经生成的顶层换行处断开。块间换行替代该处的 br，保留选区的换行数。
  const blocks: ReactNode[] = []
  let lines: ReactNode[] = [], count = 1
  const flush = () => {
    blocks.push(<span key={blocks.length} className="prose-lines" style={{ containIntrinsicBlockSize: `auto ${count}lh` }}>{lines}</span>)
    lines = []
    count = 1
  }
  segments.forEach((seg, index) => {
    if (seg.kind === 'br') {
      if (count >= linesPerBlock && segments[index + 1]?.kind === 'run') { flush(); return }
      count++
    }
    for (const piece of render(seg, index)) lines.push(piece)
  })
  flush()
  return blocks
}

interface StreamState { streaming: boolean; trimmedEndOffset: number; progressive: boolean }
const idleStreamState: StreamState = { streaming: false, trimmedEndOffset: 0, progressive: false }
const MarkdownStreamContext = createContext<StreamState>(idleStreamState)

function isTrailingNode(stream: StreamState, node?: { position?: { end?: { offset?: number } } }) {
  return stream.streaming && (node?.position?.end?.offset === undefined || node.position.end.offset >= stream.trimmedEndOffset)
}

function DialogueParagraph({ children, node }: { children?: ReactNode; node?: { position?: { end?: { offset?: number } } } }) {
  const stream = useContext(MarkdownStreamContext)
  return <p>{renderDialogueBlock(children, isTrailingNode(stream, node), stream.progressive)}</p>
}

function DialogueListItem({ children, className, node }: { children?: ReactNode; className?: string; node?: { position?: { end?: { offset?: number } } } }) {
  const stream = useContext(MarkdownStreamContext)
  return <li className={className}>{renderDialogueBlock(children, isTrailingNode(stream, node))}</li>
}

// 保持组件表引用恒定，避免流式输出每帧重建 components 导致 react-markdown 反复重挂子树。
const markdownComponents: Components & { font: NonNullable<Components['span']> } = {
  p: DialogueParagraph,
  li: DialogueListItem,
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

type PartProps = { text: string; allowFontColor: boolean; streaming?: boolean; progressive?: boolean }
const MarkdownPart = memo(function MarkdownPart({ text, allowFontColor, streaming = false, progressive = false }: PartProps) {
  const trimmedEndOffset = streaming ? text.trimEnd().length : 0
  const streamState = useMemo<StreamState>(
    () => ({ streaming, trimmedEndOffset, progressive }),
    [streaming, trimmedEndOffset, progressive],
  )
  return <MarkdownStreamContext.Provider value={streamState}>
    <Markdown remarkPlugins={plugins} rehypePlugins={allowFontColor ? replyFontColorPlugins : undefined} components={markdownComponents} urlTransform={externalHttpUrl}>{text}</Markdown>
  </MarkdownStreamContext.Provider>
})

function StreamingMarkdown({ text, allowFontColor }: PartProps) {
  const committed = useRef<MarkdownStream | undefined>(undefined)
  const next = advanceMarkdown(text, committed.current)
  useLayoutEffect(() => { committed.current = next })
  return <>
    {next.sealed.map((part, i) => <Fragment key={i}><MarkdownPart text={part} allowFontColor={allowFontColor} />{'\n'}</Fragment>)}
    <MarkdownPart text={text.slice(next.offset)} allowFontColor={allowFontColor} streaming />
  </>
}

// 单段纯文本沿用相同的对白标注。含 Markdown 标点、换行或首尾空格时交给完整解析器。
const plainParagraph = /^[\p{L}\p{N} ，。？！、；：「」『』“”‘’（）…—,!]+$/u

export const MarkdownContent = memo(function MarkdownContent({
  text,
  className = 'message-text',
  streaming = false,
  allowFontColor = false,
  deferLayout = false,
}: {
  text: string
  className?: string
  streaming?: boolean
  allowFontColor?: boolean
  deferLayout?: boolean
}) {
  if (!streaming && text.trim() === text && plainParagraph.test(text)) {
    return <div className={`markdown-body ${className}`}><p>{renderDialogueBlock(text, false)}</p></div>
  }
  const progressive = deferLayout && !streaming && text.length >= 12_000
  return <div className={`markdown-body ${className}`} data-long-prose={progressive || undefined}>
    {streaming ? <StreamingMarkdown text={text} allowFontColor={allowFontColor} />
      : <MarkdownPart text={text} allowFontColor={allowFontColor} progressive={progressive} />}
  </div>
})
