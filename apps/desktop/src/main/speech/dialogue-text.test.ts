import { describe, expect, it } from 'vitest'
import { extractDialogue } from './dialogue-text'

describe('角色语音台词提取', () => {
  it('按正文顺序读闭合台词，忽略旁白、代码、链接和未闭合台词', () => {
    const reply = ['她轻轻推开门：“现在**可以**进来了。”', '', '- 「他说『别回头』。」', '- [“不读链接”](https://example.com) `“不读代码”`', '', '```txt', '“不读代码块”', '```', '他没有说话。', '“未闭合'].join('\n')
    expect(extractDialogue(reply, true)).toBe('现在可以进来了。\n他说『别回头』。')
  })

  it('台词里的颜色标记不进入合成，忽略 HTML 属性里的引号', () => {
    expect(extractDialogue('<font color="#abc">“你好。”</font> <unsafe title="静默">', true)).toBe('你好。')
  })

  it('没有台词时不回退到整段正文', () => {
    expect(extractDialogue('*叹气，然后离开。*\n没有对白。', false)).toBe('')
  })
})
