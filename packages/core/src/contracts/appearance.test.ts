import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { chatCommandSchema } from './chat'
import { presetLibrarySchema } from './presets'

const entitySave = { type: 'entity.save', id: randomUUID(), revision: 1, name: '普通助手', instances: [], confirmedRemovedIds: [], confirmedSessionIds: [] }

it('无模块实体可以保存外观，预设保存命令不接受外观', () => {
  const appearance = { avatar: randomUUID(), cover: randomUUID() }
  expect(chatCommandSchema.safeParse({ ...entitySave, appearance }).success).toBe(true)
  expect(chatCommandSchema.safeParse({ type: 'preset.save', id: null, revision: 0, content: { name: '预设', description: '', modules: [], appearance } }).success).toBe(false)
})

it('读取旧预设库时只丢弃外观字段，仍拒绝未知字段', () => {
  const preset = { id: 'test', revision: 1, name: '预设', description: '', modules: [] }
  const stored = { ...preset, appearance: { avatar: randomUUID(), cover: randomUUID() } }
  const library = { schemaVersion: 1, revision: 1, presets: [stored] }
  expect(presetLibrarySchema.parse(library)).toEqual({ ...library, presets: [preset] })
  expect(presetLibrarySchema.safeParse({ ...library, presets: [{ ...stored, extra: true }] }).success).toBe(false)
})

it('外观只接受本地素材身份，不接受路径、远程链接和会话覆盖', () => {
  for (const avatar of ['../../secret', 'file:///C:/secret.png', 'https://example.com/avatar.png']) {
    expect(chatCommandSchema.safeParse({ ...entitySave, appearance: { avatar, cover: null } }).success).toBe(false)
  }
  expect(chatCommandSchema.safeParse({ type: 'session.settings', sessionId: randomUUID(), version: 1, settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null, appearance: { avatar: randomUUID(), cover: null } } }).success).toBe(false)
})
