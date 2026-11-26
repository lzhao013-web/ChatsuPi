import { useState } from 'react'
import type { ChatState, Entity, ModuleInstance, Session } from '@chatsupi/core/chat-contracts'
import { drawingLimits, referenceRange, illustrationConfig, imageRatio, imageSources, imageServices, promptText, selectedPreset, type ImageTarget, type Illustration } from '@chatsupi/core/illustration'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import { AssetImage } from './Appearance'
import { ModelOptions } from './ModelOptions'
import { ReferenceUpload } from './IllustrationFields'

export function activeDrawing(entity: Entity, session: Session) {
  return entity.instances.find(i => i.moduleId === 'illustration' && session.context.includedInstances.includes(i.instanceId) && (session.context.instanceStates[i.instanceId] ?? i.enabled))
}
export function Picture({ picture }: { picture: Illustration }) {
  return <figure className="my-3"><AssetImage id={picture.id} alt="本次对话生成的插画" className="max-h-96 max-w-full rounded-lg object-contain" /><details><summary className="hint">{picture.source === 'user' ? '手动绘图' : '角色绘图'} · {picture.model}</summary><p>{picture.service}{picture.ratio && ` · ${picture.ratio}`}</p><pre className="tool-data-surface">{picture.prompt}</pre>{picture.negative && <p>负面提示词：{picture.negative}</p>}<div className="flex gap-2">{picture.references.map((id,i) => <AssetImage key={i} id={id} alt={`参考图 ${i+1}`} className="size-12 object-contain" />)}</div></details></figure>
}
export function IllustrationDialog({ state, entity, instance, messageId, close, refresh }: { state: ChatState; entity: Entity; instance: ModuleInstance; messageId: string; close: () => void; refresh: () => Promise<unknown> }) {
  const [config] = useState(() => illustrationConfig.parse(instance.config)), [sources, setSources] = useState(() => imageSources(entity.imageLibrary ?? [], entity.appearance))
  const [target] = useState<ImageTarget>(() => ({ messageId, sessionId: state.session!.id, version: state.session!.version, instanceId: instance.instanceId, entityRevision: entity.revision, globalRevision: state.global.revision }))
  const [{ preset, limits, issue }] = useState(() => {
    try { const preset = selectedPreset(config, state.global.imagePresets ?? []); return { preset, limits: drawingLimits(preset), issue: '' } }
    catch (cause) { return { preset: null, limits: null, issue: (cause as Error).message } }
  })
  const [draftModelOverride, setDraftModelOverride] = useState('')
  const defaultDraftModel = state.global.models.find(p => p.id === (preset?.draftModelProfileId ?? state.session!.settings.modelProfileId))
  const [ratio, setRatio] = useState(preset?.ratio)
  const [permanent, setPermanent] = useState(config.permanent), [extras, setExtras] = useState(config.extras), [chosen, choose] = useState<number[]>([])
  const [hint, setHint] = useState(''), [scene, setScene] = useState(''), [refs, setRefs] = useState<string[]>([]), [negative, setNegative] = useState('')
  const [busy, setBusy] = useState(''), [error, setError] = useState('')
  const generate = async (onlyDraft: boolean) => {
    setError(''); try {
      let text = scene
      if (onlyDraft || !text.trim()) { setBusy('正在根据上下文拟写…'); text = await window.drawing.draft(target, hint, draftModelOverride || undefined); setScene(text) }
      if (!onlyDraft) { setBusy('正在绘图…'); await window.drawing.draw(target, { ratio, prompt: promptText(permanent, chosen.map(i => extras[i]), [text,hint].filter(Boolean).join('\n')), references: refs, negative }); await refresh(); close() }
    } catch (cause) { setError((cause as Error).message) } finally { setBusy('') }
  }
  return <Dialog title="画一张" onClose={() => { if (!busy) close() }} footer={<>{error && <p role="alert" className="error-box">{error}</p>}<div className="flex flex-wrap justify-between gap-2">{busy ? <><span role="status">{busy}</span><Button variant="secondary" onClick={() => void window.drawing.cancel(target.sessionId)}>停止等待</Button></> : <><Button variant="secondary" onClick={close}>取消</Button><Button disabled={!limits || refs.length < limits.minRefs || refs.length > limits.maxRefs || (preset?.service === 'comfy' && limits.ratio !== !!ratio)} onClick={() => void generate(false)}>生成插画</Button></>}</div></>}>
    <fieldset disabled={!!busy} className="grid gap-3"><p className={preset ? 'hint' : 'error-box'}>{preset ? `${imageServices[preset.service]} · ${preset.name} · ${preset.service === 'comfy' ? `127.0.0.1:${preset.port}` : preset.model}` : issue}</p>
    {ratio && limits && !limits.ratio && <p className="error-box">此工作流使用固定画幅，请清空实体和预设的画幅覆盖。</p>}
    {limits?.ratio && <label>本次画幅<select value={ratio ?? ''} onChange={e => setRatio(e.target.value ? imageRatio.parse(e.target.value) : undefined)}><option value={preset?.ratio ?? ''}>跟随实体{preset?.ratio && ` · ${preset.ratio}`}</option>{imageRatio.options.filter(r => r !== preset?.ratio).map(r => <option key={r}>{r}</option>)}</select></label>}
    <label>本次补充<textarea value={hint} onChange={e => setHint(e.target.value)} placeholder="例如：从车窗里往外看，保留雨夜的灯光" /></label>
    <label>本次画面描述模型<select value={draftModelOverride} onChange={e => setDraftModelOverride(e.target.value)}><option value="">{preset?.draftModelProfileId ? '跟随绘图预设' : '跟随会话'} · {defaultDraftModel?.name}</option><ModelOptions config={state.global} /></select></label>
    <p className="hint">拟写时会把截至此消息的上下文和本次补充发给所选模型，不发送参考图。已有描述不会随选择改变。</p>
    <label>画面描述<textarea value={scene} onChange={e => setScene(e.target.value)} placeholder="留空时由所选模型根据截至此消息的上下文拟写" /></label>
    <button type="button" className="text-button" disabled={!preset} onClick={() => void generate(true)}>根据上下文拟写，生成前编辑</button>
    <details><summary>常驻提示词与附加词{chosen.length ? ` · 已选 ${chosen.length} 项` : ''}</summary><div className="grid gap-2 mt-2"><label>常驻提示词 · 仅修改本次<textarea value={permanent} onChange={e => setPermanent(e.target.value)} /></label>
    {extras.map((text,i) => <div key={i}><label className="check-label"><input type="checkbox" checked={chosen.includes(i)} onChange={e => choose(e.target.checked ? [...chosen,i] : chosen.filter(v => v !== i))} />附加词 {i+1}</label><input aria-label={`本次附加词 ${i+1}`} value={text} onChange={e => setExtras(extras.map((v,j) => i === j ? e.target.value : v))} /></div>)}
    </div></details>
    {limits?.negative && <label>负面提示词<textarea value={negative} onChange={e => setNegative(e.target.value)} /></label>}
    {limits && limits.maxRefs > 0 && <><strong>参考图 · 已选 {refs.length} 张</strong><p className="hint">此预设接受 {referenceRange(limits)}。只发送勾选的原图。可在本次补充中按编号说明各图用途。</p>{sources.map((s,i) => <label className="check-label" key={i}><input type="checkbox" disabled={!refs.includes(s.id) && refs.length >= limits.maxRefs} checked={refs.includes(s.id)} onChange={e => setRefs(e.target.checked ? [...refs,s.id] : refs.filter(id => id !== s.id))} /><AssetImage id={s.id} alt={s.name} className="size-10 object-contain" />{s.name}{refs.includes(s.id) && ` · 图 ${refs.indexOf(s.id)+1}`}</label>)}
    <p className="hint">本次导入不加入实体素材库。常用参考图可在「实体设置 → 基本信息」中添加。</p><fieldset disabled={refs.length >= limits.maxRefs}><ReferenceUpload add={s => { setSources(old => [...old,s]); setRefs(old => old.length < limits.maxRefs ? [...old,s.id] : old) }} /></fieldset></>}</fieldset></Dialog>
}
