import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MarkdownContent } from './MarkdownContent'
import { externalHttpUrl } from '../../../shared/external-url'

const render = (text: string) => renderToStaticMarkup(createElement(MarkdownContent, { text }))

describe('聊天 Markdown 渲染边界', () => {
  it('启用 GFM 与聊天换行，但不把 HTML、危险链接或远程图片作为活动内容插入', () => {
    const html = render([
      '# 标题', '', '第一行\n第二行 **强调**', '', '| 名称 | 值 |', '| --- | --- |', '| 资料 | `ok` |', '',
      '[文档](https://example.com/docs) [脚本](javascript:alert%281%29) [本地文件](file:///C:/secret.txt)', '',
      '![示意图](https://images.example/track.png)', '', '<img src=x onerror="window.mdInjected=1">', '', '<script>window.mdInjected=1</script>',
    ].join('\n'))
    expect(html).toContain('<h1>标题</h1>')
    expect(html).toContain('<strong>强调</strong>')
    expect(html).toContain('<br/>')
    expect(html).toContain('<table>')
    expect(html).toContain('<code>ok</code>')
    expect(html).toContain('href="https://example.com/docs" target="_blank" rel="noopener noreferrer"')
    expect(html).toContain('图片：示意图')
    expect(html).not.toMatch(/<(?:img|script)\b|href="(?:javascript|file):/)
    expect(html).toContain('&lt;img')
    expect(html).toContain('&lt;script&gt;')
  })
  it.each(['javascript:alert(1)', 'data:text/html,<script>1</script>', 'file:///C:/secret.txt', 'mailto:user@example.com', 'ftp://example.com/file', '/local-path', '#anchor'])('外链边界拒绝 %s', (url) => {
    expect(externalHttpUrl(url)).toBeUndefined()
  })
  it('HTTP(S) 链接经 URL 规范化后交给系统浏览器', () => {
    expect(externalHttpUrl('https://example.com/docs?q=markdown#code')).toBe('https://example.com/docs?q=markdown#code')
    expect(externalHttpUrl('HTTP://example.com')).toBe('http://example.com/')
  })
  it('为正文中的中文引号对白包裹 dialogue-text 样式，且不拆分代码块内容', () => {
    const html = render('🐽认真想了想：“火星啊……有点远。”随后补充，`“代码内引号不拆分”`。')
    expect(html).toContain('<span class="dialogue-text">“火星啊……有点远。”</span>')
    expect(html).toContain('<code>“代码内引号不拆分”</code>')
  })
})
