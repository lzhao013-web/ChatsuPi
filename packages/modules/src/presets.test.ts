import { processingFile } from '../../../tests/fixtures/processing'
import { entityFileSchema } from '@chatsupi/core/exchange'
import { processingFlowSchema } from '@chatsupi/core/processing'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ModuleRegistry } from '@chatsupi/core/modules'
import { clonePreset, instantiatePreset, templatesFromInstances } from '@chatsupi/core/presets'
import { presetLibrarySchema, type GlobalPreset } from '@chatsupi/core/preset-contracts'
import { chatCommandSchema } from '@chatsupi/core/chat-contracts'
import { registerBuiltinModules } from './index'
import { assistantExtensions, assistantPreset } from '../../../apps/desktop/src/presets/assistant'
import { rpExtensions, rpPreset } from '../../../apps/desktop/src/presets/rp'

function registry() {
  const result = new ModuleRegistry()
  registerBuiltinModules(result, { hasKey: () => false, readKey: () => { throw new Error('不应读取凭据') } })
  return result
}
describe('全局预设模板', () => {
  it('示例是可序列化数据，实体、模板条目和副本拥有不同身份与配置对象', () => {
    const presets = [assistantPreset, rpPreset, ...assistantExtensions, ...rpExtensions]
    const modules = registry()
    presetLibrarySchema.parse({ schemaVersion: 1, revision: 1, presets: JSON.parse(JSON.stringify(presets)) })
    for (const preset of presets) {
      const a = instantiatePreset(preset), b = instantiatePreset(preset), copy = clonePreset(preset, '副本')
      modules.validate(a)
      expect(a.map((item) => item.instanceId)).not.toEqual(b.map((item) => item.instanceId))
      expect(a.some((item) => preset.modules.some((template) => template.templateId === item.instanceId))).toBe(false)
      expect(copy.id).not.toBe(preset.id); expect(copy.revision).toBe(1)
      expect(copy.modules[0].templateId).not.toBe(preset.modules[0].templateId)
      a[0].config.unrelated = '独立改动'; expect(b[0].config.unrelated).toBeUndefined(); expect(preset.modules[0].config.unrelated).toBeUndefined()
      expect(templatesFromInstances(b).map((item) => item.templateId)).not.toEqual(b.map((item) => item.instanceId))
    }
  })
  it('基础预设不带工具，工作助手只提供文件查阅和网页读取', () => {
    const modules = registry()
    const tools = (preset: GlobalPreset) => instantiatePreset(preset).flatMap(instance => modules.tools(instance).map(item => item.tool.name)).sort()
    expect(tools(assistantPreset)).toEqual([])
    expect(tools(rpPreset)).toEqual([])
    expect(tools(assistantExtensions.find(item => item.id === 'work-assistant')!)).toEqual(['list_directory', 'read_file', 'search_files', 'web_fetch'])
  })
  it('跨实例字段引用随实体导出、预设复制和重新装配切换到新实例', () => {
    const file = entityFileSchema.parse(processingFile())
    const original = instantiatePreset(file.content)
    const preset = { id: randomUUID(), revision: 1, name: '流程导出', description: '', modules: templatesFromInstances(original) }
    const copy = instantiatePreset(clonePreset(preset, '副本'))
    expect(original.map(i => i.instanceId)).not.toEqual(copy.map(i => i.instanceId))
    expect(copy.map(i => i.moduleId)).toEqual(['context-text', 'processing-flow'])
    const { before: [brief], after: [proof, final] } = processingFlowSchema.parse(copy[1].config.flow)
    expect(brief.id).not.toBe(processingFlowSchema.parse(original[1].config.flow).before[0].id)
    expect(brief.step.fields[0].source.$instance).toBe(proof.id)
    expect(proof.step.fields[0].source.$instance).toBe(brief.id)
    expect(final.step.condition?.source.$instance).toBe(proof.id)
    registry().validate(copy)
  })
  it('模板顶层不接受会话数据、人设正文、目录或凭据', () => {
    for (const key of ['messages', 'settings', 'workspaceDirectory', 'userPersonaId', 'apiKey', 'grants']) {
      expect(chatCommandSchema.safeParse({ type: 'preset.save', id: null, revision: 0, content: { name: '预设', description: '', modules: [], [key]: '不允许' } }).success).toBe(false)
    }
  })
  it('空预设库合法，重复预设或模板 ID 被拒绝', () => {
    expect(presetLibrarySchema.parse({ schemaVersion: 1, revision: 2, presets: [] }).presets).toEqual([])
    expect(() => presetLibrarySchema.parse({ schemaVersion: 1, revision: 1, presets: [assistantPreset, assistantPreset] })).toThrow('预设 ID 重复')
    expect(() => presetLibrarySchema.parse({ schemaVersion: 1, revision: 1, presets: [{ ...assistantPreset, modules: [assistantPreset.modules[0], assistantPreset.modules[0]] }] })).toThrow('模板条目 ID 重复')
  })
  it('不可用模块和配置版本保留在库结构中，创建时明确报错', () => {
    const preset: GlobalPreset = structuredClone(assistantPreset)
    preset.modules[0].moduleId = 'not-installed'; preset.modules[1].configVersion = 99
    const saved = presetLibrarySchema.parse({ schemaVersion: 1, revision: 1, presets: [preset] })
    expect(saved.presets[0]).toEqual(preset)
    const modules = registry(), instances = instantiatePreset(preset)
    expect(modules.issues(instances).join('\n')).toContain('模块不可用')
    expect(modules.issues(instances).join('\n')).toContain('版本不兼容')
    expect(() => modules.validate(instances)).toThrow('模块不可用')
  })
  it('多个资料有效，角色、人设和工具的重复装配被核心拒绝', () => {
    const modules = registry()
    for (const descriptor of modules.list()) {
      const instances = [0, 1].map(() => ({ instanceId: randomUUID(), moduleId: descriptor.moduleId, name: descriptor.name, configVersion: descriptor.configVersion, config: structuredClone(descriptor.defaultConfig), enabled: true }))
      if (descriptor.repeatable) expect(() => modules.validate(instances)).not.toThrow()
      else expect(() => modules.validate(instances)).toThrow('不允许重复')
    }
  })
})
describe('模块目录契约', () => {
  it('模块拥有唯一默认配置和可序列化表单描述，列表改动不改变注册内容', () => {
    const modules = registry(), first = modules.list()
    expect(first.map(item => item.moduleId)).toEqual(expect.arrayContaining(['processing-flow', 'visual-link', 'dice', 'data-table']))
    expect(first.find(m => m.moduleId === 'processing-flow')?.repeatable).toBe(false)
    expect(first).toHaveLength(16)
    for (const item of first) {
      // 语音预设缺省时跟随全局默认，显式 null 表示不选用预设。
      const fields = item.fields.filter(field => field.kind !== 'speech-preset')
      expect(Object.keys(item.defaultConfig).sort()).toEqual(fields.flatMap(field => field.kind === 'data-table' ? [field.key, ...field.additionalKeys] : [field.key]).sort())
      expect(JSON.parse(JSON.stringify(item))).toEqual(item)
      modules.validate([{ instanceId: randomUUID(), moduleId: item.moduleId, name: item.name, enabled: true, configVersion: item.configVersion, config: item.defaultConfig }])
    }
    first[0].defaultConfig.text = '不能修改注册默认值'; first[0].fields[0].label = '不能修改声明'
    expect(modules.list()[0].defaultConfig.text).toBe(''); expect(modules.list()[0].fields[0].label).toBe('正文')
  })
  it('全局设置由模块声明，独立于实体装配，目录返回独立副本', () => {
    const modules = registry(), descriptors = modules.list()
    expect(descriptors.filter((item) => item.globalSettings).map((item) => item.moduleId)).toEqual(['context-text', 'status-panel', 'world-books', 'character', 'character-speech', 'user-persona', 'web-tools'])
    const persona = descriptors.find((item) => item.moduleId === 'user-persona')!
    const network = descriptors.find((item) => item.moduleId === 'web-tools')!
    expect(persona.globalSettings).toEqual({ editor: 'user-personas', label: '用户人设', description: '管理可供所有会话选择的人设，以及新会话的默认选择。', saveMode: 'global' })
    expect(network.globalSettings).toEqual({ editor: 'search-credentials', label: '网络工具', description: '管理所有实体共用的网页工具代理和搜索服务凭据。', saveMode: 'global' })
    persona.globalSettings!.label = '不能修改模块声明'
    expect(modules.list().find((item) => item.moduleId === 'user-persona')!.globalSettings!.label).toBe('用户人设')
    expect(persona.defaultConfig).toEqual({ relationship: '' })
    expect(network.defaultConfig).toEqual({ provider: 'tavily', search: true, fetch: true })
  })
})
