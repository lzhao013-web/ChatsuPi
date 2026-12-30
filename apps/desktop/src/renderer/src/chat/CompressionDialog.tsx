import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Undo2 } from 'lucide-react'
import { compressionSegments, defaultCompression, type ChatCommand, type ChatResult, type CompressionSettings, type HistoryArchive, type SessionChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { SettingsSection, SettingSwitch } from '../components/ui/settings'
import { CompressionDelta, CompressionUsage, number } from './CompressionUsage'

type Draft = Extract<ChatResult, { kind: 'compression' }>
const cancel = (jobId: string) => window.chatsupiChat.command({ type: 'compression.cancel', jobId })

export function CompressionDialog({ state, busy, save, onClose, fromPreview, throughMessageId, archiveId }: {
  state: SessionChatState; busy: boolean; save: (command: ChatCommand) => Promise<void>; onClose: () => void
  fromPreview?: boolean; throughMessageId?: string; archiveId?: string
}) {
  const { session, contextUsage: usage } = state
  const target = { version: session.version, sessionId: session.id }
  const stored = session.context.compression
  const archives = stored?.archives ?? []
  const active = state.preview.ok ? state.preview.value.activeArchives ?? [] : []
  const saved = stored?.settings ?? defaultCompression
  const visible = useMemo(() => {
    const hidden = new Set(session.context.hiddenMessages)
    return session.messages.flatMap((m, i) => hidden.has(m.id) ? [] : [{ id: m.id, text: m.text, index: i + 1 }])
  }, [session])
  const protectedIds = stored?.protectedIds ?? []
  const [settings, setSettings] = useState(saved)
  const [protectedSet, setProtected] = useState(() => new Set(protectedIds))
  const [query, setQuery] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const [draft, setDraft] = useState<Draft>()
  const [editing, setEditing] = useState<HistoryArchive>()
  const [texts, setTexts] = useState<string[]>([])
  const [through, setThrough] = useState(throughMessageId ?? '')
  const [custom, setCustom] = useState(!!throughMessageId)
  const range = useRef<HTMLSelectElement>(null)
  useEffect(() => { if (custom) range.current?.focus() }, [custom])
  const [recordsOpen, setRecordsOpen] = useState(!!archiveId)
  const [showId, setShowId] = useState(archiveId)
  const record = useRef<HTMLElement>(null)
  const [change, setChange] = useState<{ before: number | null; version: number }>()
  const last = change?.version === session.version ? archives.at(-1) : undefined
  const ends = useMemo(() => state.preview.ok ? compressionSegments(session, state.preview.value).flatMap((segment, i) =>
    segment.map(turn => ({ end: turn.at(-1)!, requests: i + 1 }))) : [], [session, state.preview])
  const selected = ends.find(option => option.end.id === through)
  const invalidEnd = !!through && !selected
  const overTarget = usage.contextWindow !== null && usage.estimatedInputTokens !== null && usage.estimatedInputTokens > usage.contextWindow * settings.target / 100
  const model = settings.modelId ? state.global.models.find(m => m.id === settings.modelId)?.name ?? '已移除的模型' : state.sessionModel?.provider.modelId ?? '未选择模型'
  const toolCount = usage.toolGroupIds.length
  const toolCost = usage.toolGroupIds.reduce((total, id) => total + (usage.tokensBySource[id] ?? 0), 0)
  const job = useRef<string | null>(null)
  const { discard, ask, confirmDialog } = useConfirm({ inline: true })
  const dirty = (Object.keys(settings) as (keyof CompressionSettings)[]).some(key => settings[key] !== saved[key]) ||
    protectedIds.length !== protectedSet.size || protectedIds.some(id => !protectedSet.has(id))
  const locked = busy || loading
  const patch = (change: Partial<CompressionSettings>) => { setSettings({ ...settings, ...change }); setNotice(''); setError('') }
  const release = () => {
    if (job.current) void cancel(job.current)
    job.current = null
  }
  useEffect(() => release, [])
  useEffect(() => {
    if (recordsOpen && showId) record.current?.focus()
  }, [recordsOpen, showId])
  const showRecord = (id: string) => {
    setRecordsOpen(true); setShowId(id)
    if (recordsOpen && showId === id) record.current?.focus()
  }
  const close = async () => {
    if (busy) return
    if ((dirty || draft || loading || (editing && editing.text !== texts[0])) && !await discard(loading ? '返回会停止正在生成的摘要。' : '未保存的压缩设置或摘要将丢失。')) return
    release(); onClose()
  }
  const perform = async (action: () => Promise<void>) => {
    setError(''); setNotice('')
    try { await action() } catch (e) { setError(e instanceof Error ? e.message : '压缩操作失败') }
  }
  const configure = (values: CompressionSettings) => perform(async () => {
    if (!values.instruction.trim()) throw new Error('请填写摘要指令。')
    if (values.target >= values.trigger) throw new Error(`目标占用必须低于触发比例 ${values.trigger}%。`)
    const next = { ...values, instruction: values.instruction.trim() }
    await save({ type: 'compression.configure', ...target, settings: next, protectedIds: [...protectedSet] })
    setSettings(next); setNotice('已保存当前成员的压缩设置。')
  })
  const toggleAuto = (enabled: boolean) => {
    const mode = enabled ? 'auto' : 'notify'
    if (dirty) patch({ mode })
    else void configure({ ...settings, mode })
  }
  const cleanTools = () => perform(async () => {
    await save({ type: 'compression.cleanTools', ...target, groupIds: usage.toolGroupIds })
    setChange({ version: session.version + 1, before: usage.estimatedInputTokens })
  })
  const generate = (quick: boolean, originalId?: string) => perform(async () => {
    release()
    const jobId = crypto.randomUUID()
    job.current = jobId
    setLoading(true)
    try {
      const result = await window.chatsupiChat.command({ type: 'compression.generate', ...target, jobId, archiveId: originalId, throughMessageId: originalId ? undefined : selected?.end.id })
      if (job.current !== jobId || result.kind !== 'compression') return
      const summaries = result.archives.map(a => a.text)
      if (quick && result.after < result.before) {
        await save({ type: 'compression.apply', ...target, jobId, texts: summaries })
        job.current = null
        setChange({ version: session.version + 1, before: result.before })
      } else {
        setDraft(result); setTexts(summaries)
      }
    } catch (cause) {
      if (job.current === jobId) { release(); throw cause }
    } finally { setLoading(false) }
  })
  const apply = () => perform(async () => {
    if (editing) await save({ type: 'compression.edit', ...target, archiveId: editing.id, text: texts[0] })
    else if (draft && job.current) {
      await save({ type: 'compression.apply', ...target, jobId: job.current, texts })
      setThrough(''); setCustom(false)
      showRecord(draft.archives[0].id)
    }
    job.current = null
    setDraft(undefined); setEditing(undefined); setNotice('已保存。可在压缩记录中恢复。')
  })
  const restore = (a: HistoryArchive, undo = false) => perform(async () => {
    const label = a.model ? '恢复原文' : '恢复工具记录'
    if (!undo && !await ask({ title: `${label}？`, description: '移除此段压缩记录，后续请求按原参与设置发送。历史请求不变。自动模式下，达到阈值时可能再次压缩。', confirmLabel: label })) return
    await save({ type: 'compression.edit', ...target, archiveId: a.id, text: null }); setNotice(undo ? '已撤销。' : '已恢复原参与设置。')
  })
  const summaries = draft?.archives ?? (editing && [editing])
  const source = (a: HistoryArchive) => {
    const ids = new Set(a.messageIds)
    const groups = new Set(a.tools.map(g => g.id))
    return <details className="compression-sources"><summary>{ids.size > 0 && `对应 ${ids.size} 条消息`}{ids.size > 0 && groups.size > 0 && ' · '}{groups.size > 0 && `清理 ${groups.size} 组工具记录`}</summary>
      {visible.filter(m => ids.has(m.id)).map(m => <p key={m.id}>第 {m.index} 条 · {m.text.slice(0, 150)}</p>)}
      {state.toolGroups.map((g, i) => groups.has(g.id) && <p key={g.id}>第 {i + 1} 组工具记录</p>)}
    </details>
  }
  const filtered = choosing ? visible.filter(m => !query || m.text.toLowerCase().includes(query.toLowerCase())) : []
  const auto = settings.mode === 'auto'
  const canCompress = ends.length > 0 && !invalidEnd
  return <Dialog title="上下文压缩" className="input-preview-dialog compression-dialog" {...(fromPreview
    ? { back: { label: '返回上下文预览', action: () => void close() } }
    : { onClose: () => void close(), closeLabel: '关闭上下文压缩' })}
    footer={(error || notice || loading || summaries || dirty) && <>
      {error && <p role="alert" className="error-box">{error}</p>}
      {notice && <p role="status" className="hint">{notice}</p>}
      {(loading || summaries || dirty) && <div className="input-preview-footer"><span role="status" className="hint">{loading ? '正在生成摘要…' : dirty ? '保存设置后可压缩' : '不改写聊天原文'}</span>
        <div className="app-dialog-actions">
          {loading ? <Button type="button" variant="secondary" disabled={busy} onClick={release}>停止压缩</Button> : summaries ? <>
            <Button type="button" variant="secondary" disabled={locked} onClick={() => { release(); setDraft(undefined); setEditing(undefined); setError('') }}>取消</Button>
            <Button type="button" disabled={locked || texts.some(t => !t.trim())} onClick={() => void apply()}>{draft ? '应用压缩' : '保存摘要'}</Button>
          </> : <Button type="button" disabled={locked} onClick={() => void configure(settings)}>保存设置</Button>}
        </div>
      </div>}
    </>}>
    {confirmDialog}
    {summaries ? <SettingsSection title={draft ? '待应用的压缩结果' : '编辑历史摘要'}>
      {draft && <p>输入估算（编辑前）约 {number(draft.before)} → {number(draft.after)} Token{draft.after >= draft.before ? '，没有节省空间，尚未应用。建议缩短摘要。' : `，节省约 ${number(draft.before - draft.after)} Token。`}</p>}
      {summaries.map((summary, i) => <article key={summary.id} className="compression-record">
        {source(summary)}
        <label>{summaries.length > 1 && `第 ${i + 1} 段 · `}历史摘要 · {summary.model}<textarea rows={summaries.length > 1 ? 5 : 10} value={texts[i]} onChange={e => setTexts(texts.map((text, j) => j === i ? e.target.value : text))} /></label>
      </article>)}
    </SettingsSection> : <>
      <CompressionUsage state={state} toolCost={toolCost} />
      <p className="hint">仅影响{session.scene ? `本会话的「${state.currentEntity.name}」` : '本会话'}，不含草稿。聊天原文和执行记录保留。</p>
      {last && change && <div className="compression-result setting-row" role="status">
        <div><strong><Check size={15} aria-hidden="true" />{last.model ? `已压缩 ${last.messageIds.length} 条消息` : `已清理 ${last.tools.length} 组工具记录`}</strong>
          <CompressionDelta before={change.before} usage={usage} /></div>
        <div className="flex flex-wrap gap-3">
          {last.model && <button type="button" className="text-button" onClick={() => showRecord(last.id)}>查看摘要</button>}
          <button type="button" className="text-button" disabled={locked} onClick={() => void restore(last, true)}><Undo2 size={14} aria-hidden="true" />撤销</button>
        </div>
      </div>}
      <fieldset disabled={locked}>
        <div className="compression-actions settings-rows">
          <div className="setting-row">
            <div><strong>清理工具记录</strong><p className="settings-description">{toolCount ? <>{toolCount} 组调用与结果{state.preview.ok && state.preview.value.outputCarrier ? '，已计入正文传输，无法单独估算' : usage.estimatedInputTokens !== null && `，预计释放 ${number(toolCost)} Token`}。不调用模型。</> : '当前输入没有工具记录。'}</p></div>
            <Button type="button" variant="tinted" disabled={!toolCount || !!usage.pendingId} onClick={() => void cleanTools()}>清理</Button>
          </div>
          <div className="setting-row">
            <div><strong>压缩历史对话</strong>
              <p className="settings-description">{canCompress ? <>{selected ? `截至第 ${selected.end.index + 1} 条，分 ${selected.requests} 段，需请求 ${selected.requests} 次。` : `保留最近至少 ${saved.keep} 条原文。`}将旧对话发给「{model}」生成摘要，可能产生费用。</> : <>{invalidEnd ? '这条消息不在可压缩的轮末。' : '没有可压缩的旧对话。'}最近保留 {saved.keep} 条，可在高级设置中调整。</>}</p>
            </div>
            {!custom && <Button type="button" disabled={!canCompress || dirty} onClick={() => void generate(true)}>压缩</Button>}
          </div>
          {custom && <div className="compression-range">
            <select ref={range} aria-label="压缩范围" value={through} onChange={e => { setThrough(e.target.value); setError(''); setNotice('') }}>
              <option value="">{overTarget ? `推荐 · 从最早一段开始，目标占用 ${settings.target}%` : '推荐 · 最早一轮'}</option>
              {invalidEnd && <option value={through} disabled>第 {session.messages.findIndex(m => m.id === through) + 1} 条 · 暂不可选</option>}
              {ends.map(({ end }) => <option key={end.id} value={end.id}>到第 {end.index + 1} 条 · {end.item.text.slice(0, 52)}</option>)}
            </select>
            <Button type="button" disabled={!canCompress || dirty} onClick={() => void generate(false)}>生成压缩预览</Button>
          </div>}
          <SettingSwitch label="自动压缩" checked={auto} change={toggleAuto} description={auto && !usage.contextWindow ? '模型窗口未知，暂不触发。' : `占用达到 ${settings.trigger}% 时${settings.archiveTools ? '优先清理工具记录，' : ''}按需生成摘要，可能产生费用。`} />
        </div>
        <details className="settings-disclosure settings-fold"><summary>高级设置</summary>
          <SettingsSection>
            <button type="button" className="text-button justify-self-start" onClick={() => { setCustom(!custom); setThrough('') }}>{custom ? '使用一键压缩' : '自选范围与预览'}</button>
            <SettingSwitch label="自动压缩时优先清理工具记录" checked={settings.archiveTools} change={archiveTools => patch({ archiveTools })} description="清理后达到目标占用，就不再请求摘要模型。" />
            <div className="compression-fields">
              <label>触发占用（%）<input type="number" min={2} max={100} value={settings.trigger || ''} onChange={e => patch({ trigger: Number(e.target.value) })} /></label>
              <label>目标占用（%）<input type="number" min={1} max={99} value={settings.target || ''} onChange={e => patch({ target: Number(e.target.value) })} /></label>
              <label>最近保留原文（条）<input type="number" min={1} value={settings.keep || ''} onChange={e => patch({ keep: Number(e.target.value) })} /></label>
            </div>
            <label>摘要模型<select value={settings.modelId ?? ''} onChange={e => patch({ modelId: e.target.value || null })}>
              <option value="">跟随当前发言模型</option>
              {settings.modelId && !state.global.models.some(m => m.id === settings.modelId) && <option value={settings.modelId}>模型已移除，请重新选择</option>}
              {state.global.models.map(m => <option key={m.id} value={m.id}>{m.name} · {state.global.connections.find(c => c.id === m.connectionId)?.name}</option>)}
            </select></label>
            <label>摘要指令<textarea rows={5} value={settings.instruction} onChange={e => patch({ instruction: e.target.value })} /></label>
            {settings.instruction !== defaultCompression.instruction && <button type="button" className="text-button justify-self-start" onClick={() => patch({ instruction: defaultCompression.instruction })}>恢复默认摘要指令</button>}
          </SettingsSection>
          <details className="settings-disclosure settings-fold" open={choosing} onToggle={e => setChoosing(e.currentTarget.open)}><summary>保护重要消息 · 已选 {protectedSet.size} 条</summary>
            <p className="hint">只防止压缩，不改变原参与状态。保护已压缩的消息会暂停对应的整段摘要。</p>
            <input type="search" aria-label="搜索要保护的消息" placeholder="搜索消息正文" value={query} onChange={e => setQuery(e.target.value)} />
            <div className="compression-options">{filtered.map(m => <label key={m.id}><input type="checkbox" checked={protectedSet.has(m.id)} onChange={e => {
              const next = new Set(protectedSet); if (e.target.checked) next.add(m.id); else next.delete(m.id); setProtected(next); setNotice('')
            }} />第 {m.index} 条 · {m.text.slice(0, 120) || '图片消息'}</label>)}</div>
          </details>
        </details>
      </fieldset>
      {archives.length > 0 && <details className="settings-disclosure settings-fold" open={recordsOpen} onToggle={e => setRecordsOpen(e.currentTarget.open)}>
        <summary>压缩记录<small>{active.length} / {archives.length} 段生效</small></summary>
        {recordsOpen && archives.toReversed().map(a => <article key={a.id} className="compression-record" tabIndex={-1} ref={a.id === showId ? record : undefined}>
          <div className="input-preview-line"><span>{a.automatic ? '自动' : '手动'} · {new Date(a.createdAt).toLocaleString('zh-CN')} · {a.model ?? '仅清理工具记录'}</span>
            <div className="flex flex-wrap gap-3">
              {a.model && <button type="button" className="text-button" disabled={locked || dirty} onClick={() => void generate(false, a.id)}>重新生成摘要</button>}
              {a.model && <button type="button" className="text-button" disabled={locked || dirty} onClick={() => { setEditing(a); setTexts([a.text]); setNotice('') }}>编辑摘要</button>}
              <button type="button" className="text-button" disabled={locked || dirty} onClick={() => void restore(a)}>{a.model ? '恢复原文' : '恢复工具记录'}</button>
            </div>
          </div>
          {!active.includes(a.id) && <p className="hint">未生效。请检查原文、顺序、保护范围和参与状态。</p>}
          {a.text && <p className="compression-text">{a.text}</p>}{source(a)}
        </article>)}
      </details>}
    </>}
  </Dialog>
}
