import { useEffect, useState } from 'react'
import type { ChatState, Entity, ModuleInstance, Session } from '@chatsupi/core/chat-contracts'
import { drawingLimits, resolvePixels, referenceRange, illustrationConfig, hasFrame, resolveDrawingOptions, type DrawingFrame, imageSources, imageServices, manualPrompt, promptText, selectedPreset, sceneDraftRecentCount, sceneDraftHasText, sceneDraftSystemPrompt, type DrawingParams, type ImageLibrary, type ImageTarget, type Illustration, type SceneDraft, type SceneDraftSources } from '@chatsupi/core/illustration'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Button } from '../components/ui/button'
import { AssetImage } from './Appearance'
import { ActivityFold } from './ActivityToggle'
import { ModelOptions } from './ModelOptions'
import { DrawingFrameSelect, DrawingFrameDetails } from './DrawingFrameFields'
import { DrawingOptions } from './DrawingOptions'
import { ReferenceUpload } from './IllustrationFields'
import { SceneDraftContext } from './SceneDraftContext'

export function activeDrawing(entity: Entity, session: Session) {
  return entity.instances.find(i => i.moduleId === 'illustration' && session.context.includedInstances.includes(i.instanceId) && (session.context.instanceStates[i.instanceId] ?? i.enabled))
}
export function PictureDetails({ picture, onAttach }: { picture: Illustration; onAttach: () => void }) {
  const title = `${picture.source === 'user' ? '手动绘图' : '角色绘图'} · ${picture.model}`
  const params = Object.entries(picture.params ?? {}).map(([k, v]) => `${k}：${v}`).join(' · ')
  return <ActivityFold summary={<span>{title}</span>}>
    <div className="picture-details">
      <p className="picture-details-meta">{picture.service}{picture.ratio && ` · ${picture.ratio}`}{picture.tier && ` · 请求 ${picture.tier}`}{picture.size && ` · 请求 ${picture.size.width} × ${picture.size.height}`}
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
function parseCanvas(text: string, defaultRatio?: string) {
  const value = text.trim()
  const pixels = /^(\d+)\s*[xX×*]\s*(\d+)$/.exec(value)
  try {
    const size = pixels ? resolvePixels({ width: Number(pixels[1]), height: Number(pixels[2]) })
      : resolvePixels({ ratio: value ? value.replace(/\s*[:：]\s*/, ':') : defaultRatio })
    return { size, error: '' }
  } catch (cause) { return { size: undefined, error: (cause as Error).message } }
}

export function IllustrationDialog({ state, entity, instance, messageId, close }: { state: ChatState; entity: Entity; instance: ModuleInstance; messageId: string; close: () => void }) {
  const [config] = useState(() => illustrationConfig.parse(instance.config))
  const [{ sources, selectedRefs }, setReferenceState] = useState<{ sources: ImageLibrary; selectedRefs: number[] }>(() => ({
    sources: imageSources(entity.imageLibrary ?? [], entity.appearance), selectedRefs: [],
  }))
  const [target] = useState<ImageTarget>(() => ({ messageId, sessionId: state.session!.id, version: state.session!.version, instanceId: instance.instanceId, entityRevision: entity.revision, globalRevision: state.global.revision }))
  const [{ preset, limits: initialLimits, issue }] = useState(() => {
    try { const preset = selectedPreset(config, state.global.imagePresets ?? []); return { preset, limits: drawingLimits(preset), issue: '' } }
    catch (cause) { return { preset: null, limits: null, issue: (cause as Error).message } }
  })
  const [draftModelOverride, setDraftModelOverride] = useState('')
  const defaultDraftModel = state.global.models.find(p => p.id === (preset?.draftModelProfileId ?? state.session!.settings.modelProfileId))
  const draftModel = draftModelOverride ? state.global.models.find(p => p.id === draftModelOverride) : defaultDraftModel
  const draftConnection = state.global.connections.find(c => c.id === draftModel?.connectionId)
  const [draftSources, setDraftSources] = useState<SceneDraftSources | null>(null)
  const [draftSourceError, setDraftSourceError] = useState('')
  const [earlierIds, setEarlierIds] = useState<string[]>([])
  const [material, setMaterial] = useState('')
  useEffect(() => {
    if (!preset) return
    let active = true
    void window.drawing.draftSources(target).then(sources => {
      if (active) setDraftSources(sources)
    }, (cause: unknown) => {
      if (active) setDraftSourceError(cause instanceof Error ? cause.message : '无法读取拟写上下文')
    })
    return () => { active = false }
  }, [preset, target])
  const [frame, setFrame] = useState<DrawingFrame>({})
  const limits = preset && selectedRefs.length && preset.service !== 'comfy' && preset.capabilities?.followInput ? drawingLimits(preset, selectedRefs.length) : initialLimits
  const [params, setParams] = useState<DrawingParams>({})
  const [canvasText, setCanvasText] = useState('')
  const canvas = limits?.flexibleSize ? parseCanvas(canvasText, preset?.ratio) : null
  const props = preset && limits && { layer: '本次' as const, preset, limits, value: frame, set: setFrame }
  const [permanent, setPermanent] = useState(config.permanent), [extras, setExtras] = useState(config.extras), [chosen, choose] = useState<number[]>([])
  const [hint, setHint] = useState(''), [scene, setScene] = useState(''), [negative, setNegative] = useState('')
  const [sendReferenceImages, setSendReferenceImages] = useState(false)
  const references = selectedRefs.map(index => sources[index])
  const changeReferences = (indices: number[]) => {
    setReferenceState(current => ({ ...current, selectedRefs: indices }))
    if (!indices.length) setSendReferenceImages(false)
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
  const canDraft = draft !== null && sceneDraftHasText(draft)
  const options = { ...(canvas ? { size: canvas.size } : frame), negative, ...(Object.keys(params).length && { params }) }
  let invalid = ''
  if (preset && !canvas?.error) try { resolveDrawingOptions(preset, options, references.length, 'manual') } catch (e) { invalid = (e as Error).message }
  const canDraw = !!preset && !canvas?.error && !invalid && (scene.trim() || canDraft)
  const previewDraft = async () => {
    if (!draft || !canDraft) return
    setError(''); setBusy('draft')
    try { setScene(await window.drawing.draft(target, draft, draftModelOverride || undefined)) }
    catch (cause) { setError((cause as Error).message) } finally { setBusy('') }
  }
  const generate = async () => {
    const prefix = promptText(permanent, chosen.map(i => extras[i]), '')
    setError(''); setBusy('submit')
    try {
      if (scene.trim()) {
        await window.drawing.draw(target, { ...options, prompt: manualPrompt(prefix, scene, hint), references: references.map(({ id }) => id) })
      } else if (draft && canDraft) {
        await window.drawing.draw(target, { ...options, prefix, draft, modelProfileId: draftModelOverride || undefined })
      } else return
      close()
    } catch (cause) { setError((cause as Error).message) } finally { setBusy('') }
  }
  return <><Dialog title="画一张" onClose={() => void cancel()} footer={<>
    {(error || invalid) && <p role="alert" className="error-box">{error || invalid}</p>}
    <div className="app-dialog-actions">
      {busy ? <>
        <span role="status">{busy === 'draft' ? '正在根据上下文拟写…' : '正在提交…'}</span>
        {busy === 'draft' && <Button variant="secondary" onClick={() => void window.drawing.cancelDraft(target.sessionId)}>停止拟写</Button>}
      </> : <>
        <Button variant="secondary" onClick={() => void cancel()}>取消</Button>
        <Button disabled={!canDraw} onClick={() => void generate()}>生成插画</Button>
      </>}
    </div>
  </>}>
    <fieldset disabled={!!busy} className="grid gap-3"><p className={preset ? 'hint' : 'error-box'}>{preset ? `${imageServices[preset.service]} · ${preset.name} · ${preset.service === 'comfy' || preset.service === 'webui' ? `127.0.0.1:${preset.port}` : preset.service === 'compatible' ? `${preset.baseUrl} · ${preset.model}` : preset.model}` : issue}</p>
    {canvas && <div>
      <label>本次尺寸<input value={canvasText} onChange={e => setCanvasText(e.target.value)} placeholder="例如 16:9 或 2048 × 1536" aria-invalid={!!canvas.error} aria-describedby="drawing-size-hint" /></label>
      <p id="drawing-size-hint" className={canvas.error ? 'error-box' : 'hint'}>{canvas.error || (canvas.size || preset?.size ? `将使用 ${(canvas.size ?? preset?.size)?.width} × ${(canvas.size ?? preset?.size)?.height} 像素。` : '留空沿用预设或工作流尺寸。')} 可填宽高比，或填写宽和高（32–8192 像素，均为 32 的倍数，总计不超过 3200 万像素）。</p>
    </div>}
    {props && !canvas && <><DrawingFrameSelect {...props} /><DrawingFrameDetails {...props} params={params} setParams={setParams} references={references.length} /></>}
    {preset && <DrawingOptions preset={preset} manual values={params} set={setParams} references={references.length} />}
    <label>本次补充<textarea value={hint} onChange={e => setHint(e.target.value)} placeholder="例如：从车窗里往外看，保留雨夜的灯光" /></label>
    <label>本次画面描述模型<select value={draftModelOverride} onChange={e => { setDraftModelOverride(e.target.value); setSendReferenceImages(false) }}><option value="">{preset?.draftModelProfileId ? '跟随绘图预设' : '跟随会话'} · {defaultDraftModel?.name}</option><ModelOptions config={state.global} /></select></label>
    <p className="hint">拟写默认发送目标消息、之前最多 {sceneDraftRecentCount} 条有效对话、本次补充和已选参考图的编号及名称。不默认发送图片。</p>
    {preset && (draft && draftSources ? <SceneDraftContext draft={draft} sources={draftSources} earlierIds={earlierIds} chooseEarlier={setEarlierIds} changeMaterial={setMaterial}
      systemPrompt={sceneDraftSystemPrompt(preset.draftPrompt)} destination={[draftConnection?.name, draftModel?.name, draftModel?.modelId].filter(Boolean).join(' · ')} /> : <p className={draftSourceError ? 'error-box' : 'hint'}>{draftSourceError || '正在读取拟写上下文…'}</p>)}
    {draft && !canDraft && <p className="hint">没有可用的拟写素材。请补充文字、发送选中的图片，或手写画面描述。</p>}
    <label>画面描述<textarea value={scene} onChange={e => setScene(e.target.value)} placeholder="留空时根据当前场景拟写" /></label>
    <Button type="button" variant="secondary" className="justify-self-start" disabled={!canDraft} onClick={() => void previewDraft()}>根据上下文拟写，生成前编辑</Button>
    <details className="settings-disclosure"><summary>常驻提示词与附加词{chosen.length ? ` · 已选 ${chosen.length} 项` : ''}</summary><div className="grid gap-2 mt-2"><label>常驻提示词 · 仅修改本次<textarea value={permanent} onChange={e => setPermanent(e.target.value)} /></label>
    {extras.map((text,i) => <div key={i} className="grid gap-2"><label className="check-label"><input type="checkbox" checked={chosen.includes(i)} onChange={e => choose(e.target.checked ? [...chosen,i] : chosen.filter(v => v !== i))} />附加词 {i+1}</label><input aria-label={`本次附加词 ${i+1}`} value={text} onChange={e => setExtras(extras.map((v,j) => i === j ? e.target.value : v))} /></div>)}
    </div></details>
    {limits?.negative && <label>负面提示词<textarea value={negative} onChange={e => setNegative(e.target.value)} /></label>}
    {limits && limits.maxRefs > 0 && <>
      <strong>参考图 · 已选 {references.length} 张</strong>
      <p className="hint">此预设接受 {referenceRange(limits)}。绘图服务只接收勾选的图片。可在本次补充中按编号说明用途。</p>
      {sources.map((source, index) => {
        const number = selectedRefs.indexOf(index) + 1
        return <label className="check-label" key={index}>
          <input type="checkbox" disabled={!number && references.length >= limits.maxRefs} checked={!!number}
            onChange={e => changeReferences(e.target.checked ? [...selectedRefs, index] : selectedRefs.filter(value => value !== index))} />
          <AssetImage id={source.id} alt="" className="size-10 object-contain" />{source.name}{number > 0 && ` · 图 ${number}`}
        </label>
      })}
      {references.length > 0 && <>
        <label className="check-label"><input type="checkbox" checked={sendReferenceImages} onChange={e => setSendReferenceImages(e.target.checked)} />同时发送图片给拟写模型</label>
        <p className="hint">开启后，拟写时会将缩小后的图片发给「{draftModel?.name}」。如果它是云端模型，即使在本地出图，图片也会发到云端。</p>
      </>}
      <p className="hint">本次导入不加入实体素材库。常用参考图可在「实体设置 → 外观 → 图片素材」中添加。</p>
      <fieldset disabled={references.length >= limits.maxRefs}><ReferenceUpload add={source => {
        setReferenceState(current => ({
          sources: [...current.sources, source],
          selectedRefs: current.selectedRefs.length < limits.maxRefs ? [...current.selectedRefs, current.sources.length] : current.selectedRefs,
        }))
      }} /></fieldset>
    </>}</fieldset></Dialog>{confirmDialog}</>
}
