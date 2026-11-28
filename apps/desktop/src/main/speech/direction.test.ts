import { describe, expect, it } from 'vitest'
import { applyDirections } from './direction'

function appliedText(text: string, output: string): string {
  const result = applyDirections(text, output)
  if (!result.ok) throw new Error(result.failure.message)
  return result.text
}

function expectSkippedTag(text: string, output: string, reason: string): void {
  expect(applyDirections(text, output)).toEqual({
    ok: true, text, warning: { phase: 'skipped', reasons: [expect.stringContaining(reason)], rawReply: output },
  })
}

function expectInsertionFailure(text: string, output: string, message: string): void {
  expect(applyDirections(text, output)).toMatchObject({
    ok: false, failure: { phase: 'insertion', message: expect.stringContaining(message), rawReply: output },
  })
}

describe('表演指导只插入标签', () => {
  it('在指定行内插入多个标签，保留原来的文字、空格、换行和标点', () => {
    const text = '你来了。  那就进来吧。\n  再等一下……我有话问你。'
    const result = appliedText(text, JSON.stringify([
      { line: 2, before: '我有话问你。', tag: '[sighs]' },
      { line: 1, before: '你来了。', tag: '[平静地说]' },
      { line: 1, before: '那就进来吧。', tag: '[压低声音]' },
    ]))
    expect(result).toBe('[平静地说]你来了。  [压低声音]那就进来吧。\n  再等一下……[sighs]我有话问你。')
    expect(result.replace(/\[[^\]]+\]/gu, '')).toBe(text)
  })

  it('接受不加指导或带 JSON 代码围栏的回复', () => {
    expect(appliedText('你好', '[]')).toBe('你好')
    expect(appliedText('你好', '```json\n[{"line":1,"before":"你好","tag":"[小声]"}]\n```')).toBe('[小声]你好')
  })

  it('跳过空标签，不影响其他有效指导，也不把空标签送去合成', () => {
    const text = '你好。\n快进来。'
    const empty = ['', '   ', '[]', '[  ]'].map((tag) => ({ line: 99, before: '不会查找这一行', tag }))
    expect(appliedText(text, JSON.stringify(empty))).toBe(text)
    expect(appliedText(text, JSON.stringify([...empty, { line: 2, before: '快进来。', tag: '[轻声]' }]))).toBe('你好。\n[轻声]快进来。')
  })

  it('允许单独分配说话人，保留未确认的台词，不写入说话人标记', () => {
    const cast = [{ id: 'primary', name: '主角', aliases: '' }, { id: 'second', name: '配角', aliases: '路人' }]
    const text = '你来晚了。\n电车停了。\n那就走吧。'
    expect(applyDirections(text, JSON.stringify([
      { line: 1, speakerId: 'primary' },
      { line: 2, speakerId: 'second', before: '电车', tag: '[无奈]' },
      { line: 3, speakerId: null },
    ]), cast)).toEqual({ ok: true, text: '你来晚了。\n[无奈]电车停了。\n那就走吧。', speakerIds: ['primary', 'second', null] })
  })

  it.each([
    [{ line: 2, speakerId: '陌生人' }],
    [{ line: 2, speakerId: 123 }],
    [{ line: 2, speakerId: 'primary' }, { line: 2, speakerId: 'second' }, { line: 2, speakerId: 'primary' }],
    [{ line: 9, speakerId: 'primary' }, { line: '2', speakerId: 'second' }],
  ])('单行说话人无效或冲突时保留其他行的匹配：%j', (...unmatched) => {
    const cast = [{ id: 'primary', name: '主角', aliases: '' }, { id: 'second', name: '配角', aliases: '' }]
    const text = '你来晚了。\n电车停了。\n那就走吧。'
    expect(applyDirections(text, JSON.stringify([
      { line: 1, speakerId: 'primary' }, ...unmatched,
      { line: 3, speakerId: 'second', before: '那就走吧。', tag: '[轻声]' },
    ]), cast)).toEqual({ ok: true, text: '你来晚了。\n电车停了。\n[轻声]那就走吧。', speakerIds: ['primary', null, 'second'] })
  })

  it('跳过单条错误指导，保留同一行及其他行的有效标签与说话人', () => {
    const text = '你好。快进来。\n等一等。'
    const cast = [{ id: 'primary', name: '主角', aliases: '' }, { id: 'second', name: '配角', aliases: '' }]
    const output = JSON.stringify([
      { line: 1, speakerId: 'primary', before: '不在这行', tag: '[轻声]' },
      { line: 1, before: '快进来。', tag: '[略快]' },
      { line: 2, speakerId: 'second', before: '等一等。', tag: '[压低声音]' },
      { line: 2, before: '等一等。', tag: '[压低声音]多读一句' },
    ])
    expect(applyDirections(text, output, cast)).toEqual({
      ok: true, text: '你好。[略快]快进来。\n[压低声音]等一等。', speakerIds: ['primary', 'second'],
      warning: { phase: 'skipped', reasons: [expect.stringContaining('第 1 行找不到模型指定的原文片段'), expect.stringContaining('标签格式无效')], rawReply: output },
    })
  })

  it('重复台词可用更长的锚点或指定第几次匹配，不默认猜第一处', () => {
    const text = '叫，叫大点声。'
    expect(appliedText(text, '[{"line":1,"before":"叫，","tag":"[压低声音]"}]')).toBe('[压低声音]叫，叫大点声。')
    expect(appliedText(text, '[{"line":1,"before":"叫","occurrence":1,"tag":"[压低声音]"}]')).toBe('[压低声音]叫，叫大点声。')
    expect(appliedText(text, '[{"line":1,"before":"叫","occurrence":2,"tag":"[提高音量]"}]')).toBe('叫，[提高音量]叫大点声。')
    expectSkippedTag(text, '[{"line":1,"before":"叫","tag":"[提高音量]"}]', '多个匹配位置')
    expectSkippedTag(text, '[{"line":1,"before":"叫","occurrence":3,"tag":"[提高音量]"}]', '第 3 次匹配')
    expectSkippedTag('123,123', '[{"line":1,"before":"23","occurrence":2,"tag":"[轻声]"}]', '数字内部')
  })

  it('区分回复格式、匹配位置与空回复错误', () => {
    expectInsertionFailure('你好', '我建议轻声说', '模型回复不是有效的 JSON')
    expectInsertionFailure('你好', '   ', '模型没有返回指导文字')
    expectInsertionFailure('你好', '{"line":1,"before":"你好","tag":"[轻声]"}', '模型回复应为 JSON 数组')
    expectSkippedTag('你好', '[{"line":3,"before":"你好","tag":"[轻声]"}]', '原台词不存在第 3 行')
    expectSkippedTag('你好', '[{"line":1,"before":"你好吗","tag":"[轻声]"}]', '第 1 行找不到模型指定的原文片段')
  })

  it.each([
    [{ line: 9, before: '走吧', tag: '[轻声]' }],
    [{ line: 1, before: '走吧', tag: '[轻声]' }],
    [{ line: 1, before: '没说过的话', tag: '[轻声]' }],
    [{ line: 1, before: '走吧。', tag: '[轻声]补一句' }],
    [{ line: 1, before: '走吧。', tag: '[轻声]', replace: '别走' }],
    [{ line: 1, before: 'orld', tag: '[轻声]' }],
    [{ line: 1, before: 'soft', tag: '[轻声]' }],
    [{ line: 1, before: '14', tag: '[轻声]' }],
  ])('跳过不合法或不唯一的插入位置及改写指令：%j', (edit) => {
    expectSkippedTag('走吧，走吧。[soft] World 3.14', JSON.stringify([edit]), '第 1 条指导：')
  })

  it('超过文本预算的单条标签不挤掉后续可放下的标签', () => {
    const text = '来。' + '。'.repeat(3995)
    const output = JSON.stringify([{ line: 1, before: '来。', tag: '[小声]' }, { line: 1, before: '来。', tag: '[轻]' }])
    expect(applyDirections(text, output)).toEqual({
      ok: true, text: `[轻]${text}`, warning: { phase: 'skipped', rawReply: output, reasons: ['第 1 条指导：插入后将超过 4000 字符'] },
    })
  })
})
