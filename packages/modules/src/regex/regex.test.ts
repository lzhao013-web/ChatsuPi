import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Entity, Session } from '@chatsupi/core/chat-contracts'
import type { RegexRule } from '@chatsupi/core/regex-contracts'
import { ModuleRegistry } from '@chatsupi/core/modules'
import { compileContext } from '@chatsupi/core/context'
import { appendMessage } from '../../../core/src/runtime/run-input'
import { assistant } from '../../../core/test-fixtures/pi'
import { regexProcessing } from './index'
import { importPresetRegex } from './import'
import { outputCarrier } from '../output-carrier'

const rule = (pattern: string, replacement: string, patch: Partial<RegexRule> = {}): RegexRule => ({ id: randomUUID(), name: '测试', enabled: true,
  pattern, replacement, flags: 'g', target: 'both', minDepth: null, maxDepth: null, ...patch })
function fixture(rules: RegexRule[]) {
  const registry = new ModuleRegistry(); registry.register(regexProcessing); registry.register(outputCarrier)
  const id = randomUUID()
  const entity: Entity = { id: randomUUID(), name: '正则实体', revision: 1, instances: [{ instanceId: id, moduleId: regexProcessing.moduleId, configVersion: 1, name: '正则', enabled: true, config: { rules } }] }
  const session: Session = { id: randomUUID(), entityId: entity.id, title: '会话', version: 1, settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null }, messages: [],
    context: { entries: [], includedInstances: [id], instanceStates: {}, disabledTools: [], variableOverrides: {} } }
  return { registry, entity, session, id }
}

describe('正则模块', () => {
  it('只处理模型正文，按消息位置计深度，不修改消息、工具记录或模板', async () => {
    const { entity, session, registry, id } = fixture([rule('正文[\\s\\S]*', '摘要', { target: 'context', minDepth: 2 })])
    const first = appendMessage(session, '正文：旧回复', 'assistant', 'model', null)
    appendMessage(session, '正文：用户原文', 'user', 'user', null)
    appendMessage(session, '正文：新回复', 'assistant', 'model', null)
    const before = structuredClone({ entity, session })
    expect((await compileContext(entity, session, registry)).messages.map((message) => message.content)).toEqual(['摘要', '正文：用户原文', '正文：新回复'])
    expect({ entity, session }).toEqual(before)
    first.text = '正文：编辑后的旧回复'
    expect((await compileContext(entity, session, registry)).messages[0].content).toBe('摘要')
    session.context.instanceStates[id] = false
    expect((await compileContext(entity, session, registry)).messages[0].content).toBe(first.text)
  })

  it('删除全部模型正文不发送空消息，真实工具历史不参与替换，移出模块恢复原文', async () => {
    const { entity, session, registry } = fixture([rule('[\\s\\S]+', '')])
    appendMessage(session, '用户原文', 'user', 'user', null)
    const reply = appendMessage(session, '模型原文', 'assistant', 'model', null)
    const native = { ...assistant('执行说明'), stopReason: 'toolUse' as const, content: [
      { type: 'text' as const, text: '执行说明' }, { type: 'toolCall' as const, id: 'call', name: 'lookup', arguments: { query: '模型原文' } },
    ] }
    const result = { role: 'toolResult' as const, toolCallId: 'call', toolName: 'lookup', content: [{ type: 'text' as const, text: '工具结果原文' }], isError: false, timestamp: 0 }
    const compiled = await compileContext(entity, session, registry, { kind: 'append' }, [{ id: randomUUID(), runId: randomUUID(), enabled: true, replyId: reply.id, beforeMessageId: reply.id, messages: [native, result] }])
    expect(compiled.messages.filter((message) => !message.native).map((message) => message.content)).toEqual(['用户原文'])
    expect(compiled.messages.filter((message) => message.native).map((message) => message.native)).toEqual([native, result])
    expect(session.messages[1].text).toBe('模型原文')
    session.context.includedInstances = []
    expect((await compileContext(entity, session, registry)).messages.at(-1)?.content).toBe('模型原文')
  })

  it('上下文正则错误阻止编译，显示规则错误不改变模型输入，停用可恢复', async () => {
    const rules = [rule('[', '', { target: 'display' })]
    const { entity, session, registry } = fixture(rules)
    appendMessage(session, '原文', 'assistant', 'model', null)
    expect((await compileContext(entity, session, registry)).messages[0].content).toBe('原文')
    rules[0].target = 'context'
    await expect(compileContext(entity, session, registry)).rejects.toThrow('正则')
    expect(session.messages[0].text).toBe('原文')
    rules[0].enabled = false
    expect((await compileContext(entity, session, registry)).messages[0].content).toBe('原文')
  })

  it('处理后的上下文进入传输说明，替换得到的宏不会再次解释', async () => {
    const { entity, session, registry } = fixture([rule('正文', '{{setvar::leak::禁止}}')])
    const carrierId = randomUUID()
    entity.instances.push({ instanceId: carrierId, moduleId: outputCarrier.moduleId, configVersion: 1, name: '传输', enabled: true, config: { ...outputCarrier.defaultConfig } })
    session.context.includedInstances.push(carrierId)
    appendMessage(session, '正文', 'assistant', 'model', null)
    const compiled = await compileContext(entity, session, registry)
    expect(compiled.outputCarrier?.tool.description).toContain('{{setvar::leak::禁止}}')
    expect(compiled.macroVariables).toEqual({})
  })
})

describe('通用酒馆正则导入', () => {
  it('三种数据来源去重，转换显示、发送、双方用途和深度，不依赖提示词标识符', () => {
    const entries = [
      { id: 'one', scriptName: '隐藏摘要', findRegex: '/<summary>[\\s\\S]*?<\\/summary>/gi', replaceString: '', placement: [2], markdownOnly: true },
      { id: 'two', scriptName: '旧摘要', findRegex: '/^[\\s\\S]*<summary>([\\s\\S]*)<\\/summary>$/', replaceString: '$1', placement: [2], promptOnly: true, minDepth: 30 },
      { id: 'three', scriptName: '两种用途', findRegex: '/正文/g', replaceString: '内容', placement: [2], markdownOnly: true, promptOnly: true },
      { id: 'four', scriptName: '时间栏', findRegex: '/<content>\\s*([^•]+)•([^•]+)•([^\\n]+)\\n([\\s\\S]*?)<\\/content>/', replaceString: '<div>$1 · $2 · $3</div>\\n$4', placement: [2], markdownOnly: true },
      { id: 'five', scriptName: '此时别处显示', findRegex: '/<elsewhere>([\\s\\S]*?)<\\/elsewhere>/gi', replaceString: '<details><summary>此时别处</summary>$1</details>', placement: [2], markdownOnly: true },
      { id: 'six', scriptName: '此时别处发送', findRegex: '/<elsewhere>[\\s\\S]*?<\\/elsewhere>/gi', replaceString: '', placement: [2], promptOnly: true, minDepth: 2 },
      { id: 'seven', scriptName: '删加强副词', findRegex: '/极其|猛地/g', replaceString: '', placement: [2], markdownOnly: false, promptOnly: false },
    ]
    const binding = { RegexBinding: { regexes: entries } }
    const { rules, notes } = importPresetRegex({ extensions: { regex_scripts: entries, SPreset: binding }, prompts: [{ identifier: '任意标识', content: JSON.stringify(binding) }] })
    expect(rules).toHaveLength(7)
    expect(rules.map((rule) => rule.target)).toEqual(['display', 'context', 'both', 'display', 'display', 'context', 'both'])
    expect(rules[1]).toMatchObject({ enabled: true, minDepth: 30, replacement: '$1' })
    expect(notes.join()).toContain('去重 14 条')
    expect(rules.every((rule) => rule.enabled)).toBe(true)
  })

  it('无 ID 和名称的重复规则也能去重，结构和资源限制明确提示', () => {
    const item = { findRegex: '/a/g', replaceString: 'b' }
    const result = importPresetRegex({ extensions: { regex_scripts: [item], SPreset: { RegexBinding: { regexes: [item] } } } })
    expect(result.rules).toHaveLength(1)
    expect(result.notes.join()).toContain('去重 1 条')
    const limited = importPresetRegex({ extensions: { regex_scripts: [{ findRegex: 'x'.repeat(5000) }, ...Array.from({ length: 101 }, (_, index) => ({ id: String(index), findRegex: '/a/g' }))] } })
    expect(limited.rules).toHaveLength(100)
    expect(limited.notes.join()).toContain('100 条规则上限')
    expect(limited.notes.join()).toContain('结构无效')
  })

  it('冲突、不支持位置与错误语法都保留并停用，原始对象不变', () => {
    const source = { extensions: { regex_scripts: [
      { id: 'same', findRegex: '/a/g', replaceString: 'b', scriptName: '冲突' },
      { id: 'same', findRegex: '/a/g', replaceString: 'c', scriptName: '冲突' },
      { findRegex: '/[/g', scriptName: '无效' }, { findRegex: '/a/g', placement: [1, 2], scriptName: '用户位置' },
      { findRegex: '/a/g', trimStrings: ['X'], scriptName: '未知设置' },
    ] } }
    const before = structuredClone(source), result = importPresetRegex(source)
    expect(result.rules).toHaveLength(5)
    expect(result.rules.every((rule) => !rule.enabled)).toBe(true)
    expect(result.notes.join()).toContain('冲突版本')
    expect(result.notes.join()).toContain('trimStrings')
    expect(source).toEqual(before)
  })
})
