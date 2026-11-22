import { useState } from 'react'
import { AlertTriangle, CheckCircle2, Info, Pencil, Pin } from 'lucide-react'
import {
  hasWorldBookActivationDirective, isSpecialWorldBookKey,
  worldBookImportIssues, type WorldBookEntry,
} from '@chatsupi/core/world-books'
import { Button } from '../../components/ui/button'
import { templateReferences } from '@chatsupi/core/templates'

export const positions = { 'before-character': '角色设定前', 'after-character': '角色设定后', 'history-start': '对话开头', 'depth-user': '历史深度 · 用户', 'depth-assistant': '历史深度 · 助手' }
export const logics = { 'and-any': '至少一个副关键词', 'and-all': '全部副关键词', 'not-any': '没有任何副关键词', 'not-all': '副关键词未全部出现' }

const guidance = new Map<string, string>(Object.values(worldBookImportIssues))
const words = (keys: string[]) => keys.map((key) => key.trim()).filter(Boolean)

export function reviewWorldBookEntry(entry: WorldBookEntry) {
  const hasPrimary = entry.keys.some((key) => key.trim())
  const defaultToConstant = !entry.constant && !hasPrimary && !entry.secondaryKeys.some((key) => key.trim())
  const constant = entry.constant || defaultToConstant
  const blockers: string[] = []
  if (!constant) {
    if (!hasPrimary) blockers.push('填写「主关键词」，或改为常驻。')
    if (entry.keys.some(isSpecialWorldBookKey)) blockers.push('「主关键词」中含有正则或宏，请改用普通关键词。')
    if (entry.secondaryKeys.some(isSpecialWorldBookKey)) blockers.push('「副关键词」中含有正则或宏，请改用普通关键词。')
  }
  if (hasWorldBookActivationDirective(entry.content)) blockers.push('移除「正文」开头的酒馆激活指令。')
  try { templateReferences(entry.content) }
  catch (error) { blockers.push(`修正「正文」中的宏：${error instanceof Error ? error.message : '宏语法无效'}`) }
  return { blockers, constant, defaultToConstant }
}

type EntryReview = ReturnType<typeof reviewWorldBookEntry>

export function WorldBookImportReview({ entry, review }: { entry: WorldBookEntry; review: EntryReview }) {
  const { blockers, constant, defaultToConstant } = review
  const secondary = words(entry.secondaryKeys)
  const depth = entry.position === 'depth-user' || entry.position === 'depth-assistant' ? `（深度 ${entry.depth}）` : ''
  const warnings = entry.importInfo?.warnings ?? []

  return <div className="wb-review-copy">
    {warnings.length > 0 && <div className="wb-review-section">
      <span className="wb-review-section-label">导入时的提示</span>
      <ul className="wb-review-issues" aria-label="导入时的提示">
        {warnings.map((warning, index) => <li key={`${index}:${warning}`}>
          <span className="wb-review-issue-title">{warning}</span>
          {guidance.has(warning) && <span className="hint">{guidance.get(warning)}</span>}
        </li>)}
      </ul>
    </div>}
    {defaultToConstant && <div className="wb-info-note">
      <Pin size={13} aria-hidden="true" />
      <span>主、副关键词都为空。采用时默认转为常驻，如需按关键词触发，请先填写主关键词。</span>
    </div>}
    {blockers.length > 0 ? <div className="wb-review-blockers">
      <div className="wb-review-blockers-head">
        <AlertTriangle size={13} aria-hidden="true" />
        <span>采用前需要修改</span>
      </div>
      <ul className="wb-review-issues" aria-label="采用前需要修改">
        {blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
      </ul>
    </div> : <div className="wb-review-preview">
      <div className="wb-review-preview-head">
        <CheckCircle2 size={13} aria-hidden="true" />
        <span><strong>采用后：</strong>{!entry.enabled ? '仍停用，不参与生成。' : !entry.content.trim() ? '正文为空，不参与生成。' : constant ? '常驻，不检查关键词。' : entry.scanDepth === 0 ? '关键词扫描已关闭，不会触发。' : '按下列关键词触发。'}</span>
      </div>
      <div className="wb-review-preview-details hint">
        {!constant && <>
          <p>主关键词：{words(entry.keys).join('、')}{secondary.length > 0 && `。副关键词：${secondary.join('、')}（${logics[entry.logic]}）`}</p>
          <p>扫描：{entry.scanDepth === null ? '跟随实体' : `最近 ${entry.scanDepth} 条消息`} · {entry.caseSensitive ? '区分大小写' : '不区分大小写'} · {entry.wholeWords ? '整词匹配' : '非整词匹配'}</p>
        </>}
        <p>注入位置：{positions[entry.position]}{depth} · 顺序 {entry.order}</p>
        {entry.content.trim() && <p>正文：使用当前正文。{entry.template ? '展开已支持的宏。' : '按字面发送，不展开宏。'}</p>}
      </div>
    </div>}
  </div>
}

export function WorldBookPendingEntries({ entries, edit, adopt }: {
  entries: WorldBookEntry[]
  edit: (id: string) => void
  adopt: (ids: string[]) => void
}) {
  const [reviewed, setReviewed] = useState(new Map<string, WorldBookEntry>())
  const [applied, setApplied] = useState(0)
  const rows = entries.map((entry) => ({ entry, review: reviewWorldBookEntry(entry) }))
  const ready = rows.filter(({ review }) => !review.blockers.length)
  const constantCount = ready.filter(({ review }) => review.defaultToConstant).length
  const blockedCount = rows.length - ready.length
  // 用户勾选的是当时看到的设置。条目被修改后须重新勾选。
  const selected = ready.filter(({ entry }) => reviewed.get(entry.id) === entry)
  const apply = (items: typeof ready) => {
    adopt(items.map(({ entry }) => entry.id))
    setApplied(items.length)
    setReviewed(new Map())
  }
  return <section className={`wb-review wb-review-panel ${rows.length > 0 ? 'has-items' : ''}`} aria-label="待处理条目">
    <div className="wb-review-head">
      <div className="wb-review-head-copy">
        <div className="wb-review-head-title">
          <AlertTriangle size={14} aria-hidden="true" />
          <h4>导入待处理审查</h4>
          {ready.length > 0 && <span className="wb-pill is-success-subtle is-mono">可采用 {ready.length}</span>}
          {blockedCount > 0 && <span className="wb-pill is-danger is-mono">需修改 {blockedCount}</span>}
          {constantCount > 0 && <span className="wb-pill is-accent is-mono">转常驻 {constantCount}</span>}
        </div>
        <p className="hint">采用后按当前设置处理，不再执行下列不兼容的酒馆规则。原始设置仍可在条目编辑区查看。</p>
      </div>
      {rows.length > 0 && <Button type="button" variant="secondary" className="wb-review-apply-all" disabled={!ready.length}
        aria-label={`一键采用全部可处理条目（${ready.length}）`} onClick={() => apply(ready)}>
        采用全部<span className="wb-review-apply-count" aria-hidden="true">{ready.length}</span>
      </Button>}
    </div>
    {rows.length > 0 && (blockedCount > 0 || constantCount > 0) && <div className="wb-review-summary-note hint">
      <Info size={13} aria-hidden="true" />
      <span>
        {constantCount > 0 && `其中 ${constantCount} 条会默认转为常驻。`}
        {constantCount > 0 && blockedCount > 0 && ' '}
        {blockedCount > 0 && `${blockedCount} 条需先修改后才可采用。`}
      </span>
    </div>}
    {applied > 0 && <div className="wb-review-applied" role="status">
      <CheckCircle2 size={14} aria-hidden="true" />
      <span>已采用 {applied} 条的当前设置。保存全局设置后生效。</span>
    </div>}
    {rows.length === 0 ? <div className="wb-empty-state">
      <CheckCircle2 size={14} aria-hidden="true" />
      <span>这本书没有待处理条目。</span>
    </div> : <ul className="wb-review-list" aria-label="待处理列表">
      {rows.map(({ entry, review }) => {
        const blocked = review.blockers.length > 0
        const checked = !blocked && reviewed.get(entry.id) === entry
        return <li key={entry.id} className={`wb-review-item ${blocked ? 'is-blocked' : 'is-ready'} ${checked ? 'is-checked' : ''}`}>
          <div className="wb-review-item-head">
            <div className="wb-review-item-title-group">
              <strong>{entry.name || '未命名条目'}</strong>
              {blocked ? <span className="wb-pill is-danger">需先修改</span>
                : !entry.enabled ? <span className="wb-pill is-muted">已停用 · 可采用</span>
                  : review.defaultToConstant ? <span className="wb-pill is-accent">将转为常驻</span>
                    : <span className="wb-pill is-success-subtle">可采用</span>}
            </div>
            <Button type="button" variant="quiet" className="wb-review-edit-btn" aria-label={`编辑：${entry.name}`} onClick={() => edit(entry.id)}>
              <Pencil size={12} aria-hidden="true" />编辑
            </Button>
          </div>
          <WorldBookImportReview entry={entry} review={review} />
          <div className="wb-review-item-foot">
            <label className="check-label wb-review-select">
              <input type="checkbox" disabled={blocked} checked={checked} onChange={(event) => {
                const next = new Map(reviewed)
                if (event.target.checked) next.set(entry.id, entry)
                else next.delete(entry.id)
                setReviewed(next)
              }} />
              <span>选入批量处理</span>
            </label>
            {blocked && <span className="hint">点击右上角「编辑」修正阻断项后可选中</span>}
          </div>
        </li>
      })}
    </ul>}
    {rows.length > 0 && <div className="wb-review-footer">
      <span className="hint">{selected.length > 0 ? `已选 ${selected.length} 条可采用条目` : '勾选条目后可批量采用'}</span>
      <Button type="button" variant="secondary" disabled={!selected.length} onClick={() => apply(selected)}>
        批量采用当前设置（{selected.length}）
      </Button>
    </div>}
  </section>
}
