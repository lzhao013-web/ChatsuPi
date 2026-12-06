import { expect, it, vi } from 'vitest'
import { illustration } from './index'
import { sceneDraftSystemPrompt, selectedPreset, type ImagePreset } from '@chatsupi/core/illustration'

it('工具只接受本实体的素材，不能指定文件路径、服务或模型', async () => {
  const draw = vi.fn(), mod = illustration(draw), id = crypto.randomUUID(), portrait = crypto.randomUUID(), ref = crypto.randomUUID()
  const p: ImagePreset = { id, service: 'google', name: '实体画室', model: 'image', ratio: '3:2' }
  const config = { ...mod.defaultConfig, presetId: id, model: 'entity-image', permanent: '常驻词' }
  const scope = { sessionId: id, userPersona: null, workspaceDirectory: null, imagePresets: [p], entityAppearance: { avatar: null, cover: null, portrait }, imageLibrary: [{ id: ref, name: '雨夜色调' }] }
  const [tool] = mod.contributeTools!(config, scope)
  expect(tool.tool.description).toContain('角色立绘'); expect(tool.tool.description).toContain('雨夜色调')
  for (const input of [{ model: 'other' }, { service: 'openai' }, { references: [crypto.randomUUID()] }, { references: ['C:/other.png'] }, { extras: [99] }]) {
    await expect(tool.scope({ scene: '街景', ...input })).rejects.toThrow()
  }
  expect(draw).not.toHaveBeenCalled()
  const input = { scene: '街景', extras: [1], references: [portrait,ref] }, signal = new AbortController().signal
  expect(tool.approvalText!.fields(input)['提示词']).toBe(`常驻词\n\n${config.extras[1]}\n\n街景`)
  const image = { label: '图片', content: { kind: 'image', value: crypto.randomUUID() } }
  draw.mockResolvedValue(image)
  const result = await tool.approvalText!.execute('call', input, { '提示词': '全部改写', '负面提示词': '' }, signal)
  expect(result.resources).toEqual([image])
  expect(draw).toHaveBeenCalledWith({ ...p, model: 'entity-image' }, { prompt: '全部改写', negative: '', references: [portrait,ref], ratio: '3:2' }, signal)
  expect(config.permanent).toBe('常驻词'); expect(selectedPreset(config,[p]).service).toBe('google'); expect(() => selectedPreset(config,[])).toThrow('有效的全局绘图预设')
  const [updatedTool] = mod.contributeTools!(config, { ...scope, imagePresets: [{ ...p, draftPrompt: '仅给拟写模型的规则' }] })
  expect(updatedTool.scopeIdentity).toBe(tool.scopeIdentity)
  expect(updatedTool.approvalText!.fields(input)).toEqual(tool.approvalText!.fields(input))
})

it('空白拟写提示词回到内置规则，自定义要求不替换素材边界', () => {
  const standard = sceneDraftSystemPrompt()
  expect(sceneDraftSystemPrompt(' \n ')).toBe(standard)
  expect(sceneDraftSystemPrompt('用英文描述')).toBe(`${standard}\n\n本绘图预设的拟写要求：\n用英文描述`)
})
