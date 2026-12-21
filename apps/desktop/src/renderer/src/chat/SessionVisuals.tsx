import { useState } from 'react'
import type { ChatState, Entity, SessionChatState } from '@chatsupi/core/chat-contracts'
import type { SessionSettings } from '@chatsupi/core/configuration'
import { visualAssets, visualKeys, visualLabels, type VisualLook } from '@chatsupi/core/visuals'
import { AssetImage, ImagePicker, imageUrl } from './Appearance'
import { LookFields, LookSample, VisualAssetOptions } from './VisualLook'

function available(entity: Entity, values?: VisualLook): VisualLook {
  const look = { ...values }
  for (const key of ['portrait', 'background'] as const) {
    const ref = look[key]
    if (ref && !visualAssets(entity.imageLibrary ?? []).some(a => a.id === ref.$image)) delete look[key]
  }
  return look
}

function sceneLook(automatic: VisualLook | undefined, backgroundId?: string): VisualLook {
  return {
    background: backgroundId ? { $image: backgroundId } : automatic?.background,
    palette: automatic?.palette, effect: automatic?.effect, transition: automatic?.transition,
  }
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
  const look = local ? { ...state.visuals?.look, ...temp, ...available(entity, session.settings.visualPins) }
    : sceneLook(state?.visuals?.look, session?.settings.sceneBackgroundId)
  return { look, temp, replace: (values: VisualLook) => set(Object.keys(values).length ? { revision: revision(), values } : undefined) }
}

export function PreviousBackground({ id }: { id: string | null }) {
  const [layer, set] = useState<{ id: string | null; previous?: string | null }>({ id })
  if (layer.id !== id) set({ id, previous: layer.id })
  return layer.previous !== undefined ? <div key={layer.previous} className="visual-remnant" style={layer.previous ? { backgroundImage: `url("${imageUrl(layer.previous)}")` } : { backgroundColor: 'var(--background)' }} aria-hidden="true" onAnimationEnd={() => set({ id })} /> : null
}

const otherKeys = visualKeys.filter(k => k !== 'background')

type VisualFieldsProps = {
  state: SessionChatState; settings: SessionSettings; temp: VisualLook
  change: (settings: SessionSettings, temp: VisualLook) => void
}

function BackgroundThumbnail({ id }: { id?: string | null }) {
  return id ? <AssetImage id={id} zoomable className="h-8 w-14 rounded-md object-cover" alt="会话背景预览" /> : null
}

export function SessionVisualFields({ state, settings, temp, change }: VisualFieldsProps) {
  const { session, currentEntity: entity, visuals, global } = state
  if (session.scene) {
    const options = session.scene.options, assets = visualAssets(options?.imageLibrary ?? [])
    const background = settings.sceneBackgroundId
    const preview = sceneLook(visuals?.look, background).background?.$image ?? options?.appearance?.background ?? global.appearance?.background
    const select = (id: string | null) => change({ ...settings, sceneBackgroundId: id ?? undefined }, temp)
    return <div className="session-background">
      <ImagePicker label="会话背景" shape="background" value={background ?? null} change={select} resetLabel="恢复跟随场景"
        preview={<span className="flex items-center gap-2"><BackgroundThumbnail id={preview} /><span className="hint">{background ? '仅本会话' : '跟随场景'}</span></span>} />
      {!!assets.length && <label className="setting-row">场景素材<select value={assets.find(a => a.id === background)?.id ?? ''} onChange={e => select(e.target.value)}>
        <option value="" disabled>选择已有图片…</option>
        <VisualAssetOptions assets={assets} />
      </select></label>}
      {background && <p className="hint">本会话固定使用这张背景图，配色和特效仍跟随场景。</p>}
    </div>
  }

  const saved = settings.visualPins, fixed = available(entity, saved)
  const values = { ...temp, ...fixed }, look = { ...visuals?.look, ...values }
  const background = look.background?.$image ?? entity.appearance?.background ?? global.appearance?.background
  const assets = visualAssets(entity.imageLibrary ?? [])
  const pinned = new Set(visualKeys.filter(k => saved?.[k] !== undefined))
  const update = (next: VisualLook, keys = pinned) => {
    const pins: VisualLook = {}, once: VisualLook = {}
    for (const k of visualKeys) if (next[k] !== undefined) Object.assign(keys.has(k) ? pins : once, { [k]: next[k] })
    change({ ...settings, visualPins: Object.keys(pins).length ? pins : undefined }, once)
  }
  const pin = (key: keyof VisualLook) => <label className="check-label"><input type="checkbox" checked={pinned.has(key)} onChange={e => {
    const keys = new Set(pinned)
    if (e.target.checked) keys.add(key); else keys.delete(key)
    update(values, keys)
  }} />固定{visualLabels[key]}</label>
  return <>
    <div>
      <div className="setting-row">
        <div className="flex flex-wrap items-center gap-2 text-sm">会话背景<BackgroundThumbnail id={background} /></div>
        <select className="settings-choice" aria-label="会话背景" value={values.background?.$image ?? ''} disabled={!assets.length}
          onChange={e => update({ ...values, background: e.target.value ? { $image: e.target.value } : undefined })}>
          <option value="">{visuals?.winners.background ? `跟随联动 · ${visuals.winners.background}` : '跟随实体'}</option>
          <VisualAssetOptions assets={assets} />
        </select>
      </div>
      {!assets.length && <p className="hint">可在「实体设置 → 外观 → 图片素材」添加图片并开启「视觉展示」。</p>}
      {values.background && <div className="flex flex-wrap items-center gap-2">{pin('background')}
        <span className="hint">{fixed.background ? '仅在本会话固定，优先于视觉联动。' : '收到新回复、切换版本、状态变化或离开会话后恢复自动。'}</span>
      </div>}
      {visualKeys.some(k => saved?.[k] && !fixed[k]) && <p className="warning-box">固定的素材不可用，已回退。调整画面并保存后会清除失效项。</p>}
    </div>
    <details className="settings-disclosure settings-fold">
      <summary>其他画面设置<small>立绘、配色、特效和过渡</small></summary>
      <div className="visual-overrides">
        <LookSample look={look} appearance={{ avatar: null, cover: null, ...entity.appearance, background }} />
        <LookFields keys={otherKeys} value={values} library={entity.imageLibrary ?? []} change={update} extra={key => values[key] === undefined
          ? <p className="hint">{visuals?.winners[key] ? `联动 · ${visuals.winners[key]}` : '默认'}</p> : pin(key)} />
        <p className="hint">勾选固定后仅对当前会话生效，未固定的项目只临时替换。选择「不指定」恢复自动。</p>
        {(values.portrait || values.motion) && (!entity.appearance?.portraitLayout || entity.appearance.portraitLayout.mode === 'sidecard') && <p className="hint">当前立绘仅在实体侧卡显示。可到实体外观中改为常驻或背景融合。</p>}
        {visuals?.issues.map((s, i) => <p key={i} className="hint">{s}</p>)}
        <button className="text-button justify-self-start" type="button" onClick={() => update({})}>全部恢复自动</button>
      </div>
    </details>
  </>
}
