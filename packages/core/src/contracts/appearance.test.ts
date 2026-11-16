import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { chatCommandSchema } from './chat'
import { globalPresetSchema } from './presets'
import { clonePreset } from '../modules/presets'

it('无模块实体和预设可以保存独立外观，副本不共享可变配置', () => {
  const appearance = { avatar: randomUUID(), cover: randomUUID() }
  const command = { type: 'entity.save', id: randomUUID(), revision: 1, name: '普通助手', instances: [], confirmedRemovedIds: [], confirmedSessionIds: [], appearance }
  expect(chatCommandSchema.safeParse(command).success).toBe(true)
  const preset = globalPresetSchema.parse({ id: randomUUID(), revision: 1, name: '无角色模块', description: '', modules: [], appearance })
  const copy = clonePreset(preset, '副本')
  expect(copy.appearance).toEqual(appearance)
  expect(copy.appearance).not.toBe(preset.appearance)
})

it('外观只接受本地素材身份，不接受路径、远程链接和会话覆盖', () => {
  for (const avatar of ['../../secret', 'file:///C:/secret.png', 'https://example.com/avatar.png']) {
    expect(globalPresetSchema.safeParse({ id: 'test', revision: 1, name: '预设', description: '', modules: [], appearance: { avatar, cover: null } }).success).toBe(false)
  }
  expect(chatCommandSchema.safeParse({ type: 'session.settings', sessionId: randomUUID(), version: 1, settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null, appearance: { avatar: randomUUID(), cover: null } } }).success).toBe(false)
})
