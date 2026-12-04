import { describe, expect, it, vi } from 'vitest'
import { MacroRuntime, renderTemplate, templateReferences } from './templates'

const render = (source: string, runtime = new MacroRuntime()) => renderTemplate(source, [], runtime)

describe('通用宏', () => {
  it('静态校验不执行宏，注释与转义不收集依赖也没有副作用', () => {
    const source = String.raw`{{// {{unknown}} {{setvar::x::坏}} }}\{{anything::{{user}}}} {{setvar::name::{{char}}}} {{getvar::name}}`
    expect(templateReferences(source)).toEqual(new Set(['char']))
    const runtime = new MacroRuntime()
    expect(render(String.raw`{{// {{unknown}} }}\{{setvar::x::坏}}{{getvar::x}}`, runtime)).toBe('{{setvar::x::坏}}')
    expect(runtime.snapshot()).toEqual({})
  })

  it('只捕获上下文模板中的裸名称，内置名称、转义和注释不进入自定义宏', () => {
    const names = new Set<string>()
    expect(templateReferences(String.raw`{{char}} {{random::{{正文字数}}::{{语气}}}} {{正文字数}} \{{跳过}} {{// {{忽略}} }}`, names)).toEqual(new Set(['char']))
    expect([...names]).toEqual(['正文字数', '语气'])
    expect(() => templateReferences('{{不支持::参数}}', names)).toThrow('未知模板变量')
    expect(() => renderTemplate('{{toString}}', [], undefined, {})).toThrow('尚未填写')
  })

  it('日期时间是无参数的内置宏，date 和 time 仍保留为自定义名称', () => {
    const builtIns = '{{now.date}} {{now.time}} {{now.datetime}}'
    expect(templateReferences(builtIns)).toEqual(new Set())
    const custom = new Set<string>()
    templateReferences(`${builtIns} {{date}} {{time}}`, custom)
    expect([...custom]).toEqual(['date', 'time'])
    expect(renderTemplate('{{date}} {{time}}', [], undefined, { date: '剧情第三天', time: '傍晚' })).toBe('剧情第三天 傍晚')
    expect(() => templateReferences('{{now.date::UTC}}')).toThrow('宏 now.date 参数数量不正确')
  })

  it('嵌套参数按显式语法求值，变量替换值不再作为宏执行', () => {
    const runtime = new MacroRuntime({ pointer: 'target', target: '{{incvar::counter}}' })
    expect(render('{{getvar::{{getvar::pointer}}}}', runtime)).toBe('{{incvar::counter}}')
    expect(render('{{setvar::{{getvar::pointer}}::已更新}}{{getvar::target}}', runtime)).toBe('已更新')
    expect(runtime.snapshot()).toEqual({ pointer: 'target', target: '已更新' })
  })

  it('会话变量支持设置、读取、数值加法、文字追加、增减和删除，空值不丢失', () => {
    const initial = { old: '保留', empty: '' }, runtime = new MacroRuntime(initial)
    expect(render('{{setvar::n::2}}{{addvar::n::3}}{{incvar::n}}/{{decvar::n}}/{{getvar::n}}', runtime)).toBe('6/5/5')
    expect(render('{{setvar::s::甲}}{{addvar::s::乙}}{{getvar::s}}{{unsetvar::n}}{{getvar::n}}{{getvar::missing}}', runtime)).toBe('甲乙')
    expect(runtime.snapshot()).toEqual({ old: '保留', empty: '', s: '甲乙' })
    expect(initial).toEqual({ old: '保留', empty: '' })
    const copy = runtime.snapshot(); copy.s = '改副本'
    expect(runtime.snapshot().s).toBe('甲乙')
    expect(render('{{setvar::__proto__::安全}}{{getvar::__proto__}}', runtime)).toBe('安全')
    expect(Object.getPrototypeOf(runtime.snapshot())).toBe(Object.prototype)
  })

  it('骰子支持整数上限和 NdM，边界正确，随机选项仅执行选中分支', () => {
    const low = new MacroRuntime({}, () => 0), high = new MacroRuntime({}, (limit) => limit - 1)
    expect(render('{{roll 1999999}}/{{roll 2d20}}/{{roll::1d20}}', low)).toBe('1/2/1')
    expect(render('{{roll 1999999}}/{{roll 2d20}}', high)).toBe('1999999/40')
    expect(render('{{random::{{setvar::x::甲}}甲::{{setvar::x::乙}}乙}}', high)).toBe('乙')
    expect(high.snapshot()).toEqual({ x: '乙' })
    const runtime = new MacroRuntime()
    const values = Array.from({ length: 20 }, () => Number(render('{{roll 20}}', runtime)))
    expect(values.every((value) => value >= 1 && value <= 20 && Number.isInteger(value))).toBe(true)
  })

  it.each(['{{unknown}}', '{{setvar::x}}', '{{getvar::x::y}}', '{{char::a}}', '{{setvar::x::{{getvar::y}}', '{{roll 0}}', '{{roll 0d6}}', '{{roll 1001d6}}', '{{roll 1000000001}}'])('无效宏 %s 明确报错', (source) => {
    expect(() => render(source)).toThrow()
  })

  it('单条模板执行失败不遗留部分变量写入', () => {
    const runtime = new MacroRuntime({ x: '原值' })
    expect(() => render('{{setvar::x::新值}}{{incvar::x}}', runtime)).toThrow('要求变量 x 为数值')
    expect(runtime.snapshot()).toEqual({ x: '原值' })
  })

  it('限制嵌套、宏执行、变量数量与展开体积，不支持动态代码', () => {
    expect(() => templateReferences('{{getvar::'.repeat(34) + 'x' + '}}'.repeat(34))).toThrow('32 层')
    expect(() => render('{{roll 1000d6}}'.repeat(11), new MacroRuntime({}, () => 0))).toThrow('10000')
    const runtime = new MacroRuntime()
    expect(() => render(Array.from({ length: 1001 }, (_, index) => `{{setvar::v${index}::1}}`).join(''), runtime)).toThrow('1000 个')
    expect(runtime.snapshot()).toEqual({})
    expect(() => render('{{getvar::large}}', new MacroRuntime({ large: 'x'.repeat(4 * 1024 * 1024 + 1) }))).toThrow('4194304 字符')
    expect(() => render('{{eval::globalThis.macroWasExecuted=true}}')).toThrow('未知模板变量')
  })

  it('静态检查随机宏不调用随机源', () => {
    const random = vi.fn(() => 0)
    const runtime = new MacroRuntime({}, random)
    templateReferences('{{setvar::x::{{roll 6}}}}{{random::甲::乙}}')
    expect(random).not.toHaveBeenCalled()
    expect(runtime.snapshot()).toEqual({})
  })
})
