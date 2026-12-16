import { useId, type Ref } from 'react'
import { KeyRound, Pin } from 'lucide-react'
import { keywordLogics, worldBookPositions, type WorldBookEntry } from '@chatsupi/core/world-books'
import { Button } from '../../components/ui/button'
import { ResourceRemove } from '../../components/ui/settings'
import { logics, positions, reviewWorldBookEntry, WorldBookImportReview } from './WorldBookImportReview'

const words = (text: string) => text.split('\n')
export type EntrySections = { rules?: boolean; placement?: boolean; source?: boolean }

export function WorldBookEntryEditor({ entry, titleInput, replace, remove, adopt, returnToPending, sections, toggle }: {
  entry: WorldBookEntry; titleInput: Ref<HTMLInputElement>; replace: (patch: Partial<WorldBookEntry>) => void
  remove: () => void; adopt: () => void; returnToPending?: () => void
  sections: EntrySections; toggle: (section: keyof EntrySections, open: boolean) => void
}) {
  const titleId = useId(), contentId = useId(), activationLabelId = useId()
  const review = entry.importInfo?.pending ? reviewWorldBookEntry(entry) : null
  const disclosure = (section: keyof EntrySections) => ({
    open: sections[section] ?? (!!review && section !== 'source'),
    onToggle: (event: React.ToggleEvent<HTMLDetailsElement>) => toggle(section, event.currentTarget.open),
  })
  return <section className="wb-entry-editor" aria-label="条目编辑">
    <div className="wb-editor-card">
      <div className="wb-editor-title-row">
        <div className="wb-editor-title-field">
          <label htmlFor={titleId}>条目标题</label>
          <input id={titleId} ref={titleInput} maxLength={120} value={entry.name} placeholder="输入条目标题或备注"
            onChange={(event) => replace({ name: event.target.value })} />
        </div>
        <label className={`check-label wb-enable-toggle ${entry.enabled ? 'is-on' : ''}`}>
          <input type="checkbox" checked={entry.enabled} onChange={(event) => replace({ enabled: event.target.checked })} />
          <span>启用条目</span>
        </label>
      </div>

      {review && <div className="wb-review wb-editor-review">
        <p className="hint">这条资料暂不参与生成。采用后不再执行下列不兼容的酒馆规则。</p>
        <WorldBookImportReview entry={entry} review={review} />
        <div className="wb-review-actions">
          <Button type="button" variant="secondary" disabled={review.blockers.length > 0} onClick={adopt}>采用当前设置</Button>
          {returnToPending && <Button type="button" variant="quiet" onClick={returnToPending}>返回待处理列表</Button>}
        </div>
      </div>}

      <div className="settings-textarea-field">
        <div className="settings-textarea-head">
          <label htmlFor={contentId}>正文</label>
          <span className="hint">{entry.content.length} 字</span>
        </div>
        <textarea id={contentId} rows={6} value={entry.content} placeholder="条目触发后将注入到模型上下文中的世界设定或参考资料"
          onChange={(event) => replace({ content: event.target.value })} />
      </div>

      <label className="check-label wb-inline-check">
        <input type="checkbox" checked={entry.template} onChange={(event) => replace({ template: event.target.checked })} />
        <span>展开宏（名称、随机、会话变量等，<code className="context-var-code">{`{{char}}`}</code> / <code className="context-var-code">{`{{user}}`}</code>）</span>
      </label>
    </div>
    <details className="settings-disclosure settings-fold" {...disclosure('rules')}>
      <summary>触发规则<small>{entry.constant ? '常驻' : entry.keys.some(key => key.trim()) ? '关键词' : '未填关键词'}</small></summary>
      <div className="wb-editor-card">
        <div className="wb-mode-field">
          <span className="wb-field-label" id={activationLabelId}>激活方式</span>
          <div className="wb-activation-switch" role="radiogroup" aria-labelledby={activationLabelId} onKeyDown={(event) => {
            if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return
            const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')]
            const index = radios.indexOf(event.target as HTMLButtonElement)
            if (index < 0 || !radios.length) return
            event.preventDefault()
            const next = radios[(index + 1) % radios.length]
            next.focus()
            replace({ constant: next.dataset.activation === 'constant' })
          }}>
            <button type="button" role="radio" aria-checked={!entry.constant} data-activation="keywords" tabIndex={!entry.constant ? 0 : -1}
              className={`wb-mode-option ${!entry.constant ? 'is-active' : ''}`} onClick={() => replace({ constant: false })}>
              <KeyRound size={13} aria-hidden="true" />关键词（绿灯）
            </button>
            <button type="button" role="radio" aria-checked={entry.constant} data-activation="constant" tabIndex={entry.constant ? 0 : -1}
              className={`wb-mode-option ${entry.constant ? 'is-active' : ''}`} onClick={() => replace({ constant: true })}>
              <Pin size={13} aria-hidden="true" />常驻（蓝灯）
            </button>
          </div>
        </div>
        {entry.constant ? <p className="wb-inline-hint">
          <Pin size={13} aria-hidden="true" />
          <span>常驻条目不检查关键词，只要条目已启用且正文非空就会参与生成。</span>
        </p> : <>
          <div className="settings-field-grid">
            <label>主关键词（每行一个）
              <textarea rows={3} value={entry.keys.join('\n')} placeholder={'每行一个触发词\n例如：灰港'} onChange={(event) => replace({ keys: words(event.target.value) })} />
            </label>
            <label>副关键词（每行一个）
              <textarea rows={3} value={entry.secondaryKeys.join('\n')} placeholder="可选的组合校验词" onChange={(event) => replace({ secondaryKeys: words(event.target.value) })} />
            </label>
            <label>副关键词条件
              <select className="settings-choice" value={entry.logic} onChange={(event) => replace({ logic: event.target.value as WorldBookEntry['logic'] })}>
                {keywordLogics.map((logic) => <option key={logic} value={logic}>{logics[logic]}</option>)}
              </select>
            </label>
            <label>扫描消息条数
              <input type="number" step="1" min="0" value={entry.scanDepth ?? ''} placeholder="跟随实体（填 0 关闭扫描）" onChange={(event) => {
                if (!event.target.value) replace({ scanDepth: null })
                else if (Number.isSafeInteger(event.target.valueAsNumber) && event.target.valueAsNumber >= 0) replace({ scanDepth: event.target.valueAsNumber })
              }} />
            </label>
          </div>
          <div className="wb-check-row">
            <label className="check-label"><input type="checkbox" checked={entry.caseSensitive} onChange={(event) => replace({ caseSensitive: event.target.checked })} />区分大小写</label>
            <label className="check-label"><input type="checkbox" checked={entry.wholeWords} onChange={(event) => replace({ wholeWords: event.target.checked })} />整词匹配</label>
          </div>
        </>}
      </div>
    </details>
    <details className="settings-disclosure settings-fold" {...disclosure('placement')}>
      <summary>注入位置与顺序<small>{positions[entry.position]} · {entry.order}</small></summary>
      <div className={`wb-placement-grid ${entry.position === 'depth-user' || entry.position === 'depth-assistant' ? 'has-depth' : ''}`}>
        <label>注入位置
          <select className="settings-choice" value={entry.position} onChange={(event) => replace({ position: event.target.value as WorldBookEntry['position'] })}>
            {worldBookPositions.map((position) => <option key={position} value={position}>{positions[position]}</option>)}
          </select>
        </label>
        <label>插入顺序
          <input type="number" step="1" value={entry.order} onChange={(event) => {
            if (Number.isSafeInteger(event.target.valueAsNumber)) replace({ order: event.target.valueAsNumber })
          }} />
        </label>
        {(entry.position === 'depth-user' || entry.position === 'depth-assistant') && <label>插入深度
          <input type="number" step="1" min="0" value={entry.depth} onChange={(event) => {
            if (Number.isSafeInteger(event.target.valueAsNumber) && event.target.valueAsNumber >= 0) replace({ depth: event.target.valueAsNumber })
          }} />
        </label>}
      </div>
    </details>
    {entry.importInfo && <details className="settings-disclosure settings-fold" {...disclosure('source')}>
      <summary>查看原始导入设置</summary>
      {!entry.importInfo.pending && entry.importInfo.warnings.length > 0 && <ul className="hint wb-import-source-warnings">
        {entry.importInfo.warnings.map((warning) => <li key={warning}>{warning}</li>)}
      </ul>}
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all">{entry.importInfo.source}</pre>
    </details>}
    <div className="wb-entry-actions"><ResourceRemove onClick={remove}>删除条目</ResourceRemove></div>
  </section>
}
