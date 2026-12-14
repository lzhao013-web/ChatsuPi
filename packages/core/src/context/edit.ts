import { randomUUID } from 'node:crypto'
import type { ChatCommand, ContextEntry, CustomEntry, Entity, ModuleEntry, Session } from '../contracts/chat'
import type { ModuleRegistry } from '../modules/registry'
import { contributionFor, resolveContext } from './compile'
import { projectReferences } from './references'

export type ContextCommand = Extract<ChatCommand, { type: 'entry.save' | 'entry.state' | 'entry.reset' | 'entry.move' | 'custom.create' | 'custom.save' | 'custom.delete' }>

export async function updateContext(session: Session, entity: Entity, registry: ModuleRegistry, command: ContextCommand, assertMessageEditable: (messageId: string) => void, regexMilliseconds?: number): Promise<string | undefined> {
  if (command.type === 'custom.create') {
    const id = randomUUID()
    session.context.entries.push({
      id, source: { kind: 'custom' }, name: command.name, text: command.text, enabled: command.enabled,
      mode: command.mode, template: command.template ?? false,
    })
    return id
  }
  const projected = projectReferences(entity, session, registry)
  const projectedEntry = projected.entries.find((item) => item.id === command.entryId)
  const reference = projected.declarations.get(command.entryId)
  if (!projectedEntry) throw new Error('上下文条目不属于当前会话')
  const entry = reference ? projectedEntry : session.context.entries.find((item) => item.id === projectedEntry.id)!
  if ('followPlacement' in entry && entry.followPlacement) entry.mode = (projectedEntry as ModuleEntry).mode
  if (reference && command.type === 'entry.move') throw new Error('世界书条目按书库中的插入顺序排列')
  if (entry.source.kind === 'message') assertMessageEditable(entry.source.messageId)
  switch (command.type) {
    case 'entry.save': {
      if (entry.source.kind !== 'module') throw new Error('此入口只修改模块贡献')
      const module = entry as ModuleEntry
      if (!reference && entity.instances.some((instance) => instance.instanceId === module.source.instanceId && registry.memoryConfig(instance))) {
        if (command.override !== null || command.template) throw new Error('记忆本正文请在条目列表编辑，不支持覆盖整本或展开宏')
        if (JSON.stringify(command.mode) === JSON.stringify(contributionFor(entity, module, registry).contribution.mode)) module.followPlacement = true
        else delete module.followPlacement
      }
      module.enabled = command.enabled; module.override = command.override; module.mode = command.mode
      if (command.template !== undefined) module.template = command.template
      break
    }
    case 'entry.state': entry.enabled = command.enabled; break
    case 'entry.reset': {
      if (entry.source.kind !== 'module') throw new Error('只有模块贡献具有可恢复的默认值')
      const module = entry as ModuleEntry
      if (command.field === 'participation') module.enabled = true
      else {
        const contribution = reference ?? contributionFor(entity, module, registry).contribution
        if (command.field === 'content') module.override = null
        else if (command.field === 'template') module.template = contribution.template
        else { module.mode = structuredClone(contribution.mode); if (contribution.memoryScope) module.followPlacement = true }
      }
      break
    }
    case 'custom.save': {
      if (entry.source.kind !== 'custom') throw new Error('此入口只修改自定义上下文')
      const custom = entry as CustomEntry
      custom.name = command.name; custom.text = command.text; custom.enabled = command.enabled; custom.mode = command.mode
      if (command.template !== undefined) custom.template = command.template
      break
    }
    case 'custom.delete': {
      if (entry.source.kind !== 'custom') throw new Error('此入口只能删除自定义上下文')
      session.context.entries = session.context.entries.filter((item) => item.id !== entry.id)
      break
    }
    case 'entry.move': {
      if (entry.mode.kind === 'message') throw new Error('请从聊天区调整普通消息顺序')
      let peers: ContextEntry[]
      if (entry.mode.kind === 'system') peers = projected.entries.filter((item) => item.mode.kind === 'system' && !projected.declarations.has(item.id))
      else {
        const { items } = await resolveContext(entity, session, registry, undefined, undefined, regexMilliseconds)
        const position = items.find((item) => item.entryId === entry.id)!.position
        if (items.some((item) => item.issue && item.source.kind === 'message')) throw new Error('无法计算消息位置，请检查参与上下文的消息。')
        if (!position) throw new Error('请先修正失效的位置，再调整同位置顺序')
        const peerIds = new Set(items.filter((item) => !item.reference && item.position?.boundary === position.boundary).map((item) => item.entryId))
        peers = session.context.entries.filter((item) => peerIds.has(item.id))
      }
      const index = peers.findIndex((item) => item.id === entry.id)
      const other = peers[index + (command.direction === 'up' ? -1 : 1)]
      if (!other) throw new Error('已到区域或同位置边界，跨位置移动请编辑注入位置')
      if (other.source.kind === 'message') assertMessageEditable(other.source.messageId)
      const a = session.context.entries.indexOf(entry), b = session.context.entries.findIndex((item) => item.id === other.id)
      ;[session.context.entries[a], session.context.entries[b]] = [other, entry]
      break
    }
  }
  if (reference && entry.source.kind === 'module') {
    const module = entry as ModuleEntry
    const modeChanged = JSON.stringify(module.mode) !== JSON.stringify(reference.mode)
    const templateChanged = module.template !== reference.template
    session.context.entries = session.context.entries.filter((item) => item.id !== entry.id)
    if (!module.enabled || module.override !== null || modeChanged || templateChanged) session.context.entries.push({
      ...module, referenceOverrides: { ...(modeChanged ? { mode: true } : {}), ...(templateChanged ? { template: true } : {}) },
    })
  }
}
