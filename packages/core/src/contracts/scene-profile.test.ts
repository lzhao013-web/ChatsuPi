import { describe, expect, it } from 'vitest'
import { chatCommandSchema, sceneMember, type Entity, type SceneOptions } from './chat'

const a = '10000000-0000-4000-8000-000000000001'
const b = '10000000-0000-4000-8000-000000000002'
const entity: Entity = { id: a, revision: 1, name: '原名', appearance: { avatar: a, cover: null, portrait: b }, instances: [] }

describe('场景成员配置', () => {
  it('成员覆盖逐项继承，清空立绘不影响原实体或同场其他人', () => {
    const options: SceneOptions = { members: { [a]: { name: '场景名称', portrait: null, modelProfileId: b } } }
    expect(sceneMember(entity, options)).toMatchObject({ name: '场景名称', appearance: { avatar: a, portrait: null } })
    expect(sceneMember({ ...entity, id: b }, options).name).toBe('原名')
    expect(sceneMember(entity, undefined).appearance?.portrait).toBe(b)
  })
  it('旧命令继续可用，场景只接受受支持的配置与历史策略', () => {
    const command = { type: 'scene.create', name: '会议', background: '', memberIds: [a] }
    expect(chatCommandSchema.parse(command)).toEqual(command)
    expect(chatCommandSchema.safeParse({ ...command, options: { history: 'present' } }).success).toBe(true)
    expect(chatCommandSchema.safeParse({ ...command, options: { history: 'invalid' } }).success).toBe(false)
    expect(chatCommandSchema.safeParse({ ...command, options: { members: { [b]: { apiKey: 'secret' } } } }).success).toBe(false)
  })
})
