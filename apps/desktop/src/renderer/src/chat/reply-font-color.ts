import type { Element, Root } from 'hast'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { type Options } from 'rehype-sanitize'

const hexColor = '#(?:[0-9a-f]{3}|[0-9a-f]{6})'
const fontOpening = /^<font(?=[\s/>])/i
const coloredFontOpening = new RegExp(`^<font\\s+color\\s*=\\s*(["']?)${hexColor}\\1\\s*>$`, 'i')
const fontClosing = /^<\/font\s*>$/i

type RawHtml = Extract<Element['children'][number], { type: 'raw' }>

function onlyPairedFontColors() {
  return function transform(tree: Root) {
    function filter(parent: Root | Element) {
      const openings: { index: number; node: RawHtml }[] = []
      // 原始 HTML 默认按文本显示。只恢复当前 Markdown 容器内配对成功的颜色标签。
      parent.children.forEach((child, index) => {
        if (child.type === 'element') filter(child)
        if (child.type !== 'raw') return
        parent.children[index] = { type: 'text', value: child.value, position: child.position }
        if (fontOpening.test(child.value)) openings.push({ index, node: child })
        else if (fontClosing.test(child.value)) {
          const opening = openings.pop()
          if (opening && coloredFontOpening.test(opening.node.value)) {
            parent.children[opening.index] = opening.node
            parent.children[index] = child
          }
        }
      })
    }
    filter(tree)
  }
}

// 只保留 Markdown/GFM 生成的元素和属性，额外允许 font 的十六进制 color。
const schema: Options = {
  tagNames: ['a', 'blockquote', 'br', 'code', 'del', 'em', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'img', 'input', 'li', 'ol', 'p', 'pre', 'section', 'strong', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul'],
  attributes: {
    a: ['href', 'title', 'id', 'ariaDescribedBy', 'ariaLabel', 'dataFootnoteBackref', 'dataFootnoteRef', ['className', 'data-footnote-backref']],
    code: [['className', /^language-./]],
    font: [['color', new RegExp(`^${hexColor}$`, 'i')]],
    h2: ['id', ['className', 'sr-only']],
    img: ['src', 'alt', 'title'],
    input: ['checked', ['disabled', true], ['type', 'checkbox']],
    li: ['id', ['className', 'task-list-item']],
    ol: ['start', ['className', 'contains-task-list']],
    section: ['dataFootnotes', ['className', 'footnotes']],
    td: [['align', 'left', 'center', 'right']],
    th: [['align', 'left', 'center', 'right']],
    ul: [['className', 'contains-task-list']],
  },
  protocols: { href: ['http', 'https'], src: ['http', 'https'] },
}

export const replyFontColorPlugins = [onlyPairedFontColors, rehypeRaw, [rehypeSanitize, schema]] satisfies NonNullable<import('react-markdown').Options['rehypePlugins']>
