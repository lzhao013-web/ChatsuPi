import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { presetContentSchema } from '@chatsupi/core/preset-contracts'
import { importSillyTavernPreset } from './sillytavern-preset'

const source = readFileSync(new URL('../../../tests/fixtures/sillytavern-preset.json', import.meta.url), 'utf8')

describe('酒馆预设转换', () => {
  it('采用全局提示列表的排序和开关，不按名称、标识符或正文过滤', () => {
    const { content, review } = importSillyTavernPreset('我的预设.json', source)
    expect(content.name).toBe('我的预设')
    expect(content.modules.map(({ name }) => name)).toEqual([
      '角色设定', '用户人设', '文风', '【ToolCall引导】正文规则', '旧样式', '开头提示', '摘要规则', '末尾提示', '深度提示', '历史内系统消息', '酒馆骰子', '仅续写触发', '扩展设置', '扩展调度', '未排入的提示', '正则处理',
    ])
    expect(content.modules[3]).toMatchObject({ enabled: true, config: { text: '用简体中文写 {{char}} 和 {{user}} 的对话。' } })
    expect(content.modules[4].enabled).toBe(false)
    expect(content.modules.find((item) => item.name === '未排入的提示')).toMatchObject({ enabled: false, config: { text: '从未排入。' } })
    expect(review.rows).toContainEqual(expect.objectContaining({ name: '摘要规则', status: 'enabled', detail: '原在历史之后，改放系统区。' }))
    expect(content.modules.find((item) => item.name === '扩展设置')?.enabled).toBe(true)
    expect(content.modules.find((item) => item.name === '扩展调度')?.enabled).toBe(true)
  })

  it('按历史边界转换用户和助手提示，不能准确表达的配置保留并停用', () => {
    const { content, review } = importSillyTavernPreset('输入位置.json', source)
    const module = (name: string) => content.modules.find((item) => item.name === name)
    expect(module('开头提示')).toMatchObject({ enabled: true, config: { role: 'user', position: 'start' } })
    expect(module('末尾提示')).toMatchObject({ enabled: true, config: { role: 'assistant', position: 'end' } })
    expect(module('深度提示')).toMatchObject({ enabled: true, config: { role: 'user', position: 'depth', depth: 1 } })
    expect(module('酒馆骰子')).toMatchObject({ enabled: true, config: { text: '掷出 {{roll 1d20}}。' } })
    expect(module('历史内系统消息')?.enabled).toBe(false)
    expect(module('仅续写触发')?.enabled).toBe(false)
    expect(review.rows.find(({ name }) => name === '深度提示')?.detail).toContain('注入优先级未导入')
  })

  it('已支持的宏不阻止导入，传输字段也收集名称依赖，未知宏仍保留并停用', () => {
    const text = JSON.stringify({ prompts: [
      { identifier: 'setup', content: '{{setvar::x::{{random::甲::乙}}}}{{// 注释 {{unknown}} }}' },
      { identifier: 'tool', content: '{{user}}：{{getvar::x}}，骰子 {{roll 1999999}}' },
      { identifier: 'bad', content: '{{unknown}}' },
    ] })
    const { content, review } = importSillyTavernPreset('宏.json', text, { destinations: { tool: 'tool-description' } })
    expect(content.modules.map((item) => item.moduleId)).toEqual(['user-persona', 'instructions', 'instructions', 'output-carrier'])
    expect(content.modules[1].enabled).toBe(true)
    expect(content.modules[2].enabled).toBe(false)
    expect(content.modules[3].config.template).toBe(true)
    expect(review.rows.find((row) => row.identifier === 'bad')?.detail).toContain('未知模板变量')
  })

  it('原始 JSON 完整随预设保存，包含空槽位和脚本，正则转换为模块且脚本不执行', () => {
    const preview = importSillyTavernPreset('写作.json', source)
    const stored = presetContentSchema.parse(JSON.parse(JSON.stringify(preview.content)))
    expect(stored.importSource).toEqual({ filename: '写作.json', text: source, options: { destinations: {} } })
    expect(stored.modules.map(({ moduleId }) => moduleId).every((id) => ['instructions', 'history-instruction', 'character', 'user-persona', 'regex-processing'].includes(id))).toBe(true)
    expect(preview.review.notes.join('\n')).toMatch(/脚本已保存在来源 JSON，不执行/)
    expect(preview.review.rows.find(({ name }) => name === '世界书内容')?.status).toBe('preserved')
    expect(preview.review.rows).toHaveLength(JSON.parse(source).prompts.length)
  })

  it('任意条目可按用途转成多角色调度、工具和字段说明及包装，不依赖特殊名称', () => {
    const text = JSON.stringify({ prompts: [
      { identifier: 'rules', content: '正常上下文' },
      { identifier: 'sys', role: 'system', content: '系统 %TOOL_NAME%' },
      { identifier: 'req', role: 'user', content: '执行' },
      { identifier: 'ack', role: 'assistant', content: '确认' },
      { identifier: 'wake', role: 'user', content: '立即生成' },
      { identifier: 'off', role: 'assistant', content: '不发送', enabled: false },
      { identifier: 'desc', content: '工具说明 {{roll 10}}' }, { identifier: 'desc2', content: '第二段说明' },
      { identifier: 'arg', content: '字段说明' }, { identifier: 'prefix', content: '<归档>' }, { identifier: 'suffix', content: '</归档>' },
      { identifier: 'each', content: '%ROLE%:' }, { identifier: 'eachEnd', content: '\n' },
    ] })
    const { content } = importSillyTavernPreset('通用.json', text, { destinations: {
      sys: 'dispatch', req: 'dispatch', ack: 'dispatch', wake: 'dispatch', off: 'dispatch', desc: 'tool-description', desc2: 'tool-description', arg: 'parameter-description',
      prefix: 'context-prefix', suffix: 'context-suffix', each: 'message-prefix', eachEnd: 'message-suffix',
    } })
    expect(content.modules.map((item) => item.moduleId)).toEqual(['instructions', 'output-carrier'])
    expect(content.modules[1].config).toMatchObject({
      description: '工具说明 {{roll 10}}\n\n第二段说明', parameterDescription: '字段说明', contextPrefix: '<归档>', contextSuffix: '</归档>', messagePrefix: '%ROLE%:', messageSuffix: '\n',
      messages: [
        { role: 'system', content: '系统 %TOOL_NAME%', enabled: true }, { role: 'user', content: '执行', enabled: true },
        { role: 'assistant', content: '确认', enabled: true }, { role: 'user', content: '立即生成', enabled: true }, { role: 'assistant', content: '不发送', enabled: false },
      ],
    })
    expect(importSillyTavernPreset('通用.json', text, content.importSource!.options).content.modules.map((item) => item.config)).toEqual(content.modules.map((item) => item.config))
  })

  it('传输映射保留停用与按动作触发的约束，显式空包装不会回退默认值', () => {
    const text = JSON.stringify({ prompts: [
      { identifier: 'off', role: 'assistant', content: '停用消息', enabled: false },
      { identifier: 'conditional', role: 'user', content: '仅续写', injection_trigger: ['continue'] },
      { identifier: 'empty', content: '' }, { identifier: 'newline', content: '\n\n' },
    ] })
    const off = importSillyTavernPreset('停用.json', text, { destinations: { off: 'dispatch', conditional: 'dispatch' } })
    expect(off.content.modules.find((item) => item.moduleId === 'output-carrier')).toMatchObject({ enabled: false, config: { messages: [
      { role: 'assistant', content: '停用消息', enabled: false }, { role: 'user', content: '仅续写', enabled: false },
    ] } })
    expect(off.review.rows.find((row) => row.identifier === 'conditional')?.detail).toContain('不支持按生成动作触发')
    const wrapping = importSillyTavernPreset('包装.json', text, { destinations: { empty: 'context-prefix', newline: 'message-suffix' } })
    expect(wrapping.content.modules.find((item) => item.moduleId === 'output-carrier')?.config).toMatchObject({ contextPrefix: '', messageSuffix: '\n\n' })
  })

  it('模拟终端、归档与审核文字按普通正文导入，带正文的 marker 也不丢弃', () => {
    const prompts = [
      { identifier: 'ate-toolcall-guide-any', content: '【ToolCall引导】协议' },
      { identifier: 'terminal', content: '<Linux_terminal_emulator>\n[system@linux-kernel ~]$ cat 文件\n审核通过无高亮\n</已归档历史章节>' },
      { identifier: 'slot', marker: true, content: '有正文的动态槽位' }, { identifier: 'empty', content: '' },
    ]
    const result = importSillyTavernPreset('全部.json', JSON.stringify({ prompts }))
    expect(result.content.modules.map((item) => item.config.text)).toEqual(prompts.slice(0, 3).map((item) => item.content))
    expect(result.content.modules.every((item) => item.enabled)).toBe(true)
    expect(result.review.rows.at(-1)?.status).toBe('preserved')
  })

  it('支持扁平顺序与无顺序原始数组，拒绝歧义和无效用途', () => {
    const prompts = [{ identifier: 'main', content: '系统指令' }]
    const importJson = (fields: object) => importSillyTavernPreset('预设.json', JSON.stringify({ prompts, ...fields }))
    expect(importJson({}).review.notes.join()).toContain('使用 prompts 数组顺序')
    expect(importJson({ prompt_order: [{ identifier: 'main', enabled: false }] }).content.modules[0].enabled).toBe(false)
    expect(() => importJson({ prompt_order: [{ character_id: 1, order: [] }, { character_id: 2, order: [] }] })).toThrow('缺少全局顺序')
    expect(() => importJson({ prompts: [...prompts, ...prompts] })).toThrow('重复')
    expect(() => importSillyTavernPreset('错误.json', '{}')).toThrow('不是有效的酒馆聊天补全预设')
    expect(() => importSillyTavernPreset('错误.json', JSON.stringify({ prompts }), { destinations: { missing: 'dispatch' } })).toThrow('不存在')
  })
})
