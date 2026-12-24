import { unified } from 'unified'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'

const parser = unified().use(remarkParse).use(remarkGfm).freeze()
const minChunk = 768

export interface MarkdownStream {
  text: string
  sealed: string[]
  offset: number
  checked: number
}

// 只在流式尾部积累到一块时检查边界。顶层语法树能区分真正的段间空行和列表、代码块内部的空行。
export function advanceMarkdown(text: string, previous?: MarkdownStream): MarkdownStream {
  const initial = { text, sealed: [], offset: 0, checked: 0 }
  // 后补的引用定义或脚注可能改变前文。每次独立解析还会吞掉块首的 BOM。
  if (text.includes(']:') || text.includes('\uFEFF')) return initial
  const base = previous && text.startsWith(previous.text) ? previous : initial
  const next = { ...base, text }
  if (text.length - base.checked < minChunk) return next
  next.checked = text.length
  const tail = text.slice(base.offset)
  if (!/\n\r?\n/.test(tail)) return next
  const lastLine = tail.lastIndexOf('\n')
  const { children } = parser.parse(tail)
  // 行内颜色只在各自容器内配对。独占一段的颜色标签则可能跨越多个顶层节点。
  if (children.some(node => node.type === 'html' && /^<\/?font\b/i.test(node.value))) return next
  for (let i = children.length - 1; i > 0; i--) {
    const start = children[i].position?.start
    if (!start || start.offset === undefined) continue
    const cut = start.offset
    if (cut < minChunk) break
    // 下一块从行首开始，且首行已收完，避免仍在输入的列表标记改变前一块的归属。
    if (start.column !== 1 || cut >= lastLine || !/\n\r?\n$/.test(tail.slice(cut - 3, cut))) continue
    next.sealed = [...base.sealed, tail.slice(0, cut)]
    next.offset += cut
    break
  }
  return next
}
