import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { SessionChatState } from '@chatsupi/core/chat-contracts'
import { ArrowRight, ChevronRight, Maximize2, Settings2, UserRound, X } from 'lucide-react'
import { Dialog } from '../components/ui/dialog'
import { AssetImage } from './Appearance'

function SidecardText({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  const preview = useRef<HTMLParagraphElement>(null)
  const [clipped, setClipped] = useState(false)
  const [reading, setReading] = useState(false)
  useLayoutEffect(() => {
    const paragraph = preview.current!
    const measure = () => setClipped(paragraph.scrollHeight > paragraph.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(paragraph)
    return () => observer.disconnect()
  }, [text])

  return <>
    <p ref={preview} className="sidecard-prose">{text}</p>
    {(clipped || children) && <div className="sidecard-text-actions">
      {clipped && <button type="button" className="text-button" aria-haspopup="dialog" onClick={() => setReading(true)}>阅读全文</button>}
      {children}
    </div>}
    {reading && <Dialog title={title} closeLabel="关闭全文" closeOnBackdrop className="sidecard-reader" onClose={() => setReading(false)}>
      <p className="sidecard-reader-text">{text}</p>
    </Dialog>}
  </>
}

export function EntitySidecard({ state, portraitId, motion, disabled, openEntitySettings, openContext, close }: {
  motion?: import('@chatsupi/core/visuals').VisualLook['motion']
  state: SessionChatState
  portraitId: string
  disabled: boolean
  openEntitySettings: () => void
  openContext: (entryId?: string) => void
  close: () => void
}) {
  const [zoomOpen, setZoomOpen] = useState(false)
  const { currentEntity: entity, session, preview } = state
  const resolved = preview.ok ? preview.value : preview
  const activeName = (name: 'char' | 'user') => {
    const matches = resolved.bindings.filter(binding => binding.active && binding.name === name)
    return matches.length === 1 ? matches[0].value.trim() : undefined
  }
  const charName = activeName('char'), userName = activeName('user')
  const persona = state.global.personas.find(persona => persona.id === session.settings.userPersonaId)
  const byId = new Map(resolved.items.map(item => [item.entryId, item]))
  const savedEntries = new Set(session.context.entries.map(entry => entry.id))
  const lore = resolved.order.map(id => byId.get(id)!).filter(item => savedEntries.has(item.entryId)
    && item.source.kind !== 'message' && !item.reference && !item.memoryScope
    && item.excluded === null && !item.issue && item.text.trim())

  return <>
    <aside className="portrait-panel" aria-label="实体侧卡" onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], :popover-open')) {
        event.preventDefault()
        close()
      }
    }}>
      <header className="portrait-panel-header">
        <h2 className="portrait-panel-heading"><UserRound size={15} aria-hidden="true" />实体侧卡</h2>
        <div className="portrait-panel-header-actions">
          <button type="button" className="text-button" disabled={disabled} onClick={openEntitySettings}><Settings2 size={14} aria-hidden="true" />实体设置</button>
          <button type="button" className="icon-button" aria-label="关闭实体侧卡" onClick={close}><X size={16} aria-hidden="true" /></button>
        </div>
      </header>

      <div className="portrait-panel-body">
        <div className="sidecard-identity">
          <button type="button" className="portrait-frame-button" data-motion={motion} aria-label={`查看大图：${entity.name}`} title="放大立绘" onClick={() => setZoomOpen(true)}>
            <AssetImage key={portraitId} id={portraitId} alt={`${entity.name}的立绘`} className="portrait-frame-image" />
            <span className="portrait-zoom-icon"><Maximize2 size={15} aria-hidden="true" /></span>
          </button>
          <h3>{entity.name}</h3>
          {charName !== undefined && charName !== entity.name && <p className="sidecard-caption">角色称呼：{charName || '未设置'}</p>}
        </div>

        {(persona || userName !== undefined) && <section className="sidecard-section" aria-label="当前用户人设">
          <h3>当前用户人设</h3>
          {persona ? <strong className="sidecard-persona-name">{persona.name || '未命名人设'}</strong> : <p className="sidecard-caption">未选择人设</p>}
          {userName !== undefined && userName !== persona?.name && <p className="sidecard-caption">用户称呼：{userName || '未设置'}</p>}
          {persona?.description.trim() && <SidecardText title={`${persona.name || '未命名人设'} · 用户人设`} text={persona.description} />}
        </section>}

        {lore.length > 0 && <section className="sidecard-section" aria-label="设定与资料">
          <h3>设定与资料</h3>
          {lore.map((item, index) => <details key={item.entryId} className="sidecard-disclosure" open={index === 0}>
            <summary><ChevronRight size={14} aria-hidden="true" /><span>{item.label}</span></summary>
            <div className="sidecard-disclosure-body">
              <SidecardText title={item.label} text={item.text}>
                <button type="button" className="text-button" aria-label={`在会话上下文中查看：${item.label}`} onClick={() => openContext(item.entryId)}>在上下文中查看<ArrowRight size={13} aria-hidden="true" /></button>
              </SidecardText>
            </div>
          </details>)}
        </section>}
        {!preview.ok && <div className="warning-box">
          <p>{preview.error}</p>
          <button type="button" className="text-button" onClick={() => openContext()}>查看会话上下文<ArrowRight size={13} aria-hidden="true" /></button>
        </div>}
      </div>
    </aside>
    {zoomOpen && <Dialog title={`${entity.name} · 立绘`} closeLabel="关闭立绘预览" closeOnBackdrop className="portrait-zoom-dialog" onClose={() => setZoomOpen(false)}>
      <div className="portrait-zoom-stage"><AssetImage id={portraitId} alt={`${entity.name}的立绘大图`} className="portrait-zoom-image" /></div>
    </Dialog>}
  </>
}
