import type { Entity, MessageImage, Session } from '../contracts/chat'
import type { ResourcePublication } from '../contracts/entity-content'
import type { PanelResourceRef, SettlementInput } from '../contracts/processing-resume'
import type { StatusTurn } from '../storage/status-store'
import type { ToolStore } from '../storage/tool-store'
import { ReplyResourceStore } from '../storage/reply-resources'
import type { ChatStore } from '../storage/chat-store'
import { resourceScope } from './resource-presentation'

/** 附图只取实际输入，历史工具产出只取当前成员可见、已选版本。原件不进入结算请求。 */
export function panelResources(store: ChatStore, session: Session, entity: Entity, frame: SettlementInput,
  attachments: readonly MessageImage[], runs: ReadonlySet<string>, replaced?: string): PanelResourceRef[] {
  const kinds = new Set(frame.slots?.map(slot => slot.type))
  if (!kinds.size) return []
  const candidates: PanelResourceRef[] = kinds.has('image') ? attachments.map(({ resourceId, assetId }, i) =>
    ({ resourceId, assetId, type: 'image', label: `消息附图 ${i + 1}` })) : []
  const enabled = new Set(session.context.entries.flatMap(e => e.enabled && e.source.kind === 'message' ? [e.source.messageId] : []))
  const visible = resourceScope(entity, session.context, session.messages)
  for (const resource of new ReplyResourceStore(store.db).list(session.id)) {
    if (!kinds.has(resource.content.kind)) continue
    const current = runs.has(resource.versionKey)
    if (!current && (resource.messageId === replaced || !enabled.has(resource.messageId) || !visible(resource))) continue
    candidates.push({ resourceId: resource.id, type: resource.content.kind, label: `${current ? '本轮' : '历史'} · ${resource.label}` })
  }
  return candidates
}

/** 先核对整批引用。跨轮只新增引用，不挪动旧回复的展示位置。 */
export function preparePlacements(tools: ToolStore, sessionId: string, runId: string, turn: StatusTurn, inherited?: ReadonlyMap<string, string>) {
  const publish: ResourcePublication[] = []
  const moves: { id: string; slot: string }[] = []
  for (const { slot, resourceId, content } of turn.placements ?? []) {
    const target = turn.slots!.find(s => s.slot === slot)!
    if (content) {
      publish.push({ label: target.label, content, slot })
      continue
    }
    const ref = turn.candidates!.find(item => item.resourceId === resourceId)!
    if (ref.assetId) {
      publish.push({ label: target.label, content: { kind: 'image', value: ref.assetId }, slot })
      continue
    }
    const resource = tools.resource(sessionId, inherited?.get(ref.resourceId) ?? ref.resourceId)
    if (!resource || resource.content.kind !== target.type) return null
    if (resource.versionKey === runId) {
      if (resource.placement && resource.placement.instanceId !== turn.instanceId) return null
      moves.push({ id: resource.id, slot })
    } else publish.push({ label: resource.label, content: resource.content, slot })
  }
  return () => {
    for (const { id, slot } of moves) tools.placeResource(sessionId, id, { instanceId: turn.instanceId, slot })
    if (publish.length) tools.publish(runId, turn.instanceId, publish)
  }
}
