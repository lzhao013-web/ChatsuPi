import type { Element, Root } from 'hast'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import remarkRehype from 'remark-rehype'
import { findDialogueSpans } from '../../shared/dialogue'
import { replyFontColorPlugins } from '../../shared/reply-font-color'

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkBreaks).use(remarkRehype, { allowDangerousHtml: true }).freeze()
const modelMarkdown = markdown().use(replyFontColorPlugins).freeze()
const skip = new Set(['pre', 'code', 'a', 'img', 'input', 'section'])
const block = new Set(['p', 'li', 'blockquote', 'ol', 'ul', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'br'])

export function speechVisibleText(text: string, allowFontColor: boolean): string {
  if (text.length > 32_000) throw new Error('显示正文超过 32000 字符，无法自动提取台词。请手动填写需要朗读的部分。')
  const parser = allowFontColor ? modelMarkdown : markdown
  const tree = parser.runSync(parser.parse(text)) as Root
  const walk = (node: Root | Element | Root['children'][number]): string => {
    if (node.type === 'text') return node.value
    if (node.type === 'raw') return ''
    if (node.type === 'root') return node.children.map(walk).join('')
    if (node.type !== 'element' || skip.has(node.tagName)) return ''
    const inner = node.children.map(walk).join('')
    return block.has(node.tagName) ? `\n${inner}\n` : inner
  }
  return walk(tree).trim()
}

export function extractDialogue(text: string, allowFontColor: boolean): string {
  return speechPassages(text, allowFontColor).text
}

export function speechPassages(text: string, allowFontColor: boolean) {
  const fullText = speechVisibleText(text, allowFontColor)
  const collected: string[] = []
  for (const line of fullText.split('\n')) {
    for (const { start, end } of findDialogueSpans(line)) {
      const dialogue = line.slice(start + 1, end - 1).replace(/<\/?[a-z][^>]*>/gi, '').trim()
      if (dialogue) collected.push(dialogue)
    }
  }
  return { text: collected.join('\n'), fullText }
}
