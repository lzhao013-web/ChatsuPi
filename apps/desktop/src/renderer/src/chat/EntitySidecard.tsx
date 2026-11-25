import { useState } from 'react'
import { memoryScopeLabel } from '@chatsupi/core/memory'
import type { ChatCommand, ChatState, ContextItem, Entity, ModuleEntry, VariableBinding } from '@chatsupi/core/chat-contracts'
import type { WorldBookActivity, WorldBookPreview } from '@chatsupi/core/world-books'
import { BookOpen, ChevronRight, Layers3, Maximize2, Pencil, Pin, Settings2, Sparkles, UserRound, Wrench, X } from 'lucide-react'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { AssetImage } from './Appearance'
import { MemoryEditor } from './MemoryEditor'
import { enabledWorldBookBinding } from './SessionWorldBooks'

export function EntitySidecard({
  entity,
  portraitId,
  state,
  hasDraft,
  draftBooks,
  disabled,
  save,
  editContext,
  editVariable,
  openEntitySettings,
  openSessionSettings,
  openWorldBooks,
  openTools,
  openContext,
  close,
}: {
  entity: Entity
  portraitId: string
  state: ChatState
  hasDraft: boolean
  draftBooks: WorldBookPreview | null
  disabled: boolean
  save: (command: ChatCommand) => Promise<void>
  editContext: (item: ContextItem) => void
  editVariable: (binding: VariableBinding) => void
  openEntitySettings: () => void
  openSessionSettings: () => void
  openWorldBooks: () => void
  openTools: () => void
  openContext: () => void
  close: () => void
}) {
  const [zoomOpen, setZoomOpen] = useState(false)
  const [bookId, setBookId] = useState<string | null>(null)
  const session = state.session!
  const openBook = state.memoryBooks.find((book) => book.instanceId === bookId)
  const activeRun = state.active.find((run) => run.sessionId === session.id)

  const resolved = state.preview?.ok ? state.preview.value : state.preview
  const bindings = resolved?.bindings ?? []
  const items = resolved?.items ?? []
  const byId = new Map(items.map((item) => [item.entryId, item]))
  const ordered = (resolved?.order ?? []).map((id) => byId.get(id)).filter((item): item is ContextItem => !!item)

  const selectedPersona = session.settings.userPersonaId
    ? state.global.personas.find((persona) => persona.id === session.settings.userPersonaId) ?? null
    : null
  const usesPersona = entity.instances.some((instance) =>
    session.context.includedInstances.includes(instance.instanceId)
    && state.modules.some((module) => module.moduleId === instance.moduleId && module.variables.some((variable) => variable.source.kind === 'persona-name')))
  const showIdentity = bindings.length > 0 || selectedPersona !== null || usesPersona

  const loreItems = ordered.filter((item) =>
    item.source.kind !== 'message' && !item.reference && !item.memoryScope && item.excluded === null && item.text.trim().length > 0)

  const worldBooks = enabledWorldBookBinding(entity, state.modules, state.moduleIssues)
  const nextBooks = hasDraft ? draftBooks : state.worldBookPreview
  const activeBookList: WorldBookActivity[] | null = activeRun ? activeRun.worldBooks : nextBooks?.ok ? nextBooks.books : null
  const bookEntryCount = activeBookList ? activeBookList.reduce((sum, book) => sum + book.entries.length, 0) : 0
  const showKnowledge = state.memoryBooks.length > 0 || !!worldBooks

  const includedCount = entity.instances.filter((instance) => session.context.includedInstances.includes(instance.instanceId)).length
  const showTools = entity.instances.some((instance) => state.modules.some((module) => module.moduleId === instance.moduleId && module.hasTools))
    || state.toolGroups.length > 0 || state.toolCalls.length > 0
  const awaitingTools = state.toolCalls.some((call) => call.status === 'awaiting')
  const enabledToolCount = state.tools.filter((tool) => tool.enabled && !tool.issue).length
  const charBinding = bindings.find((binding) => binding.name === 'char' && binding.active)
  const subtitle = charBinding && charBinding.value.trim() && charBinding.value.trim() !== entity.name.trim()
    ? `角色称呼：${charBinding.value.trim()}`
    : null

  return <>
    <aside className="portrait-panel" aria-label="实体侧卡" onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], :popover-open')) {
        event.preventDefault()
        close()
      }
    }}>
      <header className="portrait-panel-header">
        <span className="portrait-panel-heading"><UserRound size={15} aria-hidden="true" /><strong>实体侧卡</strong></span>
        <div className="portrait-panel-header-actions">
          <button type="button" className="icon-button" aria-label="实体设置" title="打开实体设置" disabled={disabled} onClick={openEntitySettings}><Settings2 size={15} aria-hidden="true" /></button>
          <button type="button" className="icon-button" aria-label="关闭实体侧卡" title="关闭实体侧卡" onClick={close}><X size={16} aria-hidden="true" /></button>
        </div>
      </header>

      <div className="portrait-panel-body">
        <button type="button" className="portrait-frame-button" aria-label={`查看大图：${entity.name}`} title="点击放大查看立绘" onClick={() => setZoomOpen(true)}>
          <AssetImage id={portraitId} alt={`${entity.name}的立绘`} className="portrait-frame-image" />
          <span className="portrait-frame-caption">
            <span className="portrait-frame-titles">
              <strong>{entity.name}</strong>
              {subtitle && <small>{subtitle}</small>}
            </span>
            <Maximize2 size={13} aria-hidden="true" />
          </span>
        </button>

        {showIdentity && <section className="sidecard-section" aria-label="身份与人设">
          <div className="sidecard-section-head">
            <h3>身份与人设</h3>
          </div>
          {bindings.length > 0 && <div className="sidecard-binding-list">
            {bindings.map((binding) => <div key={`${binding.instanceId}:${binding.name}`} className={`sidecard-binding-row ${binding.active ? '' : 'is-inactive'}`}>
              <span className="sidecard-binding-meta">
                <span className="sidecard-binding-role">{binding.name === 'char' ? '角色' : '用户'}</span>
                <code className="context-var-code">{`{{${binding.name}}}`}</code>
              </span>
              <strong className="sidecard-binding-value truncate" title={binding.value || undefined}>{binding.value || '（空名称）'}</strong>
              {binding.overridden && <span className="context-pill is-accent">覆盖</span>}
              {!binding.active && <span className="context-pill is-muted">停用</span>}
              <button type="button" className="icon-button sidecard-inline-action" aria-label={`覆盖 {{${binding.name}}} 名称`} title={`覆盖 {{${binding.name}}} 名称`} disabled={disabled} onClick={() => editVariable(binding)}>
                <Pencil size={12} aria-hidden="true" />
              </button>
            </div>)}
          </div>}
          {(selectedPersona || usesPersona) && <div className="sidecard-subcard">
            <div className="sidecard-subcard-head">
              <span className="sidecard-sublabel">当前用户人设</span>
              <button type="button" className="text-button ml-auto" disabled={disabled} onClick={openSessionSettings}>{selectedPersona ? '切换人设' : '选择人设'}</button>
            </div>
            {selectedPersona ? <>
              <strong className="sidecard-persona-name truncate" title={selectedPersona.name || '未命名人设'}>{selectedPersona.name || '未命名人设'}</strong>
              {selectedPersona.description.trim() && <p className="sidecard-persona-desc line-clamp-3" title={selectedPersona.description.trim()}>{selectedPersona.description.trim()}</p>}
            </> : <p className="hint mt-1">本会话尚未选择用户人设。</p>}
          </div>}
        </section>}

        <section className="sidecard-section" aria-label="设定与资料">
          <div className="sidecard-section-head">
            <h3>设定与资料</h3>
            <span className="context-count-pill">{loreItems.length} 项生效</span>
          </div>
          {loreItems.length === 0 ? <div className="sidecard-empty-card">
            <p>当前会话暂无生效的设定或资料文本。</p>
            <button type="button" className="text-button" disabled={disabled} onClick={openEntitySettings}>编辑实体模块</button>
          </div> : <div className="sidecard-lore-list">
            {loreItems.map((item, index) => {
              const entry = session.context.entries.find((candidate) => candidate.id === item.entryId)
              const overridden = entry?.source.kind === 'module' && (entry as ModuleEntry).override !== null
              const templateBroken = item.template && item.expandedText === null
              return <details key={item.entryId} className={`sidecard-disclosure ${overridden ? 'is-overridden' : ''}`} open={index === 0}>
                <summary className="sidecard-disclosure-summary">
                  <ChevronRight size={13} className="sidecard-chevron" aria-hidden="true" />
                  <span className="sidecard-disclosure-title" title={item.label}>{item.label}</span>
                  {templateBroken && <span className="context-pill is-danger">模板异常</span>}
                  {overridden && <span className="context-pill is-accent">覆盖</span>}
                  {item.source.kind === 'custom' && <span className="context-pill">会话</span>}
                </summary>
                <div className="sidecard-disclosure-body">
                  <p className="sidecard-excerpt">{item.text}</p>
                  <div className="sidecard-card-foot">
                    <span className="hint">{item.mode.kind === 'system' ? '系统区' : '历史注入'}</span>
                    <button type="button" className="text-button ml-auto" disabled={disabled} onClick={() => editContext(item)}>编辑内容</button>
                  </div>
                </div>
              </details>
            })}
          </div>}
        </section>

        {showKnowledge && <section className="sidecard-section" aria-label="记忆与世界书">
          <div className="sidecard-section-head">
            <h3>记忆与世界书</h3>
          </div>
          <div className="sidecard-stack">
            {state.memoryBooks.map((book) => {
              const enabledEntries = book.entries.filter((entry) => entry.enabled)
              const pinnedCount = enabledEntries.filter((entry) => entry.mode === 'pinned').length
              const onDemandCount = enabledEntries.filter((entry) => entry.mode === 'on-demand').length
              return <div key={book.instanceId} className="sidecard-subcard">
                <div className="sidecard-subcard-head">
                  <strong className="truncate" title={book.name}>{book.name}</strong>
                  <span className="context-pill">{memoryScopeLabel(book.scope)}</span>
                </div>
                <p className="hint mt-1">
                  {book.entries.length === 0
                    ? '暂无记忆条目'
                    : `启用 ${enabledEntries.length}/${book.entries.length} 条（常驻 ${pinnedCount} · 按需 ${onDemandCount}）`}
                  {book.lockedBy ? ' · 运行中只读' : ''}
                </p>
                {enabledEntries.length > 0 && <div className="sidecard-tag-list">
                  {enabledEntries.slice(0, 4).map((entry) => <span key={entry.key} className="sidecard-tag" title={entry.summary || entry.title}>
                    {entry.mode === 'pinned' && <Pin size={10} aria-hidden="true" />}
                    <span className="truncate">{entry.title}</span>
                  </span>)}
                  {enabledEntries.length > 4 && <span className="sidecard-tag is-more">+{enabledEntries.length - 4}</span>}
                </div>}
                <div className="sidecard-card-foot">
                  <button type="button" className="text-button" onClick={() => setBookId(book.instanceId)}>查看与编辑记忆</button>
                </div>
              </div>
            })}

            {worldBooks && <div className="sidecard-subcard">
              <div className="sidecard-subcard-head">
                <span className="sidecard-inline-heading"><BookOpen size={13} aria-hidden="true" /><strong>世界书</strong></span>
                <span className={`context-pill ${activeRun || hasDraft ? 'is-accent' : ''}`}>
                  {activeBookList === null
                    ? (nextBooks?.ok === false ? '预览异常' : '检查中…')
                    : `${activeRun ? '本次' : '预计'} ${activeBookList.length} 本 · ${bookEntryCount} 条`}
                </span>
              </div>
              {nextBooks && !activeRun && !nextBooks.ok
                ? <p className="warning-box mt-2">{nextBooks.error}</p>
                : activeBookList && activeBookList.length > 0
                  ? <ul className="sidecard-wb-list">
                    {activeBookList.map((book) => <li key={book.id} className="sidecard-wb-book">
                      <div className="sidecard-wb-book-head">
                        <strong className="truncate" title={book.name}>{book.name}</strong>
                        <span>{book.entries.length} 条</span>
                      </div>
                      {book.entries.length > 0 && <div className="sidecard-tag-list">
                        {book.entries.slice(0, 4).map((entry) => <span key={entry.id} className="sidecard-tag"
                          title={entry.reason === 'constant' ? `${entry.name}（常驻）` : `${entry.name}（命中「${entry.reason.keyword}」）`}>
                          {entry.reason === 'constant' ? <Pin size={10} aria-hidden="true" /> : <Sparkles size={10} aria-hidden="true" />}
                          <span className="truncate">{entry.name}</span>
                        </span>)}
                        {book.entries.length > 4 && <span className="sidecard-tag is-more">+{book.entries.length - 4}</span>}
                      </div>}
                    </li>)}
                  </ul>
                  : activeBookList && <p className="hint mt-1">当前未选书或暂无条目命中。</p>}
              <div className="sidecard-card-foot">
                {!activeRun && hasDraft && <span className="hint">含输入框草稿</span>}
                <button type="button" className="text-button ml-auto" disabled={disabled} onClick={openWorldBooks}>切换世界书</button>
              </div>
            </div>}
          </div>
        </section>}

        <section className="sidecard-footer" aria-label="快捷入口">
          <div className="sidecard-status-strip">
            <span className="context-pill">模块 {includedCount}/{entity.instances.length} 纳入</span>
            {showTools && <button type="button" className={`sidecard-tool-chip ${awaitingTools ? 'is-awaiting' : ''}`} onClick={openTools}>
              <Wrench size={11} aria-hidden="true" />
              <span>{awaitingTools ? '有工具待授权' : `工具 ${enabledToolCount} 可用`}</span>
            </button>}
          </div>
          <div className="sidecard-quick-actions">
            <Button type="button" variant="secondary" disabled={disabled} onClick={openEntitySettings}><Settings2 size={13} aria-hidden="true" />实体设置</Button>
            <Button type="button" variant="secondary" onClick={openContext}><Layers3 size={13} aria-hidden="true" />会话上下文</Button>
          </div>
        </section>
      </div>
    </aside>

    {zoomOpen && <Dialog title={`${entity.name} · 立绘`} closeLabel="关闭立绘预览" closeOnBackdrop className="portrait-zoom-dialog" onClose={() => setZoomOpen(false)}>
      <div className="portrait-zoom-stage">
        <AssetImage id={portraitId} alt={`${entity.name}的立绘大图`} className="portrait-zoom-image" />
      </div>
    </Dialog>}
    {openBook && <MemoryEditor key={`${session.id}:${openBook.instanceId}:${openBook.revision}:${openBook.lockedBy}`} session={session} book={openBook} owner={state.sessions.find((item) => item.id === openBook.lockedBy)?.title} save={save} close={() => setBookId(null)} />}
  </>
}
