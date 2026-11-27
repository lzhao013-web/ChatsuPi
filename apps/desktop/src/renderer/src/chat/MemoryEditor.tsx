import { ResourceEditor, ResourceItem } from '../components/ui/settings'
import { useState } from 'react'
import { memoryEntrySchema, memoryScopeLabel, type MemoryEntry, type MemoryBookView } from '@chatsupi/core/memory'
import type { ChatCommand, Session } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'

const blank = (): MemoryEntry => ({ key: '', title: '', content: '', summary: '', mode: 'pinned', enabled: true })
function Fields({ entry, fixedKey, change }: { entry: MemoryEntry; fixedKey?: boolean; change: (entry: MemoryEntry) => void }) {
  const set = (patch: Partial<MemoryEntry>) => change({ ...entry, ...patch })
  return <div className="context-editor-stack">
    <div className="context-form-grid"><label>条目标识<input disabled={fixedKey} maxLength={120} value={entry.key} onChange={(event) => set({ key: event.target.value })} /></label>
      <label>标题<input maxLength={120} value={entry.title} onChange={(event) => set({ title: event.target.value })} /></label></div>
    <label>记忆正文<textarea className="context-textarea" maxLength={65536} value={entry.content} onChange={(event) => set({ content: event.target.value })} /></label>
    <label>目录摘要（可选）<input maxLength={500} value={entry.summary} onChange={(event) => set({ summary: event.target.value })} /></label>
    <div className="context-form-grid"><label>注入方式<select value={entry.mode} onChange={(event) => set({ mode: event.target.value as MemoryEntry['mode'] })}>
      <option value="pinned">常驻 · 完整正文</option><option value="on-demand">按需 · 仅目录</option></select></label>
      <label className="check-label"><input type="checkbox" checked={entry.enabled} onChange={(event) => set({ enabled: event.target.checked })} />启用条目</label></div>
  </div>
}
export function InitialNotes({ entries, change }: { entries: MemoryEntry[]; change: (entries: MemoryEntry[]) => void }) {
  return <div className="module-list-field mt-3"><strong>初始条目</strong>{entries.map((entry, index) => <details key={index} className="context-disclosure"><summary>{entry.title || `条目 ${index + 1}`}</summary>
    <Fields entry={entry} change={(value) => change(entries.map((item, i) => i === index ? value : item))} />
    <button type="button" className="text-button" onClick={() => change(entries.filter((_, i) => i !== index))}>移除此初始条目</button></details>)}
    <Button type="button" variant="secondary" onClick={() => change([...entries, blank()])}>添加初始条目</Button></div>
}
export function MemoryEditor({ session, book, owner, save, close }: { session: Session; book: MemoryBookView; owner?: string; save: (command: ChatCommand) => Promise<void>; close: () => void }) {
  const [selected, select] = useState<string | null>(book.entries[0]?.key ?? null)
  const original = book.entries.find((item) => item.key === selected)
  const [draft, setDraft] = useState(original ?? blank())
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const { ask, confirmDialog } = useConfirm()
  const target = { sessionId: session.id, version: session.version, instanceId: book.instanceId, revision: book.revision }
  const submit = async (remove: boolean) => {
    if (remove && !await ask({ title: '删除记忆条目？', description: `删除「${draft.title}」。影响范围：${memoryScopeLabel(book.scope)}。`, confirmLabel: '删除条目', destructiveIcon: true })) return
    setBusy(true); setError('')
    try { await save(remove ? { type: 'memory.delete', ...target, key: draft.key } : { type: 'memory.save', ...target, create: !original, entry: draft }); close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  const discard = async () => JSON.stringify(original ?? blank()) === JSON.stringify(draft) || await ask({ title: '放弃未保存的修改？', description: '记忆条目尚未保存。', confirmLabel: '放弃修改', cancelLabel: '继续编辑' })
  const pick = async (entry?: MemoryEntry) => { if (await discard()) { select(entry?.key ?? null); setDraft(entry ?? blank()); setError('') } }
  return <><Dialog title={book.name} onClose={() => void discard().then((ok) => { if (ok) close() })} footer={<div className="app-dialog-actions">
    {original && <Button variant="quiet" disabled={busy || !!book.lockedBy} onClick={() => void submit(true)}>删除条目</Button>}
    <Button disabled={busy || !!book.lockedBy || !memoryEntrySchema.safeParse(draft).success} onClick={() => void submit(false)}>保存条目</Button></div>}>
    <p className="hint">{memoryScopeLabel(book.scope)} · {book.entries.length} 条记忆</p>
    {book.lockedBy && <p className="warning-box">会话「{owner}」正在使用这本记忆，运行结束前仅可查看。</p>}
    <ResourceEditor label="记忆条目" items={book.entries.map(item => <ResourceItem key={item.key} disabled={busy} aria-pressed={item.key === selected} onClick={() => { if (selected !== item.key) void pick(item) }}><strong>{item.title}</strong><small>{item.key}{!item.enabled && '（已停用）'}</small></ResourceItem>)} actions={<Button variant="secondary" disabled={busy || !!book.lockedBy} onClick={() => void pick()}>新增条目</Button>}>
    <fieldset disabled={busy || !!book.lockedBy}><Fields entry={draft} fixedKey={!!original} change={setDraft} /></fieldset>
    </ResourceEditor>
    {error && <p role="alert" className="error-box">{error}</p>}
  </Dialog>{confirmDialog}</>
}
