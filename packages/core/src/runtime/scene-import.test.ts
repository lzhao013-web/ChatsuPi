import { describe, expect, it } from 'vitest'
import { chatCommandSchema } from '../contracts/chat'
import type { SceneFile } from '../contracts/exchange'
import { unpackScene } from './scene-import'

const member = crypto.randomUUID(), image = crypto.randomUUID(), source = crypto.randomUUID()
const module = { name: '来源', moduleId: 'text', configVersion: 1, enabled: true, instanceId: source, config: {} }
const file: SceneFile = { format: 'chatsupi.scene', version: 1, content: {
  name: '灯塔', background: '', images: { [image]: 'png' },
  options: { instances: [module], appearance: { cover: image, avatar: null } },
  members: [{ id: member, name: '守塔人', instances: [], imageLibrary: [{ id: image, name: '灯' }], profile: {
    portrait: null, instances: [{ ...module, instanceId: crypto.randomUUID(), config: { ref: { $instance: source }, picture: { $image: image }, text: source } }],
  } }],
} }

describe('场景分享文件', () => {
  it('跨装配引用指向副本，共用图片只复制一次，普通文本和显式空值不变', () => {
    const { scene, entities, images } = unpackScene(file, [], [])
    const id = entities[0].id, asset = entities[0].imageLibrary![0].id, instance = scene.options.instances![0].instanceId
    expect(id).not.toBe(member); expect(asset).not.toBe(image); expect(instance).not.toBe(source)
    expect(scene.memberIds).toEqual([id]); expect(images).toEqual({ [asset]: 'png' })
    expect(scene.options.appearance!.cover).toBe(asset)
    expect(scene.options.members![id]).toMatchObject({ portrait: null, instances: [
      { config: { ref: { $instance: instance }, picture: { $image: asset }, text: source } },
    ] })
  })
  it('文件不能夹带未选中的世界书，普通模块里的同名字段不算选书', () => {
    const book = { id: crypto.randomUUID(), name: '附加资料', entries: [] }
    const content = { ...file.content, worldBooks: [book], options: { instances: [{ ...module, config: { bookIds: [book.id] } }] } }
    expect(() => unpackScene({ ...file, content }, [], [])).toThrow('未引用')
  })
  it('命令入口拒绝重复成员、重复模块、缺图、非法书库、会话数据和本机模型绑定', () => {
    const accepts = (content: unknown) => chatCommandSchema.safeParse({ type: 'scene.import', file: { ...file, content } }).success
    const content = file.content
    expect(accepts(content)).toBe(true)
    expect(accepts({ ...content, members: [...content.members, { id: member, name: '重复', instances: [] }] })).toBe(false)
    expect(accepts({ ...content, options: { instances: [module, module] } })).toBe(false)
    expect(accepts({ ...content, images: {} })).toBe(false)
    const book = { id: crypto.randomUUID(), name: '资料', entries: [] }
    expect(accepts({ ...content, worldBooks: [book, book] })).toBe(false)
    expect(accepts({ ...content, worldBooks: [{ ...book, entries: [{}] }] })).toBe(false)
    expect(accepts({ ...content, messages: [] })).toBe(false)
    expect(accepts({ ...content, options: { modelProfileId: crypto.randomUUID() } })).toBe(false)
  })
})
