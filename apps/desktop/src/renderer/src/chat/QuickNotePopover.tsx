import { useEffect, useId, useRef, useState } from 'react'
import { Layers3, StickyNote, Trash2 } from 'lucide-react'
import type { ChatCommand, CustomEntry, ModuleMode, Session } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'

const defaultQuickNoteMode: ModuleMode = { kind: 'history', position: { kind: 'depth', depth: 1 }, role: 'user' }

function depthOf(mode: ModuleMode | null): number | null {
  return mode && mode.kind === 'history' && typeof mode.position === 'object' && mode.position.kind === 'depth'
    ? mode.position.depth
    : null
}

export function QuickNotePopover({ session, save, openContext, busy, disabled }: {
  session: Session
  save: (command: ChatCommand) => Promise<void>
  openContext: () => void
  busy: boolean
  disabled: boolean
}) {
  const popoverId = useId()
  const textId = useId()
  const popoverRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const entry = (session.context.entries.find((item) => item.source.kind === 'custom' && (item as CustomEntry).quickNote === true) as CustomEntry | undefined) ?? null
  const customModeDepth = entry ? depthOf(entry.mode) : 1
  const usesDepthMode = customModeDepth !== null

  const [text, setText] = useState(entry?.text ?? '')
  const [depth, setDepth] = useState(String(customModeDepth ?? 1))
  const [role, setRole] = useState<'user' | 'assistant'>(entry?.mode.kind === 'history' ? entry.mode.role : 'user')
  const [enabled, setEnabled] = useState(entry?.enabled ?? true)
  const [template, setTemplate] = useState(entry?.template ?? true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const syncFromEntry = (target: CustomEntry | null) => {
    setText(target?.text ?? '')
    const d = target ? depthOf(target.mode) : 1
    setDepth(String(d ?? 1))
    setRole(target?.mode.kind === 'history' ? target.mode.role : 'user')
    setEnabled(target?.enabled ?? true)
    setTemplate(target?.template ?? true)
    setError('')
  }

  useEffect(() => {
    syncFromEntry(entry)
  }, [session.id, entry?.id, entry?.text, entry?.enabled, entry?.template, entry?.mode])

  const parsedDepth = /^\d+$/.test(depth.trim()) ? Number(depth.trim()) : null
  const depthInvalid = usesDepthMode && parsedDepth === null
  const activeNote = !!entry && entry.enabled && entry.text.trim().length > 0

  const hide = () => {
    popoverRef.current?.hidePopover()
  }

  const submit = async () => {
    if (saving || busy || disabled) return
    if (depthInvalid) {
      setError('回溯深度需要是大于等于 0 的整数。')
      return
    }
    setSaving(true)
    setError('')
    try {
      const mode: ModuleMode = usesDepthMode
        ? { kind: 'history', position: { kind: 'depth', depth: parsedDepth! }, role }
        : entry?.mode ?? defaultQuickNoteMode
      if (entry) {
        await save({
          type: 'custom.save',
          sessionId: session.id,
          version: session.version,
          entryId: entry.id,
          name: entry.name,
          text,
          enabled,
          mode,
          template,
          quickNote: true,
        })
      } else {
        if (!text.trim()) {
          setError('请先填写便签正文。')
          return
        }
        await save({
          type: 'custom.create',
          sessionId: session.id,
          version: session.version,
          name: '场景便签',
          text,
          enabled,
          mode,
          template,
          quickNote: true,
        })
      }
      hide()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存便签失败')
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!entry || saving || busy || disabled) return
    setSaving(true)
    setError('')
    try {
      await save({ type: 'custom.delete', sessionId: session.id, version: session.version, entryId: entry.id })
      hide()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除便签失败')
    } finally {
      setSaving(false)
    }
  }

  return <>
    <button
      type="button"
      className={`icon-button quick-note-trigger ${activeNote ? 'is-active' : ''}`}
      data-active={activeNote ? 'true' : undefined}
      popoverTarget={popoverId}
      aria-label="场景便签"
      title={activeNote ? '场景便签（已生效，点击编辑）' : entry ? '场景便签（已停用或为空）' : '场景便签（会话快捷注释）'}
    >
      <StickyNote size={15} aria-hidden="true" />
      {activeNote && <span className="quick-note-dot" aria-hidden="true" />}
    </button>
    <div
      ref={popoverRef}
      id={popoverId}
      popover="auto"
      role="region"
      aria-label="场景便签"
      className="quick-note-popover"
      onToggle={(event) => {
        if (event.newState === 'open') {
          syncFromEntry(entry)
          requestAnimationFrame(() => textareaRef.current?.focus())
        }
      }}
    >
      <div className="quick-note-header">
        <h3>场景便签</h3>
        <span className={`quick-note-status ${activeNote ? 'is-active' : ''}`}>
          {activeNote ? '已生效' : entry ? (entry.enabled ? '空内容' : '已停用') : '未设置'}
        </span>
      </div>
      <p className="hint quick-note-hint">
        保存为本会话自定义条目（历史内注入，非原生 system），可在上下文侧栏与预览中查看或调整。
      </p>
      <fieldset disabled={saving || busy || disabled} className="quick-note-fieldset">
        <label htmlFor={textId} className="sr-only">便签正文</label>
        <textarea
          ref={textareaRef}
          id={textId}
          aria-label="便签正文"
          className="quick-note-textarea"
          rows={4}
          placeholder="例如：当前雨夜氛围克制，注重环境与眼神细节，放慢对话节奏。"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              void submit()
            }
          }}
        />
        {usesDepthMode ? (
          <div className="quick-note-row">
            <label>
              回溯深度
              <input
                type="number"
                min={0}
                step={1}
                aria-label="便签回溯深度"
                value={depth}
                onChange={(event) => setDepth(event.target.value)}
              />
            </label>
            <label>
              注入角色
              <select aria-label="便签注入角色" value={role} onChange={(event) => setRole(event.target.value as 'user' | 'assistant')}>
                <option value="user">user 文本注入</option>
                <option value="assistant">assistant 文本注入</option>
              </select>
            </label>
          </div>
        ) : (
          <p className="hint quick-note-custom-mode">已在上下文侧栏自定义注入位置，保存将保留该位置。</p>
        )}
        <div className="quick-note-checks">
          <label className="check-label">
            <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
            参与上下文
          </label>
          <label className="check-label">
            <input type="checkbox" checked={template} onChange={(event) => setTemplate(event.target.checked)} />
            展开 {'{{char}}'} / {'{{user}}'}
          </label>
        </div>
        {depthInvalid && <p role="alert" className="error-box">回溯深度需要是大于等于 0 的整数。</p>}
        {error && !depthInvalid && <p role="alert" className="error-box">{error}</p>}
        <div className="quick-note-footer">
          <button type="button" className="text-button quick-note-context-link" onClick={() => { hide(); openContext() }}>
            <Layers3 size={13} aria-hidden="true" />在上下文查看
          </button>
          <div className="quick-note-actions">
            {entry && <button type="button" className="icon-button danger-button" aria-label="删除场景便签" title="删除场景便签" onClick={() => void remove()}>
              <Trash2 size={14} aria-hidden="true" />
            </button>}
            <Button type="button" disabled={saving || busy || disabled || depthInvalid} onClick={() => void submit()}>
              {saving ? '保存中…' : '保存便签'}
            </Button>
          </div>
        </div>
      </fieldset>
    </div>
  </>
}
