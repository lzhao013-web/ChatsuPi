import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MarkdownContent } from './MarkdownContent'
import { externalHttpUrl } from '../../../shared/external-url'

const render = (text: string, streaming = false, allowFontColor = false) => renderToStaticMarkup(createElement(MarkdownContent, { text, streaming, allowFontColor }))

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
  it('在回复正文中按标签指定的颜色上色，并保留内部 Markdown', () => {
    const text = '<font color="#FFF0CB">身体 **发热**</font>，<FONT COLOR=\'#abc\'>脸也红了</FONT>。'
    expect(render(text, false, true)).toContain('<span class="reply-font-color" style="color:#FFF0CB">身体 <strong>发热</strong></span>，<span class="reply-font-color" style="color:#abc">脸也红了</span>。')
    expect(render(text)).toContain('&lt;font color=')
  })
  it('颜色模式下不渲染其他 HTML、额外属性、非法色值或代码中的标签', () => {
    const html = render([
      '<span style="color:red">红</span> <font color="#ABC" onclick="noop()">额外属性</font> <font color="red;display:none">非法色值</font>', '',
      '`<font color="#ABC">代码</font>`', '', '<img src="https://images.example/track.png">', '', '<script>noop()</script>',
    ].join('\n'), false, true)
    expect(html).not.toMatch(/<(?:span|font|img|script)\b/)
    expect(html).toContain('&lt;span')
    expect(html).toContain('额外属性&lt;/font&gt;')
    expect(html).toContain('非法色值&lt;/font&gt;')
    expect(html).toContain('<code>&lt;font')
    expect(html).toContain('&lt;img')
    expect(html).toContain('&lt;script&gt;')
  })
  it('流式回复仅在标签闭合后上色，不给后续正文着色', () => {
    const partial = '<font color="#FFF0CB">身体'
    expect(render(partial, true, true)).toContain('&lt;font color=')
    expect(render(`${partial}</font>恢复正常颜色`, true, true)).toContain('<span class="reply-font-color" style="color:#FFF0CB">身体</span>恢复正常颜色')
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
  it('半角双引号内沿用对白样式，空引号和半角单引号不把旁白连进去', () => {
    const html = render(`空串 ""，'旁白'。他说："Don't *go*." 她回答："好。"`)
    expect(html).toContain('<p>空串 &quot;&quot;，&#x27;旁白&#x27;。他说：<span class="dialogue-text">&quot;Don&#x27;t <em>go</em>.&quot;</span> 她回答：<span class="dialogue-text">&quot;好。&quot;</span></p>')
  })
  it('混用引号时保留外层对白，英寸符号不截断弯引号对白', () => {
    const html = render('"她说：「走吧。」" 他补充：“记得带 12" 的尺。”')
    expect(html).toContain('<span class="dialogue-text">&quot;她说：「走吧。」&quot;</span> 他补充：<span class="dialogue-text">“记得带 12&quot; 的尺。”</span>')
  })
  it.each([false, true])('代码、链接和 HTML 属性中的半角双引号不参与对白匹配（回复颜色：%s）', (allowFontColor) => {
    const html = render('`"code"` ["link"](https://example.com) <i title="a > b">注</i> "Hi"\n\n```txt\n"code block"\n```', false, allowFontColor)
    expect(html.match(/class="dialogue-text"/g)).toHaveLength(1)
    expect(html).toContain('<span class="dialogue-text">&quot;Hi&quot;</span>')
  })
  it('半角双引号只在流式末尾提前生效，闭合后旁白恢复普通样式', () => {
    const text = '前段 "没说完\n\n她说："等一下'
    expect(render(text)).not.toContain('dialogue-text')
    expect(render(text, true)).toContain('<p>前段 &quot;没说完</p>\n<p>她说：<span class="dialogue-text">&quot;等一下</span></p>')
    expect(render(`${text}。" 她停下了。`, true)).toContain('<span class="dialogue-text">&quot;等一下。&quot;</span> 她停下了。')
  })
  it('对白内部包含斜体、粗体或嵌套中文引号时保持连续对白包裹', () => {
    const html = render('他低声问：“不过，你……*真的*想跟我一起走吗？”又补充：“他说「别回头」。”')
    expect(html).toContain('<span class="dialogue-text">“不过，你……<em>真的</em>想跟我一起走吗？”</span>')
    expect(html).toContain('<span class="dialogue-text">“他说「别回头」。”</span>')
  })
  it('流式输出时对末尾未闭合左引号提前套用对白样式，非流式不误染未闭合引号', () => {
    const partial = '他抬头望向夜空：“今晚的风很轻'
    expect(render(partial, true)).toContain('<span class="dialogue-text">“今晚的风很轻</span>')
    expect(render(partial, false)).not.toContain('dialogue-text')
  })
  it('流式输出时仅末尾段落允许未闭合引号，前面已结束段落的孤立引号不误染', () => {
    const multi = '前段有个孤立左引号“未闭合\n\n后段正在流式吐字：“风很舒服'
    const html = render(multi, true)
    expect(html).toContain('<p>前段有个孤立左引号“未闭合</p>')
    expect(html).toContain('<span class="dialogue-text">“风很舒服</span>')
  })
})
