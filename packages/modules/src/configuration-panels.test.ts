import { expect, it, vi } from 'vitest'
import { runToolCall, type AgentToolCall } from '@earendil-works/pi-agent-core'
import { ModuleRegistry } from '@chatsupi/core/modules'
import { isEnabledMainTool } from '../../core/src/context/tools'
import { turnParameters } from '../../core/src/pi/tool-turn'
import { RunTools } from '../../core/src/runtime/tools'
import type { ToolStore } from '../../core/src/storage/tool-store'
import { assistant } from '../../core/test-fixtures/pi'
import { configurationTools, type ConfigurationActions } from './configuration-tools'

function fixture() {
  const previewStatusPanel = vi.fn(async () => ({ images: [], surfaces: [] }))
  const registry = new ModuleRegistry({ sessionId: 'guide', modelProfileId: 'model', workspaceDirectory: null, userPersona: null })
  registry.register(configurationTools({ previewStatusPanel, panelDraftOwner: () => 'guide' } as unknown as ConfigurationActions))
  const entries = registry.tools({ instanceId: 'config', moduleId: 'configuration-tools', name: '配置', enabled: true, configVersion: 1, config: {} })
    .filter(isEnabledMainTool).filter(item => item.tool.name.endsWith('_status_panel'))
  const run = new RunTools({ saveCall: vi.fn() } as unknown as ToolStore, 'guide', 'run', entries, vi.fn(), vi.fn(),
    { actor: '向导', actorId: 'guide', direct: true, autoApproveAllTools: false, connection: '测试', connectionKey: 'test' })
  const tools = run.tools().map(tool => ({ ...tool, parameters: turnParameters(tool.parameters) }))
  async function call(name: string, args: AgentToolCall['arguments']) {
    const id = crypto.randomUUID()
    await run.event({ type: 'tool_execution_start', toolName: name, toolCallId: id, args })
    const { result } = await runToolCall({ type: 'toolCall', name, id, arguments: args },
      { tools, context: { messages: [] }, assistantMessage: assistant(), beforeToolCall: run.beforeToolCall, signal: new AbortController().signal })
    const part = result.content[0]
    if (part.type !== 'text') throw new Error('预期工具返回文字')
    return JSON.parse(part.text)
  }
  return { tools, call, previewStatusPanel }
}

const panel = (delta: number | string) => ({
  fields: ['food', 'hp'].map(id => ({ id, label: id, kind: 'number', min: 0, max: 10, initial: 2, model: false })),
  html: '<span panel-text="field.hp"></span>',
  actions: [{ id: 'rest', label: '短休', effect: { kind: 'status.change', changes: [{ field: 'food', delta: -1 }, { field: 'hp', delta }] } }],
})

it('向导预览、局部修改和直接装配的参数表都声明动作类型，不附带整份创作指南', () => {
  const { tools } = fixture()
  const changes = { type: 'array', items: { properties: { delta: { type: 'number' }, clamp: { type: 'boolean' } } } }
  const effect = { type: 'object', properties: { changes, generateReply: { type: 'boolean' } } }
  const design = { properties: { actions: { items: { properties: { effect } } }, modelActions: { type: 'array' } } }
  expect(tools.find(t => t.name === 'preview_status_panel')?.parameters).toMatchObject({ properties: { source: { properties: { design, patch: design } } } })
  expect(tools.find(t => t.name === 'assemble_status_panel')?.parameters).toMatchObject({ properties: { design } })
  expect(JSON.stringify(tools)).not.toContain('完整示例：')
})

it('在 SDK 转换前指出嵌套动作的原始类型，修正后才预览，局部修改和装配也不能绕过校验', async () => {
  const { call, previewStatusPanel } = fixture()
  const preview = (source: AgentToolCall['arguments']) => call('preview_status_panel', { source: { kind: 'draft', ...source }, end_turn: false })
  const design = panel('3')
  const rejected = (path: string) => ({ status: 'invalid_arguments', message: `${path}.actions[0].effect.changes[1].delta：期望数字，实际收到字符串 "3"` })
  expect(await preview({ design })).toEqual(rejected('source.design'))
  expect(await call('assemble_status_panel', { kind: 'session', target: 'test', name: '夜航', design })).toEqual(rejected('design'))
  expect(previewStatusPanel).not.toHaveBeenCalled()
  const { draftId } = await preview({ design: panel(3) })
  expect(draftId).toEqual(expect.any(String))
  expect(await preview({ draftId, patch: { actions: design.actions } })).toEqual(rejected('source.patch'))
  expect(previewStatusPanel).toHaveBeenCalledTimes(1)
})

it('联合类型按实际提交的字段定位错误，不列出其他动作分支或回显对象内容', async () => {
  const { call } = fixture()
  const design = panel(3)
  const changes: AgentToolCall['arguments'][] = [{ field: 'food', delta: -1, clamp: 'false' }, { field: 'hp', value: { private: '不要回传' } }]
  const actions = [{ id: 'rest', label: '短休', effect: { kind: 'status.change', changes } }]
  expect(await call('preview_status_panel', { source: { kind: 'draft', design: { ...design, actions } } })).toEqual({
    status: 'invalid_arguments', message: 'source.design.actions[0].effect.changes[0].clamp：期望布尔值，实际收到字符串 "false"，' +
      'source.design.actions[0].effect.changes[1].value：期望数字或字符串或数组，实际收到对象',
  })
})
