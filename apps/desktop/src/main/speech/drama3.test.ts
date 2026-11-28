import { describe, expect, it } from 'vitest'
import { planDramaSpeech, splitDramaPart } from './drama3'

describe('Drama 3 台词切分', () => {
  it('连续短句和问答保持在一段，并随台词长度增加输出预算', () => {
    const short = planDramaSpeech('别动。听见了吗？门外有人。', 20, 65)
    const long = planDramaSpeech('别动。听见了吗？门外有人。先把灯关掉，然后坐到窗户旁边，我们得想个办法。', 20, 65)
    expect(short).toHaveLength(1)
    expect(long).toHaveLength(1)
    expect(long[0].maxTokens).toBeGreaterThan(short[0].maxTokens)
  })

  it('接近预算时优先保留整段对白，参考更长时不使用更大的单段预算', () => {
    const first = '“昨晚我绕过街角，沿着河堤走了很久，直到看见远处车站的灯。走到门口时，发现里面已经没人了。”'
    const second = '“我原本想沿路返回，但又隐约听到栏杆后面有人喊我。声音很轻，我停了一会儿才听清。”'
    const text = `${first}\n\n${second}\n\n${first}`
    const parts = planDramaSpeech(text, 20, 60)
    expect(parts[0].text).toBe(`${first}\n\n`)
    expect(parts.map((part) => part.text).join('')).toBe(text)
    const shorterReference = planDramaSpeech(text, 5, 20)
    expect(shorterReference.length).toBeLessThanOrEqual(parts.length)
  })

  it('可在长句的分句或词间切，不拆小数、英文单词或表演标签', () => {
    const cue = '等列车时听到了 [very softly] 和 Night-Train 的广播，时刻表写着 19:30，票价是 3.14 元，'
    const text = cue.repeat(9) + '然后我坐下了。'
    const parts = planDramaSpeech(text, 25, 60)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.map((part) => part.text).join('')).toBe(text)
    for (const needle of ['[very softly]', 'Night-Train', '19:30', '3.14']) {
      expect(parts.reduce((count, part) => count + part.text.split(needle).length - 1, 0)).toBe(9)
    }
    expect(parts.every((part) => !/^[，、。]/u.test(part.text.trim()) && !/\[very softly\]$/u.test(part.text.trim()))).toBe(true)
  })

  it('失败时优先在中间的自然断点切成两段，极短台词不硬拆', () => {
    const text = '我去车站看看还有没有末班车。你留在这里等我回来。'
    const [part] = planDramaSpeech(text, 20, 65)
    const split = splitDramaPart(part)!
    expect(split.map((part) => part.text)).toEqual(['我去车站看看还有没有末班车。', '你留在这里等我回来。'])
    expect(split.every((piece) => piece.maxTokens < part.maxTokens)).toBe(true)
    expect(splitDramaPart(planDramaSpeech('快走！', 20, 65)[0])).toBeUndefined()
  })
})
