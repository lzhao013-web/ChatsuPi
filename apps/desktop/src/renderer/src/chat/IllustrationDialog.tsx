import { useEffect, useState } from 'react'
import type { ChatState, Entity, ModuleInstance, Session } from '@chatsupi/core/chat-contracts'
import { moduleOwner, type EntityTarget, type SceneTarget, type SettingsTarget } from './settings-targets'
import { drawingFields, drawingLimits, resolvePixels, illustrationConfig, hasFrame, resolveDrawingOptions, type DrawingFrame, imageServices, promptText, selectedPreset, sceneDraftHasText, sceneDraftSystemPrompt, type DrawingParams, type ImageTarget, type Illustration, type SceneDraft, type SceneDraftSources } from '@chatsupi/core/illustration'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Button } from '../components/ui/button'
import { AssetImage } from './Appearance'
import { ActivityFold } from './ActivityToggle'
import { ModelOptions } from './ModelOptions'
import { DrawingFrameSelect, DrawingFrameDetails } from './DrawingFrameFields'
import { DrawingOptions } from './DrawingOptions'
import { DrawingReferences } from './DrawingReferences'
import { SceneDraftContext } from './SceneDraftContext'

export function activeDrawing(entity: Entity, session: Session) {
  return entity.instances.find(i => i.moduleId === 'illustration' && session.context.includedInstances.includes(i.instanceId) && (session.context.instanceStates[i.instanceId] ?? i.enabled))
}
export function pictureTitle(picture: Illustration, nested: boolean) {
  const source = picture.source === 'user' ? '手动绘图' : '角色绘图'
  return nested ? `${source}参数` : `${source} · ${picture.model}`
}
export function PictureDetails({ picture, onAttach, nested = false, direct = false }: { picture: Illustration; onAttach: () => void; nested?: boolean; direct?: boolean }) {
  const params = Object.entries(picture.params ?? {}).map(([k, v]) => `${k}：${v}`).join(' · ')
  return <ActivityFold direct={direct} variant={nested ? 'step' : 'activity'} summary={<span>{pictureTitle(picture, nested)}</span>}>
    <div className="picture-details">
      <p className="picture-details-meta">{nested && `${picture.model} · `}{picture.service}{picture.ratio && ` · ${picture.ratio}`}{picture.tier && ` · 请求 ${picture.tier}`}{picture.size && ` · 请求 ${picture.size.width} × ${picture.size.height}`}
        {picture.originalSize && ` · 原图 ${picture.originalSize.width} × ${picture.originalSize.height}`}
        {params && <span className="block break-all">{params}</span>}
      </p>
      <div className="picture-details-block">
        <h5>提示词</h5>
        <div className="picture-details-prompt tool-data-surface">{picture.prompt}</div>
      </div>
      {picture.negative && <div className="picture-details-block">
        <h5>负面提示词</h5>
        <p className="picture-details-text">{picture.negative}</p>
      </div>}
      {picture.references.length > 0 && <div className="picture-details-block">
        <h5>参考图</h5>
        <div className="picture-details-refs" data-image-gallery>{picture.references.map((id, i) => <AssetImage zoomable key={i} id={id} alt={`参考图 ${i + 1}`} className="picture-details-ref" />)}</div>
      </div>}
      <div className="picture-details-actions">
        <Button type="button" variant="secondary" size="sm" onClick={onAttach}>附到对话…</Button>
      </div>
    </div>
  </ActivityFold>
}
function parseCanvas(text: string) {
  const value = text.trim()
  const pixels = /^(\d+)\s*[xX×*]\s*(\d+)$/.exec(value)
  try {
    const size = pixels ? resolvePixels({ width: Number(pixels[1]), height: Number(pixels[2]) })
      : resolvePixels({ ratio: value ? value.replace(/\s*[:：]\s*/, ':') : undefined })
    return { size, error: '' }
  } catch (cause) { return { size: undefined, error: (cause as Error).message } }
}

type IllustrationProps = {
  source?: EntityTarget | SceneTarget; openSettings: (target: SettingsTarget) => void
  state: ChatState; entity: Entity; instance: ModuleInstance; messageId: string; close: () => void
}

export function IllustrationDialog({ state, entity, instance, messageId, close, source, openSettings }: IllustrationProps) {
  const owner = moduleOwner(source)
  const [setup] = useState(() => {
    const parsed = illustrationConfig.safeParse(instance.config)
    const descriptor = state.modules.find(m => m.moduleId === instance.moduleId)
    if (!parsed.success || descriptor?.configVersion !== instance.configVersion) return { issue: '对话插画模块的配置无效，请检查模块设置。' }
    try {
      const preset = selectedPreset(parsed.data, state.global.imagePresets ?? [])
      return { config: parsed.data, preset, limits: drawingLimits(preset) }
    } catch (cause) { return { issue: (cause as Error).message } }
  })
  if (!setup.preset) return <Dialog title="画一张" onClose={close}>
    <p role="alert" className="error-box">{setup.issue}</p>
    <div className="settings-inline-actions mt-2">
      {source && <Button onClick={() => openSettings(source)}>配置{owner}模块</Button>}
      <Button variant="secondary" onClick={() => openSettings({ kind: 'global', initialPage: 'module:illustration', createDrawingPreset: !state.global.imagePresets?.length })}>
        {state.global.imagePresets?.length ? '管理绘图预设' : '新建绘图预设'}
      </Button>
    </div>
  </Dialog>
  return <DrawingEditor {...{ state, entity, instance, messageId, close, owner }} config={setup.config} preset={setup.preset} initialLimits={setup.limits} />
}

function DrawingEditor({ state, entity, instance, messageId, close, owner, config, preset, initialLimits }: Omit<IllustrationProps, 'source' | 'openSettings'> & {
  owner: string; config: ReturnType<typeof illustrationConfig.parse>; preset: ReturnType<typeof selectedPreset>; initialLimits: ReturnType<typeof drawingLimits>
}) {
  const [references, setReferences] = useState<SceneDraft['references']>([])
  const [target] = useState<ImageTarget>(() => ({ messageId, sessionId: state.session!.id, version: state.session!.version, instanceId: instance.instanceId, entityRevision: entity.revision, globalRevision: state.global.revision }))
  const [draftModelOverride, setDraftModelOverride] = useState('')
  const defaultDraftModel = state.global.models.find(p => p.id === (preset?.draftModelProfileId ?? state.session!.settings.modelProfileId))
  const draftModel = draftModelOverride ? state.global.models.find(p => p.id === draftModelOverride) : defaultDraftModel
  const draftConnection = state.global.connections.find(c => c.id === draftModel?.connectionId)
  const [draftSources, setDraftSources] = useState<SceneDraftSources | null>(null)
  const [draftSourceError, setDraftSourceError] = useState('')
  const [earlierIds, setEarlierIds] = useState<string[]>([])
  const [material, setMaterial] = useState('')
  useEffect(() => {
    let active = true
    void window.drawing.draftSources(target).then(sources => {
      if (active) setDraftSources(sources)
    }, (cause: unknown) => {
      if (active) setDraftSourceError(cause instanceof Error ? cause.message : '无法读取拟写上下文')
    })
    return () => { active = false }
  }, [target])
  const [frame, setFrame] = useState<DrawingFrame>({})
  const limits = references.length && preset.service !== 'comfy' && preset.capabilities?.followInput ? drawingLimits(preset, references.length) : initialLimits
  const [params, setParams] = useState<DrawingParams>({})
  const [canvasText, setCanvasText] = useState('')
  const canvas = limits?.flexibleSize ? parseCanvas(canvasText) : null
  const [permanent, setPermanent] = useState(config.permanent), [extras, setExtras] = useState(config.extras), [chosen, choose] = useState<number[]>([])
  const [hint, setHint] = useState(''), [scene, setScene] = useState(''), [negative, setNegative] = useState('')
  const [sendReferenceImages, setSendReferenceImages] = useState(false)
  const [original, setOriginal] = useState('')
  const undoDraft = () => { setScene(original); setOriginal('') }
  const changeReferences = (next: SceneDraft['references']) => {
    setReferences(next); setSendReferenceImages(false)
  }
  const [busy, setBusy] = useState<'draft' | 'submit' | ''>(''), [error, setError] = useState('')
  const { discard, confirmDialog } = useConfirm()
  const dirty = !!Object.keys(params).length || !!canvasText || hasFrame(frame) || permanent !== config.permanent || extras.some((text, index) => text !== config.extras[index])
    || !!(hint || scene || negative || chosen.length || draftModelOverride || earlierIds.length || material || references.length)
  const cancel = async () => {
    if (!busy && (!dirty || await discard('关闭后不会保留本次绘图的描述、参数或参考图选择。'))) close()
  }
  const draft: SceneDraft | null = draftSources && {
    target: draftSources.target,
    context: [...draftSources.earlier.filter(({ id }) => earlierIds.includes(id)).map(({ role, content }) => ({ role, content })), ...draftSources.recent],
    material, hint, references, sendReferenceImages,
  }
  const canDraft = !!draftModel && draft !== null && sceneDraftHasText(draft)
  const draftSummary = draft && [draft.target && '目标消息', draft.context.length > 0 && `${draft.context.length} 条前文`,
    (hint.trim() || material.trim()) && '补充内容', references.length > 0 && (sendReferenceImages ? '参考图名称和图片预览' : '参考图名称（不含图片）')].filter(Boolean).join('、')
  const options = { ...(canvas ? { size: canvas.size } : frame), negative, ...(Object.keys(params).length && { params }) }
  let invalid = ''
  let effective: ReturnType<typeof resolveDrawingOptions> | undefined
  if (!canvas?.error) try { effective = resolveDrawingOptions(preset, options, references.length, 'manual') } catch (e) { invalid = (e as Error).message }
  const canDraw = !canvas?.error && !invalid && (scene.trim() || canDraft)
  const previewDraft = async () => {
    if (!draft || !canDraft) return
    setError(''); setBusy('draft')
    try {
      const text = await window.drawing.draft(target, draft, draftModelOverride || undefined)
      if (scene.trim() && scene !== text && !original) setOriginal(scene)
      setScene(text)
    } catch (cause) { setError((cause as Error).message) } finally { setBusy('') }
  }
  const generate = async () => {
    const additions = chosen.map(i => extras[i])
    setError(''); setBusy('submit')
    try {
      if (scene.trim()) {
        await window.drawing.draw(target, { ...options, prompt: promptText(permanent, additions, scene), references: references.map(({ id }) => id) })
      } else if (draft && canDraft) {
        await window.drawing.draw(target, { ...options, prefix: promptText(permanent, additions, ''), draft, modelProfileId: draftModelOverride || undefined })
      } else return
      close()
    } catch (cause) { setError((cause as Error).message) } finally { setBusy('') }
  }
  const destination = preset.service === 'comfy' || preset.service === 'webui' ? `127.0.0.1:${preset.port}`
    : preset.service === 'compatible' ? preset.baseUrl : imageServices[preset.service]
  const model = preset.service === 'comfy' ? '工作流模型' : preset.model || '当前 Checkpoint'
  const output = effective?.frame
  const dimensions = output?.size ? `${output.size.width} × ${output.size.height}` : output?.tier || output?.ratio || '默认画幅'
  const fields = effective ? drawingFields(preset, references.length) : []
  const paramSummary = Object.entries(effective?.params ?? {}).map(([key, value]) => {
    const layer = Object.hasOwn(params, key) ? '本次' : Object.hasOwn(config.params ?? {}, key) ? owner : '预设'
    return `${fields.find(f => f.key === key)?.label ?? key}：${value}（${layer}）`
  })
  const frameProps = { layer: '本次' as const, preset, limits, value: frame, set: setFrame }
  return <><Dialog title="画一张" onClose={() => void cancel()} footer={<>
    {(error || invalid) && <p role="alert" className="error-box">{error || invalid}</p>}
    <div className="app-dialog-actions">
      {busy ? <>
        <span role="status">{busy === 'draft' ? '正在根据上下文拟写…' : '正在提交…'}</span>
        {busy === 'draft' && <Button variant="secondary" onClick={() => void window.drawing.cancelDraft(target.sessionId)}>停止拟写</Button>}
      </> : <>
        <Button variant="secondary" onClick={() => void cancel()}>取消</Button>
        <Button disabled={!canDraw} onClick={() => void generate()}>{scene.trim() ? '生成插画' : '拟写并生成'}</Button>
      </>}
    </div>
  </>}>
    <fieldset disabled={!!busy} className="grid gap-2 min-w-0">
    <div className="hint break-all">
      <p>{[preset.name, imageServices[preset.service], destination].filter((v, i, a) => a.indexOf(v) === i).join(' · ')}</p>
      <p>{model}（{config.model ? `${owner}覆盖` : '预设'}）{effective && ` · ${dimensions}（${hasFrame(options) ? '本次覆盖' : hasFrame(config) ? `${owner}覆盖` : '预设'}）`}</p>
      {!!paramSummary.length && <details><summary>生效参数 · {paramSummary.length} 项</summary>{paramSummary.map(item => <p key={item}>{item}</p>)}</details>}
    </div>
    <label>画面描述<textarea value={scene} onChange={e => { setScene(e.target.value); setOriginal('') }} placeholder="留空时根据当前对话拟写" onKeyDown={e => {
      if (original && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.nativeEvent.isComposing && e.key.toLowerCase() === 'z') {
        e.preventDefault(); undoDraft()
      }
    }} /></label>
    <div className="settings-inline-actions">
      <Button variant="secondary" disabled={!canDraft} onClick={() => void previewDraft()}>{scene.trim() ? '重新拟写' : '根据上下文拟写'}</Button>
      {original && <Button variant="quiet" onClick={undoDraft}>撤回拟写</Button>}
    </div>
    {draftSourceError && <p role="alert" className="error-box">{draftSourceError}</p>}
    {!draftModel && <p role="alert" className="warning-box">拟写模型不可用。请手写描述，或在拟写设置中更换模型。</p>}
    {draft && draftModel && !canDraft && <p className="hint">没有可用的拟写素材。请手写描述，或在拟写设置中补充素材。</p>}
    {canDraft && <p className="hint">{scene.trim() ? '仅重新拟写时' : '拟写时'}向「{draftModel.name}」发送{draftSummary}。</p>}
    {canvas && <div>
      <label>本次尺寸<input value={canvasText} onChange={e => setCanvasText(e.target.value)} placeholder="例如 16:9 或 2048 × 1536" aria-invalid={!!canvas.error} aria-describedby="drawing-size-hint" /></label>
      <p id="drawing-size-hint" className={canvas.error ? 'error-box' : 'hint'}>{canvas.error || (canvas.size || preset.size ? `将使用 ${(canvas.size ?? preset.size)?.width} × ${(canvas.size ?? preset.size)?.height} 像素。` : '留空沿用预设或工作流尺寸。')} 可填宽高比，或填写宽和高（32–8192 像素，均为 32 的倍数，总计不超过 3200 万像素）。</p>
    </div>}
    {!canvas && <><DrawingFrameSelect {...frameProps} /><DrawingFrameDetails {...frameProps} params={params} setParams={setParams} references={references.length} /></>}
    {limits.maxRefs > 0 && <DrawingReferences state={state} entity={entity} limits={limits} selected={references} change={changeReferences} />}
    <details className="settings-disclosure"><summary>拟写设置与上下文</summary>
      <div className="grid gap-3 mt-2">
        <label>本次补充（仅用于拟写）<textarea value={hint} onChange={e => setHint(e.target.value)} placeholder="例如：从车窗里往外看，保留雨夜的灯光" /></label>
        <label>本次画面描述模型<select value={draftModelOverride} onChange={e => { setDraftModelOverride(e.target.value); setSendReferenceImages(false) }}><option value="">{preset.draftModelProfileId ? '跟随绘图预设' : '跟随会话'} · {defaultDraftModel?.name ?? '未选择模型'}</option><ModelOptions config={state.global} /></select></label>
        {references.length > 0 && <>
          <label className="check-label"><input type="checkbox" checked={sendReferenceImages} onChange={e => setSendReferenceImages(e.target.checked)} />同时发送图片给拟写模型</label>
          <p className="hint">开启后，即使在本地出图，云端拟写模型也会收到缩略图。更换模型或参考图后需重新勾选。</p>
        </>}
        {draft && draftSources && <SceneDraftContext draft={draft} sources={draftSources} earlierIds={earlierIds} chooseEarlier={setEarlierIds} changeMaterial={setMaterial}
          systemPrompt={sceneDraftSystemPrompt(preset.draftPrompt)} destination={[draftConnection?.name, draftModel?.name, draftModel?.modelId].filter(Boolean).join(' · ')} />}
      </div>
    </details>
    <details className="settings-disclosure"><summary>常驻提示词与附加词{chosen.length ? ` · 已选 ${chosen.length} 项` : ''}</summary><div className="grid gap-2 mt-2"><label>常驻提示词 · 仅修改本次<textarea value={permanent} onChange={e => setPermanent(e.target.value)} /></label>
    {extras.map((text,i) => <div key={i} className="grid gap-2"><label className="check-label"><input type="checkbox" checked={chosen.includes(i)} onChange={e => choose(e.target.checked ? [...chosen,i] : chosen.filter(v => v !== i))} />附加词 {i+1}</label><input aria-label={`本次附加词 ${i+1}`} value={text} onChange={e => setExtras(extras.map((v,j) => i === j ? e.target.value : v))} /></div>)}
    </div></details>
    {limits.negative && <label>负面提示词<textarea value={negative} onChange={e => setNegative(e.target.value)} /></label>}
    <DrawingOptions preset={preset} manual values={params} set={setParams} references={references.length} />
    </fieldset></Dialog>{confirmDialog}</>
}
