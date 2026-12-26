import { randomInt } from 'node:crypto'
import { checkTerms, sheetItems, type CharacterSheet, type Check, type DiceRecord, type DiceView } from '../contracts/dice'
import type { Entity, Session, SessionContext } from '../contracts/chat'
import type { ModuleRegistry } from '../modules/registry'
import { activeInstance } from './scene-profile'

export function savedSheet(context: SessionContext, messages: Session['messages'], id: string) {
  const edits = context.diceEdits?.[id]
  const last = edits && messages.findLast(m => edits[m.id])
  return last ? edits[last.id] : context.diceSheets?.[id]
}

export function sessionDice(registry: ModuleRegistry, entity: Entity, session: Session, replacing?: string): DiceView | undefined {
  const { context, messages } = session
  for (const instance of entity.instances) {
    const { instanceId } = instance
    if (!activeInstance(context, instance)) continue
    const base = registry.diceSheet(instance)
    if (!base) continue
    const sheet = savedSheet(context, messages, instanceId) ?? base
    const last = messages.at(replacing && messages.at(-1)?.id === replacing ? -2 : -1)
    const ruling = last?.dice?.instanceId === instanceId && !context.hiddenMessages?.includes(last.id) && context.entries.some(e =>
      e.enabled && e.source.kind === 'message' && e.source.messageId === last.id && e.mode.kind === 'message' && e.mode.role === 'user') ? last.dice : undefined
    return { instanceId, entityRevision: entity.revision, sheet, ruling }
  }
}

export function saveSheet(session: Session, instanceId: string, sheet: CharacterSheet) {
  const anchor = session.messages.at(-1)?.id
  if (!anchor) (session.context.diceSheets ??= {})[instanceId] = sheet
  else ((session.context.diceEdits ??= {})[instanceId] ??= {})[anchor] = sheet
}

export function resolveCheck({ sheet, instanceId }: DiceView, check: Check, roll = () => randomInt(1, 21)) {
  const { modifier, bonus, issue } = checkTerms(sheet, check)
  if (issue) throw new Error(issue)
  const face = roll(), total = face + modifier + bonus, success = total >= check.dc
  const next = { ...sheet }, changes: string[] = []
  if (check.consume) {
    const equipment = sheetItems(sheet.equipment)
    equipment.splice(equipment.indexOf(check.consume), 1)
    next.equipment = equipment.join('、')
    changes.push(`消耗：${check.consume} × 1`)
  }
  if (check.spend || (check.reward && success)) {
    next.money += (success ? check.reward ?? 0 : 0) - (check.spend ?? 0)
    changes.push(`金钱：${sheet.money} → ${next.money}`)
  }
  if (!success && check.damage) {
    next.hp = Math.max(0, next.hp - check.damage)
    changes.push(`生命值：${sheet.hp} → ${next.hp}`)
  }
  const record: DiceRecord = { instanceId, check, face, modifier, bonus, total, success, changes }
  return { record, next }
}
