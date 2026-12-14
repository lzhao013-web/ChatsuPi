import { describe, expect, it, vi } from 'vitest'
import { randomSourceReferences } from './macros'
import { MacroRuntime, renderTemplate, templateReferences } from './templates'
import { builtinRandomSource, randomSourceSchema } from '../contracts/random-sources'

const render = (source: string, runtime = new MacroRuntime()) => renderTemplate(source, [], runtime)

describe('通用宏', () => {
  it('分享时静态定位各分支的随机源，跳过注释和转义，标记动态名称', () => {
    const text = String.raw`{{// {{random.from::私有}} }}\{{random.from::原文}}{{random::{{random.from::甲::2}}::{{random.from::乙}}}}{{random.from::{{getvar::名称}}}}`
    const refs = randomSourceReferences(text)
    expect(refs.map(ref => ref.name)).toEqual(['甲', '乙', null])
    expect(refs.map(ref => text.slice(ref.start, ref.end))).toEqual(['甲', '乙', '{{getvar::名称}}'])
  })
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

  it('内联加权随机按比例覆盖每个签号，权重为零的选项不占签号', () => {
    const source = '{{random.weighted::0::跳过::3::晴::0::跳过::2::雨::1::雪::0::跳过}}'
    let ticket = 0
    const random = vi.fn(() => ticket++)
    const runtime = new MacroRuntime({}, random)
    expect(Array.from({ length: 6 }, () => render(source, runtime))).toEqual(['晴', '晴', '晴', '雨', '雨', '雪'])
    expect(random.mock.calls).toEqual(Array(6).fill([6]))
  })

  it('内联权重允许嵌套，未抽中项不读库、不掷骰、不写变量', () => {
    const source = { id: crypto.randomUUID(), name: '稀有角色', entries: [{ text: '月鹿', weight: 1 }] }
    const random = vi.fn((limit: number) => limit - 1)
    const runtime = new MacroRuntime({ 普通: '80' }, random, undefined, [source])
    const macro = '{{random.weighted::{{getvar::普通}}::{{incvar::n}}{{roll 2d6}}{{random.from::普通角色}}::20::{{setvar::x::{{random.from::稀有角色}}}}{{getvar::x}}}}'
    expect(render(macro, runtime)).toBe('月鹿')
    expect(random.mock.calls).toEqual([[100], [1]])
    expect(runtime.snapshot()).toEqual({ 普通: '80', x: '月鹿' })
    expect(render('{{random.weighted:: 1000000 ::{{random::甲::乙}}}}', runtime)).toBe('乙')
  })

  it('静态检查拒绝不成对的参数，运行时拒绝无效权重并回滚变量', () => {
    expect(() => templateReferences('{{random.weighted::1::晴::2}}')).toThrow('成对')
    const random = vi.fn(() => 0), runtime = new MacroRuntime({}, random)
    for (const weight of ['', '-1', '0.5', '1e2', '1000001', '高']) {
      expect(() => render(`{{random.weighted::1::晴::${weight}::雨}}`, runtime)).toThrow('第 2 项的权重')
    }
    expect(() => render('{{setvar::x::0}}{{random.weighted::0::晴::{{getvar::x}}::雨}}', runtime)).toThrow('权重须大于 0')
    expect(() => render(`{{random.weighted${'::1000000::甲'.repeat(4295)}}}`, runtime)).toThrow('总权重')
    expect(random).not.toHaveBeenCalled()
    expect(runtime.snapshot()).toEqual({})
  })

  it('随机源按权重分配所有签号，跳过零权重，允许重复时每次使用原权重', () => {
    const source = { id: crypto.randomUUID(), name: '天气', entries: [
      { text: '晴', weight: 3 }, { text: '雾', weight: 0 }, { text: '雨', weight: 2 }, { text: '雪', weight: 1 }, { text: '霜', weight: 0 },
    ] }
    let ticket = 0
    const random = vi.fn(() => ticket++)
    const runtime = new MacroRuntime({}, random, undefined, [source])
    expect(render('{{random.from::天气::6::repeat}}', runtime)).toBe('晴、晴、晴、雨、雨、雪')
    expect(random.mock.calls).toEqual(Array(6).fill([6]))
  })

  it('不重复抽取逐次扣除权重，每次宏独立，参数可嵌套，抽中的文字不再执行', () => {
    const source = { id: crypto.randomUUID(), name: '灵感', entries: [
      { text: '海螺', weight: 1 }, { text: '{{incvar::n}}', weight: 5 }, { text: '车站', weight: 2 },
    ] }
    const random = vi.fn((limit: number) => limit - 1)
    const runtime = new MacroRuntime({ key: '灵感' }, random, undefined, [source])
    expect(render('{{setvar::结果::{{random.from::{{getvar::key}}::3}}}}{{getvar::结果}}', runtime)).toBe('车站、{{incvar::n}}、海螺')
    expect(render('{{random.from::灵感}}', runtime)).toBe('车站')
    expect(random.mock.calls).toEqual([[8], [6], [1], [8]])
    expect(runtime.snapshot()).toEqual({ key: '灵感', 结果: '车站、{{incvar::n}}、海螺' })
  })

  it('内置词库直接可用，静态检查和未选中的分支不依赖随机源', () => {
    expect(randomSourceSchema.safeParse(builtinRandomSource).success).toBe(true)
    expect(new Set(render('{{random.from::通用词库::5}}').split('、')).size).toBe(5)
    const names = new Set<string>()
    templateReferences('{{random.from::{{来源}}::5}}', names)
    expect([...names]).toEqual(['来源'])
    expect(render('{{random::原文::{{random.from::不存在}}}}', new MacroRuntime({}, () => 0))).toBe('原文')
  })

  it('随机源缺失、数量越界、模式错误和有效选项不足时明确失败，不提交副作用', () => {
    const source = { id: crypto.randomUUID(), name: '地点', entries: [{ text: '山', weight: 1 }, { text: '海', weight: 0 }] }
    const runtime = new MacroRuntime({}, undefined, undefined, [source])
    expect(() => render('{{setvar::n::1}}{{random.from::未知}}', runtime)).toThrow('找不到随机源')
    expect(runtime.snapshot()).toEqual({})
    for (const n of ['0', '-1', '1001', '1.5', '']) expect(() => render(`{{random.from::地点::${n}}}`, runtime)).toThrow('抽取数量')
    expect(() => render('{{random.from::地点::2::yes}}', runtime)).toThrow('抽取方式')
    expect(() => render('{{random.from::地点::2::unique}}', runtime)).toThrow('只有 1 个')
    expect(render('{{random.from::地点::2::repeat}}', runtime)).toBe('山、山')
    expect(() => render('{{random.from::地点::1000::repeat}}'.repeat(10), runtime)).toThrow('10000')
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
