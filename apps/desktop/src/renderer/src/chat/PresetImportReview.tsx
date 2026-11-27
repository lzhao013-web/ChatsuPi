import { useState } from 'react'
import type { PresetImportDestination, PresetImportOptions, PresetImportReview as Review } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'

const labels = { enabled: '导入并启用', disabled: '导入但停用', preserved: '保留来源' } as const
const destinations: { value: PresetImportDestination; label: string }[] = [
  { value: 'context', label: '普通上下文' }, { value: 'dispatch', label: '传输：调度消息' },
  { value: 'tool-description', label: '传输：工具说明' }, { value: 'parameter-description', label: '传输：字段说明' },
  { value: 'context-prefix', label: '传输：上下文前置文字' }, { value: 'context-suffix', label: '传输：上下文后置文字' },
  { value: 'message-prefix', label: '传输：每条上下文前置文字' }, { value: 'message-suffix', label: '传输：每条上下文后置文字' },
]

export function PresetImportReview({ review, options, apply }: { review: Review; options: PresetImportOptions; apply: (options: PresetImportOptions) => void }) {
  const [choices, setChoices] = useState(options.destinations)
  const counts = { enabled: 0, disabled: 0, preserved: 0 }
  for (const row of review.rows) counts[row.status]++
  return <section className="preset-import-review" aria-label="导入预览">
    <h3>导入预览</h3>
    <p className="hint">所有条目和扩展均保存在来源 JSON。普通提示词不按名称或正文内容过滤。动态槽位不产生指令，未支持的配置不会自动生效。</p>
    <p className="hint">可逐条指定用途，然后点击「按用途重新转换」。这会重建模块装配，覆盖手工修改。多个说明条目按提示顺序合并，调度消息保留角色与开关。新转换的传输模块默认展开已支持的宏，不执行脚本。</p>
    {review.notes.length > 0 && <ul className="preset-import-notes">{review.notes.map((note) => <li key={note}>{note}</li>)}</ul>}
    <details className="inspector-disclosure">
      <summary>提示词明细：启用 {counts.enabled} · 停用 {counts.disabled} · 保留来源 {counts.preserved}</summary>
      <ul className="preset-import-rows">{review.rows.map((row, index) => <li key={index}>
        <strong>{row.name}</strong><span className="hint">{labels[row.status]}：{row.detail}</span>
        <label>用途：{row.name}<select className="settings-choice" value={choices[row.identifier] ?? 'context'} onChange={(event) => setChoices({ ...choices, [row.identifier]: event.target.value as PresetImportDestination })}>
          {destinations.map(({ value, label }) => <option value={value} key={value}>{label}</option>)}
        </select></label>
      </li>)}</ul>
    </details>
    <Button type="button" variant="secondary" onClick={() => apply({ destinations: choices })}>按用途重新转换</Button>
  </section>
}
