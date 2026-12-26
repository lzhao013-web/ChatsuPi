import { useEffect, useMemo, useRef, useState } from 'react'
import { compressionSegments, defaultCompression, type ChatCommand, type ChatResult, type CompressionSettings, type HistoryArchive, type SessionChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { SettingsSection, SettingSwitch } from '../components/ui/settings'

type Draft = Extract<ChatResult, { kind: 'compression' }>
const cancel = (jobId: string) => window.chatsupiChat.command({ type: 'compression.cancel', jobId })
const number = (n: number) => n.toLocaleString('zh-CN')

export function CompressionDialog({ state, busy, save, onClose, fromPreview, throughMessageId, advanced }: {
  state: SessionChatState; busy: boolean; save: (command: ChatCommand) => Promise<void>; onClose: () => void
  fromPreview?: boolean; throughMessageId?: string; advanced?: boolean
}) {
  const { session } = state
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
  const [advancedOpen, setAdvancedOpen] = useState(!!advanced)
  const advancedPanel = useRef<HTMLDetailsElement>(null)
  useEffect(() => { if (advanced) advancedPanel.current?.scrollIntoView({ block: 'start' }) }, [advanced])
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const [draft, setDraft] = useState<Draft>()
  const [editing, setEditing] = useState<HistoryArchive>()
  const [texts, setTexts] = useState<string[]>([])
  const [through, setThrough] = useState(throughMessageId ?? '')
  const ends = useMemo(() => state.preview.ok ? compressionSegments(session, state.preview.value).flatMap((segment, i) =>
    segment.map(turn => ({ end: turn.at(-1)!, requests: i + 1 }))) : [], [session, state.preview])
  const selected = ends.find(option => option.end.id === through)
  const invalidEnd = !!through && !selected
  const usage = state.contextUsage
  const overTarget = usage.contextWindow !== null && usage.estimatedInputTokens !== null && usage.estimatedInputTokens > usage.contextWindow * settings.target / 100
  const model = settings.modelId ? state.global.models.find(m => m.id === settings.modelId)?.name ?? '已移除的模型' : state.sessionModel?.provider.modelId ?? '未选择模型'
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
  const close = async () => {
    if (busy) return
    if ((dirty || draft || loading || (editing && editing.text !== texts[0])) && !await discard(loading ? '返回会停止正在生成的摘要。' : '未保存的压缩设置或摘要将丢失。')) return
    onClose()
  }
  const perform = async (action: () => Promise<void>) => {
    setError(''); setNotice('')
    try { await action() } catch (e) { setError(e instanceof Error ? e.message : '压缩操作失败') }
  }
  const configure = () => perform(async () => {
    if (!settings.instruction.trim()) throw new Error('请填写摘要指令。')
    if (settings.target >= settings.trigger) throw new Error(`目标占用必须低于触发比例 ${settings.trigger}%。`)
    const next = { ...settings, instruction: settings.instruction.trim() }
    await save({ type: 'compression.configure', ...target, settings: next, protectedIds: [...protectedSet] })
    setSettings(next); setNotice('已保存当前成员的压缩设置。')
  })
  const generate = (archiveId?: string) => perform(async () => {
    release()
    const jobId = crypto.randomUUID()
    job.current = jobId
    setLoading(true)
    try {
      const result = await window.chatsupiChat.command({ type: 'compression.generate', ...target, jobId, archiveId, throughMessageId: archiveId ? undefined : selected?.end.id })
      if (job.current === jobId && result.kind === 'compression') { setDraft(result); setTexts(result.archives.map(a => a.text)) }
    } finally { setLoading(false) }
  })
  const apply = () => perform(async () => {
    if (editing) await save({ type: 'compression.edit', ...target, archiveId: editing.id, text: texts[0] })
    else if (draft && job.current) {
      await save({ type: 'compression.apply', ...target, jobId: job.current, texts })
      setThrough('')
    }
    job.current = null
    setDraft(undefined); setEditing(undefined); setNotice('已保存。可在压缩记录中恢复原文。')
  })
  const restore = (a: HistoryArchive) => perform(async () => {
    if (!await ask({ title: '恢复这段原文？', description: '移除此段压缩记录，后续请求按原参与设置发送。历史请求不变。自动模式下，达到阈值时可能再次压缩。', confirmLabel: '恢复原文' })) return
    await save({ type: 'compression.edit', ...target, archiveId: a.id, text: null }); setNotice('已恢复原参与设置。')
  })
  const summaries = draft?.archives ?? (editing && [editing])
  const source = (a: HistoryArchive) => {
    const ids = new Set(a.messageIds)
    const groups = new Set(a.tools.map(g => g.id))
    return <details className="compression-sources"><summary>对应 {a.messageIds.length} 条消息 · 归档 {groups.size} 组工具记录</summary>
      {visible.filter(m => ids.has(m.id)).map(m => <p key={m.id}>第 {m.index} 条 · {m.text.slice(0, 150)}</p>)}
      {state.toolGroups.map((g, i) => groups.has(g.id) && <p key={g.id}>第 {i + 1} 组工具记录</p>)}
    </details>
  }
  const filtered = choosing ? visible.filter(m => !query || m.text.toLowerCase().includes(query.toLowerCase())) : []
  const auto = settings.mode === 'auto'
  return <Dialog title="上下文压缩" className="input-preview-dialog compression-dialog" {...(fromPreview
    ? { back: { label: '返回上下文预览', action: () => void close() } }
    : { onClose: () => void close(), closeLabel: '关闭上下文压缩' })}
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      {notice && <p role="status" className="hint">{notice}</p>}
      <div className="input-preview-footer"><span className="hint">{loading ? '正在生成摘要…' : dirty ? '保存设置后可生成摘要' : '仅处理已保存的历史，不提交草稿'}</span>
        <div className="app-dialog-actions">
          {loading ? <Button type="button" variant="secondary" onClick={release}>停止压缩</Button> : summaries ? <>
            <Button type="button" variant="secondary" disabled={locked} onClick={() => { release(); setDraft(undefined); setEditing(undefined); setError('') }}>取消</Button>
            <Button type="button" disabled={locked || summaries.some((s, i) => s.messageIds.length && !texts[i].trim())} onClick={() => void apply()}>{draft ? '应用压缩' : '保存摘要'}</Button>
          </> : <>
            {dirty ? <Button type="button" disabled={locked} onClick={() => void configure()}>保存设置</Button>
              : <Button type="button" disabled={locked || !ends.length || invalidEnd} onClick={() => void generate()}>生成压缩预览</Button>}
          </>}
        </div>
      </div>
    </>}>
    {confirmDialog}
    <p className="hint">仅影响当前会话{session.scene ? `的「${state.currentEntity.name}」` : ''}。原消息、参与开关和执行记录不变。</p>
    {summaries ? <SettingsSection title={draft ? '待应用的压缩结果' : '编辑历史摘要'}>
      {draft && <p>输入估算（编辑前）约 {number(draft.before)} → {number(draft.after)} Token{draft.after >= draft.before ? '，没有节省空间，建议缩短摘要。' : `，节省约 ${number(draft.before - draft.after)} Token。`}</p>}
      {summaries.map((summary, i) => <article key={summary.id} className="compression-record">
        {source(summary)}
        {summary.model && <label>{summaries.length > 1 && `第 ${i + 1} 段 · `}历史摘要 · {summary.model}<textarea rows={summaries.length > 1 ? 5 : 10} value={texts[i]} onChange={e => setTexts(texts.map((text, j) => j === i ? e.target.value : text))} /></label>}
      </article>)}
    </SettingsSection> : <>
      <fieldset disabled={locked}>
        <SettingsSection title="压缩旧对话">
          <label>压缩范围<select value={through} onChange={e => { setThrough(e.target.value); setError(''); setNotice('') }}>
            <option value="">{overTarget ? `推荐 · 从最早一段开始，目标占用 ${settings.target}%` : '推荐 · 最早一轮'}</option>
            {invalidEnd && <option value={through} disabled>第 {session.messages.findIndex(m => m.id === through) + 1} 条 · 暂不可选</option>}
            {ends.map(({ end }) => <option key={end.id} value={end.id}>到第 {end.index + 1} 条 · {end.item.text.slice(0, 52)}</option>)}
          </select></label>
          {!state.preview.ok ? <p role="alert" className="error-box">{state.preview.error}</p> : invalidEnd || !ends.length
            ? <p className="hint">{invalidEnd ? '这条消息不在可压缩的轮末。' : '没有可压缩的旧对话。'}最近至少保留 {saved.keep} 条原文，可在高级设置中调整。图片和受保护消息不参与压缩。</p>
            : <p className="hint">{selected ? `截至第 ${selected.end.index + 1} 条，分 ${selected.requests} 段生成，需请求 ${selected.requests} 次。` : `最近至少保留 ${saved.keep} 条原文，本次最多请求一次。`}旧对话将发送给「{model}」，可能产生费用。</p>}
        </SettingsSection>
        <details className="settings-disclosure settings-fold" ref={advancedPanel} open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)}><summary>高级设置<small>{auto ? `自动压缩 · ${settings.trigger}%` : '自动压缩已关闭'}</small></summary>
          <SettingsSection>
            <SettingSwitch label="自动压缩" checked={auto} change={enabled => patch({ mode: enabled ? 'auto' : 'notify' })} description="达到触发占用时，自动向下方模型发送旧对话并应用一段摘要，可能产生费用。窗口未知或断点续跑时不触发。" />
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
            <SettingSwitch label="优先归档旧工具记录" checked={settings.archiveTools} change={archiveTools => patch({ archiveTools })} description="按完整批次从后续输入中移除，不发送给摘要模型。仅归档工具已足够时不调用模型。" />
          </SettingsSection>
        </details>
        <details className="settings-disclosure settings-fold" open={choosing} onToggle={e => setChoosing(e.currentTarget.open)}><summary>保护重要消息 · 已选 {protectedSet.size} 条</summary>
          <p className="hint">只防止压缩，不改变原参与状态。保护已压缩的消息会暂停对应的整段摘要。</p>
          <input type="search" aria-label="搜索要保护的消息" placeholder="搜索消息正文" value={query} onChange={e => setQuery(e.target.value)} />
          <div className="compression-options">{filtered.map(m => <label key={m.id}><input type="checkbox" checked={protectedSet.has(m.id)} onChange={e => {
            const next = new Set(protectedSet); if (e.target.checked) next.add(m.id); else next.delete(m.id); setProtected(next); setNotice('')
          }} />第 {m.index} 条 · {m.text.slice(0, 120) || '图片消息'}</label>)}</div>
        </details>
      </fieldset>
      {archives.length > 0 && <SettingsSection title={`压缩记录 · ${active.length} / ${archives.length} 段生效`}>
        {archives.toReversed().map(a => <article key={a.id} className="compression-record">
          <div className="input-preview-line"><span>{a.automatic ? '自动' : '手动'} · {new Date(a.createdAt).toLocaleString('zh-CN')} · {a.model ?? '仅归档工具'}</span>
            <div className="flex flex-wrap gap-3">
              {a.model && <button type="button" className="text-button" disabled={locked || dirty} onClick={() => void generate(a.id)}>重新生成摘要</button>}
              {a.model && <button type="button" className="text-button" disabled={locked || dirty} onClick={() => { setEditing(a); setTexts([a.text]); setNotice('') }}>编辑摘要</button>}
              <button type="button" className="text-button" disabled={locked || dirty} onClick={() => void restore(a)}>恢复原文</button>
            </div>
          </div>
          {!active.includes(a.id) && <p className="hint">未生效。请检查原文、顺序、保护范围和参与状态。</p>}
          {a.text && <p className="compression-text">{a.text}</p>}{source(a)}
        </article>)}
      </SettingsSection>}
    </>}
  </Dialog>
}
