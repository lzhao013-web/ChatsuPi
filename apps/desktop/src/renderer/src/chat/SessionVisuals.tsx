import { useState } from 'react'
import type { ChatCommand, ChatState, Entity, SessionChatState } from '@chatsupi/core/chat-contracts'
import { visualAssets, visualKeys, visualLabels, type VisualLook } from '@chatsupi/core/visuals'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { imageUrl } from './Appearance'
import { LookFields, LookSample } from './VisualLook'

function available(entity: Entity, values?: VisualLook): VisualLook {
  const look = { ...values }
  for (const key of ['portrait', 'background'] as const) {
    const ref = look[key]
    if (ref && !visualAssets(entity.imageLibrary ?? []).some(a => a.id === ref.$image)) delete look[key]
  }
  return look
}

export function useSessionVisuals(state?: ChatState | null) {
  const session = state?.session, entity = state?.currentEntity
  const [temporary, set] = useState<{ revision: string; values: VisualLook }>()
  const revision = () => {
    const latest = session?.messages.findLast(m => m.author === 'model' && m.status === 'complete')
    return JSON.stringify([session?.id, latest?.id, latest?.runId, state?.statusPanels?.map(p => [p.instanceId, p.values]), state?.visuals?.look])
  }
  const local = session && !session.scene && entity
  const active = local && temporary && temporary.revision === revision()
  if (temporary && !active) set(undefined)
  const temp = active ? available(entity, temporary.values) : {}
  const look: VisualLook = local ? { ...state?.visuals?.look, ...temp, ...available(entity, session.settings.visualPins) } : {
    background: state?.visuals?.look.background, palette: state?.visuals?.look.palette,
    effect: state?.visuals?.look.effect, transition: state?.visuals?.look.transition,
  }
  return { look, temp, replace: (values: VisualLook) => set(Object.keys(values).length ? { revision: revision(), values } : undefined) }
}

export function PreviousBackground({ id }: { id: string | null }) {
  const [layer, set] = useState<{ id: string | null; previous?: string | null }>({ id })
  if (layer.id !== id) set({ id, previous: layer.id })
  return layer.previous !== undefined ? <div key={layer.previous} className="visual-remnant" style={layer.previous ? { backgroundImage: `url("${imageUrl(layer.previous)}")` } : { backgroundColor: 'var(--background)' }} aria-hidden="true" onAnimationEnd={() => set({ id })} /> : null
}

export function SessionVisuals({ state, temp, replace, save, close }: {
  state: SessionChatState; temp: VisualLook; replace: (next: VisualLook) => void; save: (c: ChatCommand) => Promise<void>; close: () => void
}) {
  const { currentEntity: entity, session, visuals } = state
  const saved = session.settings.visualPins
  const fixed = available(entity, saved)
  const [values, change] = useState<VisualLook>(() => ({ ...temp, ...fixed }))
  const [pinned, pin] = useState(() => new Set(visualKeys.filter(k => saved?.[k] !== undefined)))
  const [busy, setBusy] = useState(false), [error, fail] = useState('')
  const apply = async () => {
    setBusy(true)
    try {
      const pins: VisualLook = {}, once: VisualLook = {}
      for (const k of visualKeys) if (values[k] !== undefined) Object.assign(pinned.has(k) ? pins : once, { [k]: values[k] })
      if (JSON.stringify(pins) !== JSON.stringify(saved ?? {})) {
        const settings = { ...session.settings }
        if (Object.keys(pins).length) settings.visualPins = pins
        else delete settings.visualPins
        await save({ type: 'session.settings', sessionId: session.id, version: session.version, settings })
      }
      replace(once); close()
    } catch (e) { fail(e instanceof Error ? e.message : '应用失败'); setBusy(false) }
  }
  return <Dialog title="会话画面" onClose={() => { if (!busy) close() }} footer={<div className="app-dialog-actions">
    <Button type="button" variant="secondary" disabled={busy} onClick={close}>取消</Button>
    <Button type="button" disabled={busy} onClick={() => void apply()}>应用画面</Button>
  </div>}>
    <div className="visual-overrides">
      <LookSample look={{ ...visuals?.look, ...values }} appearance={entity.appearance} />
      <p className="hint">临时替换在采用下一条回复、切换版本、状态变化或离开会话后解除。勾选固定则保存在此会话中，清空该项恢复自动。</p>
      <LookFields value={values} library={entity.imageLibrary ?? []} change={change} extra={k => values[k] === undefined
        ? <p className="hint">{visuals?.winners[k] ? `联动 · ${visuals.winners[k]}` : '默认'}</p>
        : <label className="check-label"><input type="checkbox" checked={pinned.has(k)} onChange={e => {
          const next = new Set(pinned); if (e.target.checked) next.add(k); else next.delete(k); pin(next)
        }} />固定{visualLabels[k]}</label>} />
      {(values.portrait || values.motion) && (!entity.appearance?.portraitLayout || entity.appearance.portraitLayout.mode === 'sidecard') && <p className="hint">当前立绘仅在实体侧卡显示。可到实体外观中改为常驻或背景融合。</p>}
      {visualKeys.some(k => saved?.[k] && !fixed[k]) && <p className="warning-box">固定的素材不可用，已回退。应用后会清除失效的固定项。</p>}
      {visuals?.issues.map((s, i) => <p key={i} className="hint">{s}</p>)}
      <button className="text-button justify-self-start" type="button" onClick={() => { change({}); pin(new Set()) }}>全部恢复自动</button>
      {error && <p role="alert" className="error-box">{error}</p>}
    </div>
  </Dialog>
}
