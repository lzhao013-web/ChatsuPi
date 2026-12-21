import { useState } from 'react'
import type { ChatState, Entity, SessionChatState } from '@chatsupi/core/chat-contracts'
import { resolveReplyDisplayMode, type SessionSettings } from '@chatsupi/core/configuration'
import { visualAssets, visualKeys, visualLabels, type VisualLook } from '@chatsupi/core/visuals'
import { SettingsSection, SettingSelect } from '../components/ui/settings'
import { ImagePicker, imageUrl } from './Appearance'
import { applyVisualLook } from './appearance-styles'
import { AppearancePreview } from './EntityAppearanceEditor'
import { ReadingLayoutField, ReplyDisplayField } from './ReplyDisplayField'
import { LookFields, VisualAssetOptions } from './VisualLook'

function available(entity: Entity, values?: VisualLook): VisualLook {
  const look = { ...values }
  for (const key of ['portrait', 'background'] as const) {
    const ref = look[key]
    if (ref && !visualAssets(entity.imageLibrary ?? []).some(a => a.id === ref.$image)) delete look[key]
  }
  return look
}

function sessionLook(automatic: VisualLook | undefined, backgroundId?: string, overrides?: VisualLook): VisualLook {
  const look = overrides ? { ...automatic, ...overrides } : {
    background: automatic?.background, palette: automatic?.palette, effect: automatic?.effect, transition: automatic?.transition,
  }
  if (backgroundId) look.background = { $image: backgroundId }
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
  const look = sessionLook(state?.visuals?.look, session?.settings.sceneBackgroundId, local ? { ...temp, ...available(entity, session.settings.visualPins) } : undefined)
  return { look, temp, replace: (values: VisualLook) => set(Object.keys(values).length ? { revision: revision(), values } : undefined) }
}

export function PreviousBackground({ id }: { id: string | null }) {
  const [layer, set] = useState<{ id: string | null; previous?: string | null }>({ id })
  if (layer.id !== id) set({ id, previous: layer.id })
  return layer.previous !== undefined ? <div key={layer.previous} className="visual-remnant" style={layer.previous ? { backgroundImage: `url("${imageUrl(layer.previous)}")` } : { backgroundColor: 'var(--background)' }} aria-hidden="true" onAnimationEnd={() => set({ id })} /> : null
}

type VisualFieldsProps = {
  state: SessionChatState; settings: SessionSettings; temp: VisualLook; persistentOnly?: boolean; focusBackground?: boolean
  change: (settings: SessionSettings, temp: VisualLook) => void
}

export function SessionVisualFields({ state, settings, temp, change, persistentOnly, focusBackground }: VisualFieldsProps) {
  const { session, currentEntity: entity, visuals, global } = state
  const scene = session.scene
  const saved = settings.visualPins, fixed = available(entity, saved)
  const values = { ...temp, ...fixed }
  const direct = settings.sceneBackgroundId
  const look = sessionLook(visuals?.look, direct, scene ? undefined : values)
  const defaults = scene ? scene.options?.appearance : entity.appearance
  const appearance = applyVisualLook(defaults, look)
  const assets = visualAssets((scene ? scene.options?.imageLibrary : entity.imageLibrary) ?? [])
  const owner = scene ? '场景' : '实体'
  const upload = (id: string | null) => {
    const pins = { ...saved }, once = { ...temp }
    delete pins.background; delete once.background
    change({ ...settings, sceneBackgroundId: id ?? undefined, visualPins: Object.keys(pins).length ? pins : undefined }, once)
  }
  const pinned = new Set(visualKeys.filter(k => saved?.[k] !== undefined))
  const update = (next: VisualLook, keys = pinned, clearUpload = false) => {
    const pins: VisualLook = {}, once: VisualLook = {}
    for (const k of visualKeys) if (next[k] !== undefined) Object.assign(persistentOnly || keys.has(k) ? pins : once, { [k]: next[k] })
    change({ ...settings, ...(clearUpload && { sceneBackgroundId: undefined }), visualPins: Object.keys(pins).length ? pins : undefined }, once)
  }
  const pin = (key: keyof VisualLook) => persistentOnly ? null : <label className="check-label"><input type="checkbox" checked={pinned.has(key)} onChange={e => {
    const keys = new Set(pinned)
    if (e.target.checked) keys.add(key); else keys.delete(key)
    update(values, keys)
  }} />固定{visualLabels[key]}</label>
  const source = direct || fixed.background ? '本会话固定' : values.background ? '临时替换' : visuals?.winners.background ? '跟随联动' : `跟随${owner}`
  const extras: (keyof VisualLook)[] = []
  if (assets.length) extras.push('portrait')
  if (appearance?.portrait || values.motion) extras.push('motion')
  extras.push('effect', 'transition', 'palette')
  const overridden = Object.keys(values).length > 0
  return <>
    <SettingsSection>
      <div className="entity-visuals">
        <div className="entity-appearance-group">
          <div className="settings-rows">
            <ReadingLayoutField value={settings.readingLayout} change={readingLayout => change({ ...settings, readingLayout }, temp)}
              inherit={scene ? '默认（标准对话）' : `跟随实体（${entity.appearance?.readingLayout === 'continuous' ? '连续阅读' : '标准对话'}）`} />
            <ReplyDisplayField value={settings.replyDisplayMode} entityDefault={resolveReplyDisplayMode(entity.replyDisplayMode)}
              change={(replyDisplayMode: SessionSettings['replyDisplayMode']) => change({ ...settings, replyDisplayMode }, temp)} />
          </div>
          <div className="session-background">
            <ImagePicker focus={focusBackground} label="会话背景" shape="background" value={direct ?? null} change={upload} resetLabel={`恢复跟随${owner}`} preview={false} />
            {assets.length > 0 && <SettingSelect aria-label={scene ? '场景素材' : '会话背景'} value={direct ? assets.find(a => a.id === direct)?.id ?? '' : values.background?.$image ?? ''}
              onChange={event => {
                const id = event.target.value
                if (scene) upload(id || null)
                else update({ ...values, background: id ? { $image: id } : undefined }, pinned, true)
              }}>
              <option value="" disabled={!!direct}>{direct ? '改用已有素材…' : visuals?.winners.background ? `跟随联动 · ${visuals.winners.background}` : `跟随${owner}`}</option>
              <VisualAssetOptions assets={assets} />
            </SettingSelect>}
            {!direct && values.background && pin('background')}
          </div>
        </div>
        <figure className="entity-visual-proof">
          <figcaption className="palette-group-title"><strong>效果预览</strong><span>背景{source}</span></figcaption>
          <AppearancePreview value={{ avatar: null, cover: null, ...appearance, readingLayout: settings.readingLayout ?? appearance?.readingLayout }}
            globalAppearance={global.appearance} label="会话背景预览" look={look} />
          {scene && <p className="hint">配色、特效和过渡跟随场景。</p>}
        </figure>
      </div>
    </SettingsSection>
    {!scene && <SettingsSection title="画面效果" className="visual-overrides" action={(direct || overridden || saved) &&
      <button type="button" className="text-button" onClick={() => update({}, pinned, true)}>恢复自动背景与效果</button>}>
      <LookFields keys={extras} value={values} library={entity.imageLibrary ?? []} change={update} extra={key => values[key] === undefined
        ? visuals?.winners[key] && <p className="hint">联动 · {visuals.winners[key]}</p> : pin(key)} />
      {persistentOnly ? <p className="hint">修改只在这段会话中固定。打开会话后可以临时替换。</p>
        : overridden && <p className="hint">勾选「固定」只在本会话保留。未固定的效果在收到回复、切换版本、状态变化或离开时重置。</p>}
      {(values.portrait || values.motion) && (!entity.appearance?.portraitLayout || entity.appearance.portraitLayout.mode === 'sidecard') && <p className="hint">立绘只在实体侧卡显示。可在实体外观中改为常驻或背景融合。</p>}
      {visualKeys.some(k => saved?.[k] && !fixed[k]) && <p className="warning-box">固定的素材不可用，已回退。调整画面并保存后会清除失效项。</p>}
      {visuals?.issues.map((s, i) => <p key={i} className="hint">{s}</p>)}
    </SettingsSection>}
  </>
}
