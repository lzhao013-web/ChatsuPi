import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { RuntimeRegexRule } from '../contracts/regex'
import { processRegex, stopRegexProcessing } from './execute'

const rule = (pattern: string, replacement = '', patch: Partial<RuntimeRegexRule> = {}): RuntimeRegexRule => ({
  id: randomUUID(), name: '规则', origin: '测试模块', enabled: true, pattern, replacement, flags: 'g', target: 'both', minDepth: null, maxDepth: null, ...patch,
})
async function run(text: string, rules: readonly RuntimeRegexRule[], scope = 'display', depth = 0, trace = false, milliseconds?: number) {
  return (await processRegex({ rules, items: [{ id: 'message', text, depth }], scope, trace }, milliseconds))[0]
}

const pathological = () => ['a'.repeat(20000) + '!', [rule('(a+)+$')]] as const

describe('正则处理', () => {
  it.each([
    ['ab ab', '(a)(b)', 'g', '$2$1:$&:$$:$0:$12'],
    ['abc', '(?<first>a)(b)?', '', '$<first>:$<missing>:$2:$3:$01'],
    ['abc abc', '(a)(x)?', 'g', "$`/$'/$2/$$"],
    ['🙂甲', '(?:)', 'gu', '-'], ['🙂甲', '(?:)', 'g', '-'],
    ['aaaa', '(a)\\1', 'g', 'X'], ['abc', '(?<=a)b', 'g', 'B'],
    ['aaa b', 'a', 'gy', 'X'], ['baaa', 'a', 'y', 'X'],
  ])('替换遵循原生字符串语义（%s / %s / %s）', async (text, pattern, flags, replacement) => {
    const expected = text.replace(new RegExp(pattern, flags), replacement)
    expect(await run(text, [rule(pattern, replacement, { flags })])).toMatchObject({ text: expected })
  })

  it('按顺序执行，显示与上下文独立，深度边界包含端点，每条消息重置正则状态', async () => {
    const rules = [rule('甲', '乙'), rule('乙', '丙', { target: 'display' }), rule('乙', '旧摘要', { target: 'context', minDepth: 2, maxDepth: 4 })]
    expect((await run('甲', rules)).text).toBe('丙')
    expect((await run('甲', rules, 'context', 1)).text).toBe('乙')
    expect((await run('甲', rules, 'context', 2)).text).toBe('旧摘要')
    expect((await run('甲', rules, 'context', 4)).text).toBe('旧摘要')
    expect((await run('甲', rules, 'context', 5)).text).toBe('乙')
    expect((await run('甲', [rule('甲', '乙', { enabled: false })])).text).toBe('甲')
    const result = await processRegex({ rules, scope: 'display', items: [{ id: 'a', text: '甲', depth: 0 }, { id: 'b', text: '甲', depth: 0 }], trace: true })
    expect(result.map((item) => item.text)).toEqual(['丙', '丙'])
    expect(result[0].steps[0]).toMatchObject({ before: '甲', after: '乙', matches: 1 })
  })

  it('表达式或标志无效时明确返回原文，不采用此前规则的部分结果', async () => {
    const result = await run('原文', [rule('原文', '中间结果'), rule('[', '丢弃')], 'context', 0, true)
    expect(result.text).toBe('原文'); expect(result.error).toContain('正则「测试模块 / 规则」')
    expect(result.steps[0].after).toBe('中间结果')
    expect((await run('原文', [rule('原文', 'X', { flags: 'gg' })])).error).toBeTruthy()
    expect((await run('原文', [rule('[', '', { target: 'display' })], 'context')).error).toBeUndefined()
  })

  it('仅使用显式超时，仍限制无限输出与输入规模', async () => {
    const result = await run(...pathological(), 'display', 0, false, 30)
    expect(result.error).toContain('超时（30 毫秒）')
    expect((await run('正常', [rule('正常', '成功')])).text).toBe('成功')
    expect((await run('a'.repeat(100), [rule('a', 'x'.repeat(65536))])).error).toContain('超过')
    await expect(run('a'.repeat(262145), [])).rejects.toThrow()
  })

  it('不设超时时慢正则不会阻塞其他任务，并可手动终止', async () => {
    let finished = false
    const slow = run(...pathological()).finally(() => { finished = true })
    try {
      expect((await run('A', [rule('A', 'B')])).text).toBe('B')
      expect(finished).toBe(false)
    } finally { stopRegexProcessing() }
    expect((await slow).error).toContain('已停止')
  })

  it('替换文本是数据，HTML、宏和脚本不会执行', async () => {
    const replacement = '<script>process.exit()</script>{{incvar::x}}'
    expect((await run('A', [rule('A', replacement)])).text).toBe(replacement)
  })
})
