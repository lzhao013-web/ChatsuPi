import { useEffect, useMemo, useRef, useState } from 'react'
import { defaultCompression, type ChatCommand, type ChatResult, type CompressionSettings, type HistoryArchive, type SessionChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { SettingsSection, SettingSwitch } from '../components/ui/settings'

type Draft = Extract<ChatResult, { kind: 'compression' }>
const cancel = (jobId: string) => window.chatsupiChat.command({ type: 'compression.cancel', jobId })
const number = (n: number) => n.toLocaleString('zh-CN')

export function CompressionDialog({ state, busy, save, back }: {
  state: SessionChatState; busy: boolean; save: (command: ChatCommand) => Promise<void>; back: () => void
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
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const [draft, setDraft] = useState<Draft>()
  const [editing, setEditing] = useState<HistoryArchive>()
  const [text, setText] = useState('')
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
    if ((dirty || draft || loading || (editing && editing.text !== text)) && !await discard(loading ? '返回会停止正在生成的摘要。' : '未保存的压缩设置或摘要将丢失。')) return
    back()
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
      const result = await window.chatsupiChat.command({ type: 'compression.generate', ...target, jobId, archiveId })
      if (job.current === jobId && result.kind === 'compression') { setDraft(result); setText(result.archive.text) }
    } finally { setLoading(false) }
  })
  const apply = () => perform(async () => {
    if (editing) await save({ type: 'compression.edit', ...target, archiveId: editing.id, text })
    else if (draft && job.current) await save({ type: 'compression.apply', ...target, jobId: job.current, text })
    job.current = null
    setDraft(undefined); setEditing(undefined); setNotice('已保存。可在压缩记录中恢复原文。')
  })
  const restore = (a: HistoryArchive) => perform(async () => {
    if (!await ask({ title: '恢复这段原文？', description: '移除此段压缩记录，后续请求按原参与设置发送。历史请求不变。自动模式下，达到阈值时可能再次压缩。', confirmLabel: '恢复原文' })) return
    await save({ type: 'compression.edit', ...target, archiveId: a.id, text: null }); setNotice('已恢复原参与设置。')
  })
  const summary = draft?.archive ?? editing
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
  return <Dialog title="上下文压缩" className="input-preview-dialog compression-dialog" back={{ label: '返回上下文预览', action: () => void close() }}
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      {notice && <p role="status" className="hint">{notice}</p>}
      <div className="input-preview-footer"><span className="hint">{loading ? '正在生成摘要…' : dirty ? '保存设置后可生成摘要' : '仅处理已保存的历史，不提交草稿'}</span>
        <div className="app-dialog-actions">
          {loading ? <Button type="button" variant="secondary" onClick={release}>停止压缩</Button> : summary ? <>
            <Button type="button" variant="secondary" disabled={locked} onClick={() => { release(); setDraft(undefined); setEditing(undefined); setError('') }}>取消</Button>
            <Button type="button" disabled={locked || (!!summary.messageIds.length && !text.trim())} onClick={() => void apply()}>{draft ? '应用压缩' : '保存摘要'}</Button>
          </> : <>
            <Button type="button" variant="secondary" disabled={locked || !dirty} onClick={() => void configure()}>保存设置</Button>
            {settings.mode !== 'notify' && <Button type="button" disabled={locked || dirty} onClick={() => void generate()}>生成压缩预览</Button>}
          </>}
        </div>
      </div>
    </>}>
    {confirmDialog}
    <p className="hint">仅影响当前会话{session.scene ? `的「${state.currentEntity.name}」` : ''}。原消息、参与开关和执行记录不变。</p>
    {summary ? <SettingsSection title={draft ? '待应用的压缩结果' : '编辑历史摘要'}>
      {draft && <p>原文输入约 {number(draft.before)} → {number(draft.after)} Token{draft.after >= draft.before ? '，没有节省空间，建议缩短摘要。' : '（编辑前）'}</p>}
      {source(summary)}
      {summary.model && <label>历史摘要 · {summary.model}<textarea rows={10} value={text} onChange={e => setText(e.target.value)} /></label>}
    </SettingsSection> : <>
      <fieldset disabled={locked}>
        <SettingsSection title="压缩策略">
          <label>模式<select value={settings.mode} onChange={e => patch({ mode: e.target.value as CompressionSettings['mode'] })}>
            <option value="notify">仅提醒</option><option value="manual">手动压缩</option><option value="auto">自动压缩</option>
          </select></label>
          {settings.mode === 'notify' ? <p className="hint">不生成新摘要，已应用的压缩记录仍然生效。</p> : <>
            <div className="compression-fields">
              {auto && <label>触发占用（%）<input type="number" min={2} max={100} value={settings.trigger || ''} onChange={e => patch({ trigger: Number(e.target.value) })} /></label>}
              <label>目标占用（%）<input type="number" min={1} max={99} value={settings.target || ''} onChange={e => patch({ target: Number(e.target.value) })} /></label>
              <label>最近保留原文（条）<input type="number" min={1} value={settings.keep || ''} onChange={e => patch({ keep: Number(e.target.value) })} /></label>
            </div>
            {auto && <p className="hint">生成前达到阈值时自动应用一段新摘要，目标占用不保证达到。窗口未知或断点续跑时不自动压缩。</p>}
            <label>摘要模型<select value={settings.modelId ?? ''} onChange={e => patch({ modelId: e.target.value || null })}>
              <option value="">跟随当前发言模型</option>
              {settings.modelId && !state.global.models.some(m => m.id === settings.modelId) && <option value={settings.modelId}>模型已移除，请重新选择</option>}
              {state.global.models.map(m => <option key={m.id} value={m.id}>{m.name} · {state.global.connections.find(c => c.id === m.connectionId)?.name}</option>)}
            </select></label>
            <p className="hint">生成摘要会把当前成员可见的旧消息文本发给所选模型，可能产生费用。系统指令、模块、图片消息、已压缩及被保护的消息不作为摘要材料。</p>
            <label>摘要指令<textarea rows={3} value={settings.instruction} onChange={e => patch({ instruction: e.target.value })} /></label>
            <SettingSwitch label="优先归档旧工具记录" checked={settings.archiveTools} change={archiveTools => patch({ archiveTools })} description="按完整批次从后续输入中移除，不发送给摘要模型。仅归档工具已足够时不调用模型。" />
          </>}
        </SettingsSection>
        <details className="compression-sources" open={choosing} onToggle={e => setChoosing(e.currentTarget.open)}><summary>保护重要消息 · 已选 {protectedSet.size} 条</summary>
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
            <div className="flex gap-3">
              {a.model && settings.mode !== 'notify' && <button type="button" className="text-button" disabled={locked || dirty} onClick={() => void generate(a.id)}>重新生成摘要</button>}
              {a.model && <button type="button" className="text-button" disabled={locked || dirty} onClick={() => { setEditing(a); setText(a.text); setNotice('') }}>编辑摘要</button>}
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
