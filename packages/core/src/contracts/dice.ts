import { z } from 'zod'

export const abilities = ['力量', '敏捷', '体质', '智力', '感知', '魅力'] as const
const score = z.int().min(1).max(20)
export const sheetSchema = z.strictObject({
  力量: score, 敏捷: score, 体质: score, 智力: score, 感知: score, 魅力: score,
  hp: z.int().min(0).max(9999), money: z.int().min(0).max(999999999),
  skills: z.string().max(500), equipment: z.string().max(2000),
})
export type CharacterSheet = z.infer<typeof sheetSchema>
export interface DiceView {
  instanceId: string; entityRevision: number; sheet: CharacterSheet; ruling?: DiceRecord
  inventory?: { summary: string; next?: CharacterSheet; issue?: string }
}
const name = z.string().trim().min(1).max(80).regex(/^[^、,，\r\n]+$/u)
export const inventorySchema = z.strictObject({
  money: z.int().min(-999999999).max(999999999).optional(),
  add: z.array(name).min(1).max(12).optional(), remove: z.array(name).min(1).max(12).optional(),
}).refine(value => value.money || value.add || value.remove, '请填写实际收支或物品变化。')
export type InventoryChange = z.infer<typeof inventorySchema>
export const checkSchema = z.strictObject({
  ability: z.enum(abilities), dc: z.int().min(1).max(30), skill: name.optional(),
  goal: z.string().trim().min(1).max(160), risk: z.string().trim().min(1).max(160),
  damage: z.int().min(1).max(9999).optional().describe('仅失败时损失的生命值'),
  spend: z.int().min(1).max(999999999).optional().describe('尝试就要支付的金额'),
  consume: name.optional().describe('尝试就消耗一件的物品原名'),
  reward: z.int().min(1).max(999999999).optional().describe('成功后当场获得的金额'),
})
export type Check = z.infer<typeof checkSchema>
export interface DiceRecord {
  instanceId: string; check: Check; face: number; modifier: number; bonus: number; total: number; success: boolean
  changes: string[]
}
export const sheetItems = (text: string) => text.split(/[、,，\r\n]/u).map(s => s.trim()).filter(Boolean)
export const modifier = (score: number) => Math.floor((score - 10) / 2)
export const signed = (value: number) => value < 0 ? `−${-value}` : `+${value}`
export const checkLabel = (check: Check) => `${check.ability}检定 · DC ${check.dc}`
export function inventoryOffer(sheet: CharacterSheet, change: InventoryChange): NonNullable<DiceView['inventory']> {
  const money = sheet.money + (change.money ?? 0)
  const summary = [change.money && `金钱 ${sheet.money} → ${money}`, change.add && `收到：${change.add.join('、')}`,
    change.remove && `交出：${change.remove.join('、')}`].filter(Boolean).join('　')
  const items = sheetItems(sheet.equipment)
  for (const name of change.remove ?? []) {
    const index = items.indexOf(name)
    if (index < 0) return { summary, issue: `角色卡里没有「${name}」。` }
    items.splice(index, 1)
  }
  const equipment = change.add || change.remove ? items.concat(change.add ?? []).join('、') : sheet.equipment
  const result = sheetSchema.safeParse({ ...sheet, money, equipment })
  return result.success ? { summary, next: result.data } : { summary, issue: '余额不足或超出角色卡的记录范围。' }
}
export function checkTerms(sheet: CharacterSheet, check: Check) {
  const { ability, skill, consume, spend = 0, reward = 0 } = check
  const issue = skill && !sheetItems(sheet.skills).includes(skill) ? `角色没有「${skill}」技能。`
    : consume && !sheetItems(sheet.equipment).includes(consume) ? `缺少「${consume}」。`
      : sheet.money < spend ? '金钱不足。' : sheet.money - spend + reward > 999999999 ? '结算后金钱超出上限。' : null
  return { modifier: modifier(sheet[ability]), bonus: skill ? 2 : 0, issue }
}
export function checkOutcome({ check, success }: DiceRecord) {
  return success ? `达成目标：${check.goal}` : `未能达成：${check.goal}。后果：${check.risk}`
}
export function checkFormula({ face, modifier, bonus, total }: DiceRecord) {
  return `${face} ${signed(modifier)}${bonus ? ` +${bonus}` : ''} = ${total}`
}
export function checkSummary(record: DiceRecord) {
  return [`【${checkLabel(record.check)}${record.check.skill ? ` · ${record.check.skill}` : ''}】d20：${checkFormula(record)}，检定${record.success ? '成功' : '失败'}。`,
    checkOutcome(record), ...record.changes].join('\n')
}
