import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ChatMessage, Entity, ModuleInstance, SessionContext } from '../contracts/chat'
import type { ReplyResource } from '../contracts/entity-content'
import { statusPanelSchema } from '../contracts/status-panel'
import { ModuleRegistry, type ModuleDefinition } from '../modules/registry'
import { resourceScope, SessionPresentation } from './resource-presentation'

const definition: ModuleDefinition<Record<string, never>> = { moduleId: 'readings', name: '读数', configSchema: z.strictObject({}), configVersion: 1, version: '1', repeatable: true, defaultConfig: {}, editor: { category: 'content', description: '读数', fields: [], hints: [], variables: [] },
  publishContent: () => [{ key: 'current', label: '当前读数', kind: 'number', value: 0 }] }
const instance = (moduleId: string, instanceId: string): ModuleInstance => ({ moduleId, instanceId, name: moduleId, enabled: true, config: {}, configVersion: 1 })
const entity: Entity = { id: 'a', revision: 1, name: '甲', instances: [instance('readings', 'source'), instance('display', 'first'), instance('display', 'second')] }
const context: SessionContext = { entries: [], includedInstances: ['source', 'first', 'second'], instanceStates: {}, disabledTools: [], variableOverrides: {} }
const message: ChatMessage = { id: 'm', author: 'model', runId: 'v1', status: 'complete', edited: false, text: '', createdAt: '' }
const resource: ReplyResource = { id: 'r', owner: { entityId: 'a', instanceId: 'source' }, messageId: 'm', versionKey: 'v1', label: '记录', content: { kind: 'number', value: 5 } }

describe('提供者与展示者独立装配', () => {
  it('新模块无需专用界面即可同时展示当前值与回复产出。顺序决定同类型接管者，停用后交给下一个', () => {
    const registry = new ModuleRegistry()
    registry.register(definition)
    registry.register({ ...definition, moduleId: 'display', publishContent: undefined, presentContent: () => ({ automatic: ['number'], slots: [] }) })
    const other = { ...resource, id: 'b', owner: { entityId: 'b', instanceId: 'source' } }
    const old = { ...resource, id: 'old', versionKey: 'v0' }, unknown = { ...resource, id: 'orphan', owner: null }
    const text = { ...resource, id: 'text', content: { kind: 'text' as const, value: '' } }
    const replies = [resource, other, old, unknown, text]
    const show = (off: string[]) => {
      const ctx = { ...context, instanceStates: Object.fromEntries(off.map(id => [id, false])) }
      const includes = resourceScope(entity, ctx, [message])
      const host = new SessionPresentation()
      host.addMember(entity, ctx, registry, includes)
      return host.distribute(replies)
    }
    const first = show([])
    expect(first.resourceSurfaces.map(s => s.instanceId)).toEqual(['first'])
    expect(first.resourceSurfaces[0].resources.map(r => r.content.value)).toEqual([0, 5])
    expect(first.inlineResourceIds).toEqual(['b', 'old', 'orphan', 'text'])
    expect(show(['first']).resourceSurfaces[0].instanceId).toBe('second')
    expect(show(['source']).resourceSurfaces[0].resources).toEqual([])
    expect(show(['first', 'second']).inlineResourceIds).toEqual(replies.map(r => r.id))
  })
  it.each([{ kind: 'number' as const, value: 5 }, { kind: 'audio' as const, value: '声轨素材 ID' }])(
    '指定位置优先接收单件 $kind 资源，未指定或失效的产出仍按类型回退', content => {
      const registry = new ModuleRegistry()
      registry.register(definition)
      registry.register({ ...definition, moduleId: 'auto', publishContent: undefined, presentContent: () => ({ automatic: [content.kind], slots: [] }) })
      registry.register({ ...definition, moduleId: 'targeted', publishContent: undefined, presentContent: () => ({
        automatic: [], slots: [{ slot: 'target', type: content.kind, label: '指定内容' }],
      }) })
      const speaker = { ...entity, instances: [entity.instances[0], instance('auto', 'first'), instance('targeted', 'second')] }
      const placement = { instanceId: 'second', slot: 'target' }, source = { ...resource, content }
      const replies = [{ ...source, placement }, { ...source, id: 'plain' },
        { ...source, id: 'bad-slot', placement: { ...placement, slot: 'deleted' } },
        { ...source, id: 'old', versionKey: 'v0', placement },
        { ...source, id: 'other', owner: { entityId: 'other', instanceId: 'source' }, placement }]
      const host = new SessionPresentation(), delivered: [string, string | undefined][] = []
      host.addMember(speaker, context, registry, resourceScope(speaker, context, [message]), new Map([['second', () => (r, slot) => { delivered.push([r.id, slot]) }]]))
      const result = host.distribute(replies)
      expect(delivered).toEqual([['r', 'target']])
      expect(result.resourceSurfaces[0].resources.map(({ id }) => id).filter(id => replies.some(r => r.id === id))).toEqual(['plain', 'bad-slot'])
      expect(result.inlineResourceIds).toEqual(['old', 'other'])
      expect(result.replyResources).toEqual(replies)
    })
  it('同一种类型只允许一个面板区域接管，纯资源布局无需假字段', () => {
    const area = `<panel-resources type="audio" label="播放器"></panel-resources>`
    expect(statusPanelSchema.safeParse({ fields: [], html: area }).success).toBe(true)
    expect(statusPanelSchema.safeParse({ fields: [], html: area.repeat(2) }).success).toBe(false)
    const named = (slot: string) => area.replace('<panel-resources', `<panel-resources slot="${slot}"`)
    expect(statusPanelSchema.safeParse({ fields: [], html: named('voice') + named('effects') + area }).success).toBe(true)
    expect(statusPanelSchema.safeParse({ fields: [], html: named('voice').repeat(2) }).success).toBe(false)
  })
})
