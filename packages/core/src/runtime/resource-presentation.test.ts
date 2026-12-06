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
    registry.register({ ...definition, moduleId: 'display', publishContent: undefined, presentContent: () => ['number'] })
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
  it('同一种类型只允许一个面板区域，纯资源布局无需假字段', () => {
    const area = { kind: 'resources', valueType: 'audio', label: '播放器' }
    expect(statusPanelSchema.safeParse({ fields: [], layout: area }).success).toBe(true)
    expect(statusPanelSchema.safeParse({ fields: [], layout: { kind: 'column', children: [area, area] } }).success).toBe(false)
  })
})
