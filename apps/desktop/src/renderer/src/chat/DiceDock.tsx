import { useState, type RefObject } from 'react'
import { Dices } from 'lucide-react'
import { abilities, checkFormula, checkLabel, checkOutcome, checkSchema, checkTerms, modifier, sheetItems, signed,
  type CharacterSheet, type Check, type DiceRecord, type DiceView } from '@chatsupi/core/dice'
import type { ChatCommand, ChatResult, Session } from '@chatsupi/core/chat-contracts'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import type { useChat } from './useChat'
import './dice.css'

type Execute = ReturnType<typeof useChat>['execute']
export interface DicePrompt {
  dice: DiceView
  command: Extract<ChatCommand, { type: 'status.action' }>
  check: Check
  text: string
}
type Target = Pick<Session, 'version'> & { sessionId: string; instanceId: string; entityRevision: number }
type Result = Extract<ChatResult, { kind: 'dice' }>

function Die({ face, rolling }: { face?: number; rolling?: boolean }) {
  return <svg className="dice-face" data-rolling={rolling || undefined} viewBox="0 0 100 110" aria-hidden="true">
    <path d="M50 3 96 29V81L50 107 4 81V29Z" fill="var(--primary-soft)" stroke="currentColor" strokeWidth="3" />
    <path d="M4 29 50 21 96 29 82 78 50 107 18 78 4 29M50 3V21L18 78H82L50 21M4 81 18 78M96 81 82 78" fill="none" stroke="currentColor" strokeWidth="2" />
    <text x="50" y="67" textAnchor="middle" fill="currentColor" fontSize={face ? 26 : 17} fontWeight="700">{face ?? 'd20'}</text>
  </svg>
}

export function DiceReceipt({ record }: { record: DiceRecord }) {
  return <section className="dice-receipt" aria-label="检定记录" data-success={record.success}>
    <Die face={record.face} />
    <div><div className="dice-line"><strong>检定{record.success ? '成功' : '失败'}</strong>
      <span>{checkLabel(record.check)}{record.check.skill && ` · ${record.check.skill}`}</span><b>{checkFormula(record)}</b></div>
      <p>{checkOutcome(record)}</p>
      {record.changes.length > 0 && <p>{record.changes.join('　')}</p>}
    </div>
  </section>
}

function SheetEditor({ sheet, target, close, execute }: { sheet: CharacterSheet; target: Target; close: () => void; execute: Execute }) {
  const [draft, update] = useState(sheet)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const save = async () => {
    setSaving(true)
    try { await execute({ type: 'dice.edit', ...target, sheet: draft }); close() }
    catch (e) { setError(e instanceof Error ? e.message : '角色卡未保存。'); setSaving(false) }
  }
  const number = (key: typeof abilities[number] | 'hp' | 'money', title: string, min: number, max: number) =>
    <label key={key}>{title}<input aria-label={key === 'hp' ? '生命值' : key === 'money' ? '金钱' : key} type="number" min={min} max={max} required
      value={Number.isNaN(draft[key]) ? '' : draft[key]} onChange={e => update({ ...draft, [key]: e.target.valueAsNumber })} /></label>
  return <Dialog title="本局角色卡" onClose={close} className="dice-dialog" footer={<>
    {error && <p role="alert" className="error-box">{error}</p>}
    <div className="app-dialog-actions"><Button variant="secondary" onClick={close}>取消</Button>
      <Button type="submit" form="dice-sheet-form" disabled={saving}>保存角色卡</Button></div></>}>
    <form className="dice-form" id="dice-sheet-form" onSubmit={e => { e.preventDefault(); void save() }}>
      <div className="dice-grid">{abilities.map(key => number(key, `${key} ${Number.isFinite(draft[key]) ? signed(modifier(draft[key])) : ''}`, 1, 20))}</div>
      <p className="hint">属性范围为 1 到 20。属性旁的数字是掷骰时的加值。修改只影响本局之后的行动。</p>
      <div className="dice-grid">{number('hp', '生命值', 0, 9999)}{number('money', '金钱', 0, 999999999)}</div>
      <label>技能<input maxLength={500} value={draft.skills} onChange={e => update({ ...draft, skills: e.target.value })} /></label>
      <label>装备和物品<textarea rows={3} maxLength={2000} value={draft.equipment} onChange={e => update({ ...draft, equipment: e.target.value })} /></label>
      <p className="hint">技能和物品用顿号分隔。同一种物品有几件就写几次。每次检定可以使用一项相关技能，额外加 2。</p>
    </form>
  </Dialog>
}

function FreeCheck({ check, sheet, update }: { check: Check; sheet: CharacterSheet; update: (next: Check) => void }) {
  const select = (name: 'skill' | 'consume', label: string, items: string) => items.trim() && <label>{label}
    <select value={check[name] ?? ''} onChange={e => update({ ...check, [name]: e.target.value || undefined })}>
      <option value="">无</option>{[...new Set(sheetItems(items))].map(item => <option key={item}>{item}</option>)}
    </select></label>
  return <>
    <label>行动目标<input maxLength={160} value={check.goal} placeholder="翻过仓库的围墙" onChange={e => update({ ...check, goal: e.target.value })} /></label>
    <div className="dice-grid"><label>属性<select value={check.ability} onChange={e => update({ ...check, ability: e.target.value as Check['ability'] })}>
      {abilities.map(key => <option key={key} value={key}>{key} {signed(modifier(sheet[key]))}</option>)}</select></label>
      <label>难度 DC<input type="number" min={1} max={30} value={check.dc || ''} onChange={e => update({ ...check, dc: Number(e.target.value) })} /></label>
      {select('skill', '技能', sheet.skills)}</div>
    <label>失败后果<input maxLength={160} value={check.risk} placeholder="从墙上跌落，惊动守卫" onChange={e => update({ ...check, risk: e.target.value })} /></label>
    <details><summary>伤害、消耗和报酬</summary><div className="dice-grid">
      {(['damage', 'spend', 'reward'] as const).map((field, i) => <label key={field}>{['失败扣血', '尝试付费', '成功收款'][i]}
        <input type="number" min={1} max={field === 'damage' ? 9999 : 999999999} value={check[field] ?? ''}
          onChange={e => update({ ...check, [field]: e.target.value ? Number(e.target.value) : undefined })} /></label>)}
      {select('consume', '尝试消耗一件', sheet.equipment)}
    </div></details>
  </>
}

function CheckDialog({ dice, prompt, target, close, execute, follow }: {
  dice: DiceView; prompt?: DicePrompt; target: Target; close: () => void; execute: Execute; follow: RefObject<boolean>
}) {
  const [check, update] = useState<Check>(prompt?.check ?? { goal: '', risk: '', ability: '敏捷', dc: 12 })
  const [error, setError] = useState('')
  const [rolling, setRolling] = useState(false)
  const [result, setResult] = useState<Result>()
  const terms = checkTerms(dice.sheet, check)
  const needed = check.dc - terms.modifier - terms.bonus
  const roll = async () => {
    setRolling(true); setError(''); follow.current = true
    try {
      const reply = await execute(prompt?.command ?? { type: 'dice.roll', ...target, check })
      if (reply.kind === 'dice') setResult(reply)
    } catch (e) { setError(e instanceof Error ? e.message : '检定未完成。') }
    finally { setRolling(false) }
  }
  const issue = error || terms.issue
  return <Dialog title={result ? '检定结果' : prompt ? checkLabel(check) : '自由检定'} onClose={close} className="dice-dialog" footer={<>
    {!result && issue && <p role="alert" className="error-box">{issue}</p>}
    <div className="app-dialog-actions">{result ? <Button onClick={close}>返回对话</Button> : <>
      <Button variant="secondary" onClick={close}>{rolling ? '关闭' : '取消'}</Button>
      <Button disabled={rolling || !!terms.issue || !checkSchema.safeParse(check).success} onClick={() => void roll()}><Dices size={16} />{rolling ? '正在掷骰' : '掷骰'}</Button>
    </>}</div></>}>
    {result ? <div role="status" className="dice-result"><DiceReceipt record={result.record} />
      {result.replyIssue && <p role="alert" className="error-box">{result.replyIssue}</p>}</div>
      : <div className="dice-form">
        {prompt ? <><p>{prompt.text}</p><p><strong>目标：</strong>{check.goal}</p><p><strong>失败后果：</strong>{check.risk}</p></>
          : <FreeCheck check={check} sheet={dice.sheet} update={update} />}
        <div className="dice-preview"><Die rolling={rolling} /><div>
          <strong>d20 {signed(terms.modifier)}（{check.ability}）{check.skill && ` +2（${check.skill}）`}</strong>
          <p>{needed > 20 ? '即使掷出 20 点也达不到难度。' : needed <= 1 ? '任意点数都能成功。' : `至少掷出 ${needed} 点，总和达到 ${check.dc} 即成功。`}</p>
        </div></div>
        {(check.damage || check.spend || check.consume || check.reward) && <p>{[
          check.damage && `失败时损失 ${check.damage} 点生命值`, check.spend && `尝试就要支付 ${check.spend}`,
          check.consume && `尝试就会消耗一件「${check.consume}」`, check.reward && `成功时获得 ${check.reward} 金钱`,
        ].filter(Boolean).join('。')}。</p>}
        <p className="hint">掷骰后会发送行动和结果，主持人会接着讲。重新生成回复不会改变点数。</p>
      </div>}
  </Dialog>
}

function InventoryOffer({ offer, target, locked, execute }: { offer: NonNullable<DiceView['inventory']>; target: Target; locked: boolean; execute: Execute }) {
  const [error, setError] = useState('')
  const { next, summary, issue } = offer
  return <div className="status-start-header dice-toolbar dice-offer">
    <span>{summary}</span>
    {next && <Button size="sm" variant="secondary" disabled={locked} onClick={() => {
      void execute({ type: 'dice.edit', ...target, sheet: next }).catch((e: unknown) => setError(e instanceof Error ? e.message : '未能记入角色卡。'))
    }}>记入角色卡</Button>}
    {(error || issue) && <p role="alert" className="error-box">{error || issue}</p>}
  </div>
}

export function DiceDock({ session, dice, prompt, setPrompt, execute, follow, locked }: {
  session: Session; dice?: DiceView; prompt?: DicePrompt; setPrompt: (prompt?: DicePrompt) => void
  execute: Execute; follow: RefObject<boolean>; locked: boolean
}) {
  const [open, setOpen] = useState<{ kind: 'edit' | 'roll'; target: Target; dice: DiceView }>()
  const target = (view: DiceView) => ({ sessionId: session.id, version: session.version, instanceId: view.instanceId, entityRevision: view.entityRevision })
  const close = () => { setOpen(undefined); setPrompt(undefined) }
  const recent = dice && session.messages.findLast(m => m.dice?.instanceId === dice.instanceId)?.dice
  return <>
    {dice && <section className="status-start-panel" aria-label="骰子与检定">
      {dice.inventory && <InventoryOffer key={session.version} offer={dice.inventory} target={target(dice)} locked={locked} execute={execute} />}
      <div className="status-start-header dice-toolbar">
        <div className="dice-line"><Button size="sm" variant="secondary" disabled={locked} onClick={() => setOpen({ kind: 'edit', target: target(dice), dice })}>角色卡</Button>
          <span>生命值 {dice.sheet.hp}</span><span>金钱 {dice.sheet.money}</span></div>
        {recent && <span className="dice-last" title={checkOutcome(recent)}>上次{recent.check.ability}检定{recent.success ? '成功' : '失败'} · {checkFormula(recent)} / DC {recent.check.dc}</span>}
        <Button size="sm" variant="tinted" disabled={locked} onClick={() => setOpen({ kind: 'roll', target: target(dice), dice })}><Dices size={16} />自由检定</Button>
      </div>
    </section>}
    {open?.kind === 'edit' && <SheetEditor target={open.target} sheet={open.dice.sheet} close={close} execute={execute} />}
    {prompt ? <CheckDialog prompt={prompt} dice={prompt.dice} target={target(prompt.dice)} {...{ close, execute, follow }} />
      : open?.kind === 'roll' && <CheckDialog dice={open.dice} target={open.target} {...{ close, execute, follow }} />}
  </>
}
