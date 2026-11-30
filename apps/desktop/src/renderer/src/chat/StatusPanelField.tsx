import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RotateCcw, Smartphone, Sparkles } from 'lucide-react'
import { statusPanelSchema, statusValidationMessage, statusValues, validStatusValue, type StatusDesignCharacter, type StatusPanel, type StatusValues } from '@chatsupi/core/status-panel'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import { ModelOptions } from './ModelOptions'
import { StatusPanelContent, StatusValueControl, statusControlValue } from './StatusPanel'

export function StatusPanelField({ name, setName, design, change, lockedFields, global, setBusy }: {
  name: string; setName: (value: string) => void
  design: StatusPanel | null; change: (config: StatusPanel) => void; lockedFields: boolean
  global: GlobalConfiguration; setBusy: (value: boolean) => void
}) {
  const [prompt, setPrompt] = useState('')
  const [modelId, setModelId] = useState('')
  const [structured, setStructured] = useState(false)
  const [generated, setGenerated] = useState(false)
  const [characterId, setCharacterId] = useState('')
  const [characters, setCharacters] = useState<StatusDesignCharacter[]>([])
  const [characterError, setCharacterError] = useState('')
  const [theme, setTheme] = useState('app')
  const [narrow, setNarrow] = useState(false)
  const [sample, setSample] = useState('initial')
  const [overrides, setOverrides] = useState<StatusValues>({})
  const [editFields, setEditFields] = useState(false)
  const [source, setSource] = useState<string | null>(null)
  const [previous, setPrevious] = useState<StatusPanel | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const working = jobId !== null
  const [error, setError] = useState('')
  const applyDraft = useRef<typeof change | null>(null)
  useLayoutEffect(() => {
    applyDraft.current = change
    return () => { applyDraft.current = null }
  }, [change])
  useEffect(() => {
    let mounted = true
    void window.chatsupiChat.statusDesignCharacters().then((sources) => {
      if (mounted) setCharacters(sources)
    }).catch((cause: unknown) => {
      if (mounted) setCharacterError(cause instanceof Error ? cause.message : '无法读取角色设定')
    })
    return () => { mounted = false }
  }, [])
  const character = characters.find(({ target }) => target.instanceId === characterId)
  const characterLabel = ({ label, target }: StatusDesignCharacter) => characters.filter((item) => item.label === label).length > 1
    ? `${label} · ${target.entityId.slice(0, 8)}` : label
  const model = global.models.find(({ id }) => id === (modelId || global.defaultModelProfileId))
  const compatible = global.connections.some(({ id, kind }) => id === model?.connectionId && kind === 'openai-compatible')
  const values = design ? statusValues(design.fields) : {}
  for (const field of design?.fields ?? []) {
    if (sample === 'low' && field.kind === 'number') values[field.id] = field.min
    if (sample === 'high' && field.kind === 'number') values[field.id] = field.max
    if (sample === 'alternate' && field.kind === 'choice') values[field.id] = field.choices.find((choice) => choice !== field.initial)!
    const override = overrides[field.id]
    const value = override === undefined ? undefined : statusControlValue(field, override)
    if (validStatusValue(field, value)) values[field.id] = value
  }

  const generate = async (fresh: boolean) => {
    if (!model || !prompt.trim() || working || (fresh ? lockedFields : !design)) return
    const job = crypto.randomUUID()
    setJobId(job); setBusy(true); setError('')
    try {
      const options = { prompt, modelProfileId: model.id, structured: compatible && structured, ...(character ? { character: character.target } : {}) }
      const next = await window.chatsupiChat.designStatusPanel(job, fresh ? { ...options, mode: 'create' }
        : { ...options, current: design!, mode: editFields && !lockedFields ? 'all' : 'layout' })
      if (applyDraft.current) {
        setPrevious(design)
        applyDraft.current(next)
        setGenerated(true)
        setPrompt('')
        setSource(null)
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : '面板设计失败，原草稿未改动。') }
    finally { if (applyDraft.current) { setJobId(null); setBusy(false) } }
  }

  const applySource = () => {
    setError('')
    let raw: unknown
    try { raw = JSON.parse(source ?? '') }
    catch { setError('配置不是有效的 JSON。'); return }
    const result = statusPanelSchema.safeParse(raw)
    if (!result.success) { setError(statusValidationMessage(result.error)); return }
    if (lockedFields && JSON.stringify(result.data.fields) !== JSON.stringify(design?.fields)) {
      setError('不能在原组修改已保存的字段。请新建状态栏使用独立字段。'); return
    }
    setPrevious(design)
    change(result.data)
    setSource(null)
  }

  return <div className="status-design" data-testid="status-panel-editor">
    <div className="settings-field-grid">
      <label>状态栏名称<input maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label>设计模型<select value={modelId} disabled={working} onChange={(event) => setModelId(event.target.value)}>
        <option value="">跟随全局默认模型</option><ModelOptions config={global} />
      </select></label>
    </div>
    {lockedFields && <p className="hint">编辑或另存样式不会改动同组字段及会话值。要换字段，请新建状态栏。</p>}
    <div className="status-design-prompt">
      <label>{generated ? '下一步想怎么改？' : '用 AI 设计面板'}<textarea value={prompt} maxLength={4000} rows={3} placeholder={design ? '描述想修改的地方' : '例如：用进度条显示体力，在旁边列出心情和当前地点。'} disabled={working}
        onChange={(event) => setPrompt(event.target.value)} /></label>
      <div className="status-design-actions">
        {(!design && !lockedFields) && <Button type="button" disabled={working || !prompt.trim() || !model} onClick={() => void generate(true)}><Sparkles size={14} />从空白生成</Button>}
        {design && <Button type="button" disabled={working || !prompt.trim() || !model}
          onClick={() => void generate(false)}>{generated ? '继续修改当前草稿' : '基于当前面板修改'}</Button>}
        {previous && <Button type="button" variant="secondary" disabled={working} onClick={() => { change(previous); setPrevious(design); setSource(null); setError('') }}><RotateCcw size={14} />切换前后草稿</Button>}
      </div>
      {jobId && <div className="status-design-actions">
        <p className="hint" role="status">正在生成设计。若校验失败，模型会尝试自行修正。</p>
        <Button type="button" variant="secondary" onClick={() => void window.chatsupiChat.cancelStatusDesign(jobId)
          .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '未能停止设计'))}>停止设计</Button>
      </div>}
      {generated && !working && <p className="hint" role="status">已更新预览草稿，保存后生效。</p>}
      {design && !lockedFields && <label className="check-label"><input type="checkbox" checked={editFields} disabled={working} onChange={(event) => setEditFields(event.target.checked)} />继续修改时允许调整字段</label>}
    </div>
    <details className="settings-disclosure">
      <summary>生成选项{character && <span className="status-character-note">将发送角色设定：{characterLabel(character)}</span>}</summary>
      <div className="status-design-options">
        <label>角色设定素材<select value={characterId} disabled={working || !characters.length} onChange={(event) => setCharacterId(event.target.value)}>
          <option value="">不使用角色设定</option>
          {characters.map((item) => <option key={item.target.instanceId} value={item.target.instanceId}>{characterLabel(item)}</option>)}
        </select></label>
        <p className="hint">选中角色后才会向设计模型发送实体的角色设定，不包含聊天记录、开场白或会话覆盖。</p>
        {character && <details className="inspector-disclosure"><summary>查看将发送的角色素材</summary><pre className="status-character-source">{character.text}</pre></details>}
        {compatible && <label className="check-label"><input type="checkbox" checked={structured} disabled={working} onChange={(event) => setStructured(event.target.checked)} />使用 JSON Schema 约束输出（需接口支持）</label>}
      </div>
    </details>
    {characterError && <p className="error-box" role="alert">{characterError}</p>}
    {design && <div className="status-design-preview">
      <div className="status-preview-frame">
        <div className="status-preview-bar">
          <h3>样式预览</h3>
          <div className="status-preview-tools" role="group" aria-label="预览选项">
            <label>样例<select value={sample} onChange={(event) => { setSample(event.target.value); setOverrides({}) }}>
              <option value="initial">初始值</option><option value="low">最低数值</option><option value="high">最高数值</option><option value="alternate">其他场景选项</option>
            </select></label>
            <label>主题<select value={theme} onChange={(event) => setTheme(event.target.value)}><option value="app">跟随应用</option><option value="light">浅色</option><option value="dark">深色</option></select></label>
            <button type="button" aria-pressed={narrow} onClick={() => setNarrow(!narrow)}><Smartphone size={14} aria-hidden="true" />窄窗口</button>
          </div>
        </div>
        <div className={`status-preview-stage${theme === 'app' ? '' : ' palette-preview'}`} data-theme={theme}>
          <div className="status-preview-viewport" data-narrow={narrow}>
            <StatusPanelContent design={design} values={values} name="面板预览" />
          </div>
        </div>
      </div>
      <details className="settings-disclosure">
        <summary>调整预览数据</summary>
        <div className="status-control-grid">
          {design.fields.map((field) => <StatusValueControl key={field.id} field={field} value={overrides[field.id] ?? values[field.id]} preview
            change={(value) => setOverrides((current) => ({ ...current, [field.id]: value }))} />)}
        </div>
      </details>
      {!lockedFields && <details className="settings-disclosure">
        <summary>设置模型可写字段</summary>
        <div className="status-design-options">
          <p className="hint">至少勾选一个字段时，正文完成后会额外请求模型结算。</p>
          {design.fields.map((field) => <label className="check-label" key={field.id}><input type="checkbox" checked={field.model} disabled={working}
            onChange={(event) => change({ ...design, fields: design.fields.map((item) => item.id === field.id ? { ...item, model: event.target.checked } : item) })} />{field.label}</label>)}
        </div>
      </details>}
    </div>}
    <details className="settings-disclosure">
      <summary>手动编辑设计配置</summary>
      <div className="status-design-options">
        <p className="hint">可编辑布局、CSS、字段和条件。应用到草稿后预览。已有字段的数据类型与范围保持不变。</p>
        <label>设计 JSON<textarea className="status-config-source" value={source ?? (design ? JSON.stringify(design, null, 2) : '')} disabled={working} rows={12} onChange={(event) => setSource(event.target.value)} /></label>
        <Button type="button" disabled={source === null || working} variant="secondary" onClick={applySource}>应用到草稿</Button>
      </div>
    </details>
    {!!error && <p className="error-box" role="alert">{error}</p>}
  </div>
}