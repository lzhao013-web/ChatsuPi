import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { appearanceImageIds, backgroundWashSchema, entityAppearanceSchema, globalAppearanceSchema, resolveReadingTypography } from './appearance'
import { unpackEntityImages } from './exchange'
import { instantiatePreset } from '../modules/presets'
import { chatCommandSchema } from './chat'
import { presetLibrarySchema } from './presets'

const entitySave = { type: 'entity.save', id: randomUUID(), revision: 1, name: '普通助手', instances: [], confirmedRemovedIds: [], confirmedSessionIds: [] }

it('导入实体时公开内容绑定引用新素材和新实例，普通文本中的相同 ID 不变', () => {
  const image = randomUUID(), instance = randomUUID()
  const modules = [{ templateId: instance, moduleId: 'status-panel', configVersion: 2, name: '资料', enabled: true,
    config: { contentBindings: { art: { source: { $image: image }, key: 'image' }, text: { source: { $instance: instance }, key: image } } } }]
  const assets = unpackEntityImages({ name: '资料卡', modules, imageLibrary: [{ id: image, name: '配色图' }], images: { [image]: 'png' } })
  const [copy] = instantiatePreset({ modules }, assets.ids)
  expect(copy.instanceId).not.toBe(instance)
  expect(assets.settings.imageLibrary![0].id).not.toBe(image)
  expect(copy.config.contentBindings).toEqual({ art: { source: { $image: assets.settings.imageLibrary![0].id }, key: 'image' }, text: { source: { $instance: copy.instanceId }, key: image } })
})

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

it('全局与实体外观支持阅读排版、主题、遮罩与立绘字段，且仅提取图片素材 ID', () => {
  const bg = randomUUID(), avatar = randomUUID(), portrait = randomUUID()
  const global = globalAppearanceSchema.parse({
    background: bg,
    backgroundWash: 0.62,
    theme: 'dark',
    typography: { readingWidth: 'compact', fontSize: 16.5, lineHeight: 2, bodyFont: 'serif', dialogueFont: 'wenkai', emphasisStyle: 'soft-kai' },
  })
  expect(appearanceImageIds(global)).toEqual([bg])
  expect(resolveReadingTypography(global.typography)).toMatchObject({ readingWidth: 'compact', fontSize: 16.5, lineHeight: 2, codeFont: 'jetbrains-mono' })
  expect(resolveReadingTypography()).toMatchObject({ readingWidth: 'wide', fontSize: 15.5, lineHeight: 1.82 })
  const entity = { avatar, cover: null, portrait, background: bg, backgroundWash: 0.7 }
  expect(chatCommandSchema.safeParse({ ...entitySave, appearance: entity }).success).toBe(true)
  expect(appearanceImageIds(entity)).toEqual([avatar, portrait, bg])
  expect(globalAppearanceSchema.safeParse({ background: null, typography: { fontSize: 99 } }).success).toBe(false)
})

it('系统字体配置只保存字体家族名称，正文和对白仍可使用预设', () => {
  const typography = { bodyFont: { family: 'Noto Sans CJK SC' }, dialogueFont: 'match-body', codeFont: { family: 'Fira Code' } }
  expect(globalAppearanceSchema.parse({ background: null, typography }).typography).toEqual(typography)
  for (const dialogueFont of [{ family: '' }, { family: 'Noto Sans', path: 'font.ttf' }]) {
    expect(globalAppearanceSchema.safeParse({ background: null, typography: { dialogueFont } }).success).toBe(false)
  }
})

it('背景遮罩浓度支持 0% 和 100%，拒绝超出范围的值', () => {
  expect(backgroundWashSchema.parse(0)).toBe(0)
  expect(backgroundWashSchema.parse(1)).toBe(1)
  expect(backgroundWashSchema.safeParse(-0.01).success).toBe(false)
  expect(backgroundWashSchema.safeParse(1.01).success).toBe(false)
})

it('全局和实体配色都只接受合法的强调色与底色', () => {
  const appearance = { background: null, theme: 'system', palette: { accent: '#3E826A', base: '#82998a' } }
  expect(globalAppearanceSchema.parse(appearance)).toEqual({ ...appearance, palette: { accent: '#3e826a', base: '#82998a' } })
  expect(globalAppearanceSchema.parse({ background: null, palette: { accent: '#ffffff' } }).palette).toEqual({ accent: '#ffffff' })
  for (const palette of [{ accent: 'red' }, { base: '#aaa' }, { base: '#112233ff' }, { accent: '#ffffff', warning: '#ffffff' }]) {
    expect(globalAppearanceSchema.safeParse({ background: null, palette }).success).toBe(false)
  }
  const entity = { avatar: null, cover: null }
  expect(entityAppearanceSchema.parse({ ...entity, palette: appearance.palette }).palette).toEqual({ accent: '#3e826a', base: '#82998a' })
  expect(entityAppearanceSchema.safeParse({ ...entity, palette: { accent: 'red' } }).success).toBe(false)
})

it('实体外观只保存显式选择，导入时保留排版、立绘布局并让素材和立绘共用新引用', () => {
  const portrait = randomUUID()
  const appearance = { avatar: null, cover: null, portrait, typography: { readingWidth: 'compact' }, readingLayout: 'continuous',
    portraitLayout: { mode: 'pinned', side: 'left', width: 30, opacity: 85 } } as const
  expect(chatCommandSchema.parse({ ...entitySave, appearance })).toMatchObject({ appearance })
  expect(entityAppearanceSchema.parse({ avatar: null, cover: null })).toEqual({ avatar: null, cover: null })
  for (const invalid of [{ width: 120 }, { opacity: -1 }, { side: 'up' }, { mode: 'unknown' }]) {
    expect(entityAppearanceSchema.safeParse({ ...appearance, portraitLayout: { ...appearance.portraitLayout, ...invalid } }).success).toBe(false)
  }
  const imported = unpackEntityImages({ name: '旅人', modules: [], appearance, imageLibrary: [{ id: portrait, name: '冬装' }], images: { [portrait]: 'png' } })
  const id = imported.settings.imageLibrary![0].id
  expect(id).not.toBe(portrait)
  expect(imported.settings.appearance).toEqual({ ...appearance, portrait: id })
})

it('会话阅读布局可以单独覆盖或清空，不替换回复展示', () => {
  const target = { sessionId: randomUUID(), version: 1 }
  const settings = { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null, replyDisplayMode: 'compact', readingLayout: 'chat' }
  expect(chatCommandSchema.parse({ type: 'session.settings', ...target, settings })).toMatchObject({ settings })
  expect(chatCommandSchema.safeParse({ type: 'session.settings', ...target, settings: { ...settings, readingLayout: 'compact' } }).success).toBe(false)
  expect(chatCommandSchema.safeParse({ type: 'session.display', ...target, mode: 'compact', readingLayout: null }).success).toBe(true)
})

it('全局和实体可省略背景模糊设置，或保存 0 到 20 像素之间的数值', () => {
  for (const [schema, appearance] of [[globalAppearanceSchema, { background: null }], [entityAppearanceSchema, { avatar: null, cover: null }]] as const) {
    expect(schema.parse(appearance)).toEqual(appearance)
    for (const backgroundBlur of [0, 0.1, 4, 4.2, 20]) {
      expect(schema.parse({ ...appearance, backgroundBlur })).toEqual({ ...appearance, backgroundBlur })
    }
    for (const backgroundBlur of [-0.1, 20.1]) {
      expect(schema.safeParse({ ...appearance, backgroundBlur }).success).toBe(false)
    }
  }
})
