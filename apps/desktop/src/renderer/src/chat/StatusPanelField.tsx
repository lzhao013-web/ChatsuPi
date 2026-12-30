import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { contentKind, contentKindLabels, resourceSourceLabels, resourceSourcesFor, type ContentKind, type ResourceSource } from '@chatsupi/core/entity-content'
import { RotateCcw, Smartphone, Sparkles } from 'lucide-react'
import { actionStartsReply, describeStatusAutomaticResources, parseStatusTemplate, replyActionKinds, statusActionEffect, statusActionEvent, statusContentSlots, statusContentTag, statusContextText, statusFieldAllowsModelAction, statusFieldEvolution, statusModelActions, statusPanelSchema, statusValidationMessage, statusValues, validStatusValue, type StatusActionRecord, type StatusDesignCharacter, type StatusPanel, type StatusValues } from '@chatsupi/core/status-panel'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import { ModelOptions } from './ModelOptions'
import { StatusActionHistory } from './StatusActions'
import { panelActionNames } from './StatusActionList'
import { StatusPanelContent, StatusValueControl, statusControlValue } from './StatusPanel'
import travelSample from '../../../../../../examples/status-panels/旅行角色卡.json'
import editingSample from '../../../../../../examples/status-panels/审稿工作台.json'

const examples = [{ name: '旅行角色卡', design: travelSample }, { name: '审稿工作台', design: editingSample }]

export function StatusPanelField({ name, setName, design, change, lockedFields, lockedBehavior, global, setBusy, initialSource }: {
  name: string; setName: (value: string) => void
  design: StatusPanel | null; change: (config: StatusPanel) => void; lockedFields: boolean; lockedBehavior: boolean
  global: GlobalConfiguration; setBusy: (value: boolean) => void; initialSource?: string
}) {
  const [displayMode, setDisplayMode] = useState<'source' | 'automatic' | 'placement'>('source')
  const [slotLabel, setSlotLabel] = useState('')
  const [slotType, setSlotType] = useState<ContentKind>('text')
  const [resourceSources, setResourceSources] = useState<ResourceSource[] | 'all'>([])
  const availableSources = resourceSourcesFor(slotType)
  const selectedSources: ResourceSource[] | 'all' = resourceSources === 'all' ? 'all' : resourceSources.filter(source => availableSources.includes(source))
  const [prompt, setPrompt] = useState('')
  const [modelId, setModelId] = useState('')
  const [structured, setStructured] = useState(false)
  const [reviewPreview, setReviewPreview] = useState(false)
  const [previewInput, setPreviewInput] = useState<'auto' | 'metrics' | 'images'>('auto')
  const previewStage = useRef<HTMLDivElement>(null)
  const [generated, setGenerated] = useState(false)
  const [characterId, setCharacterId] = useState('')
  const [characters, setCharacters] = useState<StatusDesignCharacter[]>([])
  const [characterError, setCharacterError] = useState('')
  const [theme, setTheme] = useState('app')
  const [narrow, setNarrow] = useState(false)
  const [sample, setSample] = useState('initial')
  const [overrides, setOverrides] = useState<StatusValues>({})
  const [editFields, setEditFields] = useState(false)
  const [editBehavior, setEditBehavior] = useState(false)
  const [trial, setTrial] = useState<StatusActionRecord[]>([])
  const resetTrial = () => { setTrial([]); setOverrides({}) }
  const [source, setSource] = useState<string | null>(initialSource ?? null)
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
  const resourceScopes = design ? describeStatusAutomaticResources(design.html) : []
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
      const colorScheme = getComputedStyle(previewStage.current ?? document.documentElement).colorScheme
      const previewTheme: 'light' | 'dark' = theme === 'dark' || (theme === 'app' && colorScheme === 'dark') ? 'dark' : 'light'
      const options = { prompt, modelProfileId: model.id, structured: compatible && structured,
        ...(character && { character: character.target }), ...(reviewPreview && { preview: { theme: previewTheme, input: previewInput } }) }
      const next = await window.chatsupiChat.designStatusPanel(job, fresh ? { ...options, mode: 'create' }
        : { ...options, current: design!, mode: editFields && !lockedBehavior ? (lockedFields ? 'evolve' : 'all') : editBehavior && !lockedBehavior ? 'behavior' : 'appearance' })
      if (applyDraft.current) {
        setPrevious(design)
        applyDraft.current(next)
        resetTrial()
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
    if (lockedFields && design) {
      const issue = lockedBehavior && JSON.stringify(result.data.fields) !== JSON.stringify(design.fields)
        ? '另存样式只能修改外观，不能修改字段。' : statusFieldEvolution(design.fields, result.data.fields)
      if (issue) { setError(issue); return }
    }
    if (lockedBehavior && (JSON.stringify(result.data.actions) !== JSON.stringify(design?.actions) || JSON.stringify(result.data.contextRules) !== JSON.stringify(design?.contextRules) || JSON.stringify(statusModelActions(result.data)) !== JSON.stringify(statusModelActions(design ?? {})))) {
      setError('另存样式只能修改外观，动作与对话联动由同组样式共用。'); return
    }
    setPrevious(design)
    resetTrial()
    change(result.data)
    setSource(null)
  }

  return <div className="status-design" data-testid="status-panel-editor">
    <div className="settings-field-grid">
      <label>状态面板名称<input maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label>设计模型<select value={modelId} disabled={working} onChange={(event) => setModelId(event.target.value)}>
        <option value="">{global.defaultModelProfileId ? '跟随全局默认模型' : '未设置默认模型'}</option><ModelOptions config={global} />
      </select></label>
    </div>
    {lockedFields && <p className="hint">{lockedBehavior ? '另存样式只修改外观。' : '动作和对话联动对同组所有样式生效。'}可追加字段和扩展范围，不会改写已有会话值。</p>}
    <div className="status-design-prompt">
      <label>{generated ? '下一步想怎么改？' : '用 AI 设计面板'}<textarea value={prompt} maxLength={4000} rows={3} placeholder={design ? '描述想修改的地方' : '例如：显示体力和补给。短休消耗 1 份补给并恢复 2 点体力，补给不足时说明原因。'} disabled={working}
        onChange={(event) => setPrompt(event.target.value)} /></label>
      <div className="status-design-actions">
        {(!design && !lockedFields) && <Button type="button" disabled={working || !prompt.trim() || !model} onClick={() => void generate(true)}><Sparkles size={14} />从空白生成</Button>}
        {design && <Button type="button" disabled={working || !prompt.trim() || !model}
          onClick={() => void generate(false)}>{generated ? '继续修改当前草稿' : '基于当前面板修改'}</Button>}
        {previous && <Button type="button" variant="secondary" disabled={working} onClick={() => { change(previous); setPrevious(design); setSource(null); setError(''); resetTrial() }}><RotateCcw size={14} />切换前后草稿</Button>}
      </div>
      {jobId && <div className="status-design-actions">
        <p className="hint" role="status">正在生成设计。若校验失败，模型会尝试自行修正。</p>
        <Button type="button" variant="secondary" onClick={() => void window.chatsupiChat.cancelStatusDesign(jobId)
          .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '未能停止设计'))}>停止设计</Button>
      </div>}
      {generated && !working && <p className="hint" role="status">已更新预览草稿，保存后生效。</p>}
      {design && <p className="hint">只改排版或配色时，描述想要的外观即可。字段和按钮行为默认保留。</p>}
      {design && !lockedBehavior && <label className="check-label"><input type="checkbox" checked={editFields} disabled={working} onChange={(event) => setEditFields(event.target.checked)} />{lockedFields ? '继续修改时允许兼容扩展字段' : '继续修改时允许调整字段'}</label>}
      {design && !lockedBehavior && !editFields && <label className="check-label"><input type="checkbox" checked={editBehavior} disabled={working} onChange={(event) => setEditBehavior(event.target.checked)} />继续修改时允许调整动作和对话联动</label>}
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
        <label className="check-label"><input type="checkbox" checked={reviewPreview} disabled={working} onChange={event => setReviewPreview(event.target.checked)} />让模型复核宽窄预览</label>
        {reviewPreview && <label>复核材料<select value={previewInput} disabled={working} onChange={event => {
          const input = event.target.value
          if (input === 'auto' || input === 'metrics' || input === 'images') setPreviewInput(input)
        }}>
          <option value="auto">自动 · 按已识别的模型能力</option><option value="metrics">只发送尺寸和溢出信息</option><option value="images">同时发送截图 · 需模型支持图片</option>
        </select></label>}
        <p className="hint">额外请求模型复核宽、窄样例的排版。不发送会话内容或实体绑定资料。</p>
        {compatible && <label className="check-label"><input type="checkbox" checked={structured} disabled={working} onChange={(event) => setStructured(event.target.checked)} />使用 JSON Schema 约束输出（需接口支持）</label>}
      </div>
    </details>
    <details className="settings-disclosure"><summary>添加只读内容位置</summary>
      <label>展示方式<select value={displayMode} onChange={event => {
        const value = event.target.value
        if (value === 'source' || value === 'automatic' || value === 'placement') setDisplayMode(value)
        if (value !== 'source' && slotType === 'rows') setSlotType('text')
      }}><option value="source">绑定一个来源</option><option value="automatic">接管这一类型的资源</option><option value="placement">接收模型指定的资源</option></select></label>
      <p className="hint">{displayMode === 'source' ? '装配到实体时选择具体来源。' : displayMode === 'automatic'
        ? '选择接管哪些来源。没有接管的会话产出仍随原消息展示。'
        : '模型可以把本轮选中的资源放到这里，不在消息下方重复展示。没有投递的同类资源不受影响。'}</p>
      <label>位置名称<input value={slotLabel} maxLength={80} onChange={event => setSlotLabel(event.target.value)} placeholder="例如：立绘、项目要求" /></label>
      <label>内容类型<select value={slotType} onChange={event => setSlotType(contentKind.parse(event.target.value))}>{contentKind.options.filter(type => type !== 'rows' || displayMode === 'source').map(type => <option key={type} value={type}>{contentKindLabels[type]}</option>)}</select></label>
      {displayMode === 'automatic' && <fieldset className="status-design-options">
        <legend>接管范围</legend>
        <label className="check-label"><input type="checkbox" checked={selectedSources === 'all'} onChange={event => setResourceSources(event.target.checked ? 'all' : [])} />全部同类来源</label>
        {selectedSources !== 'all' && availableSources.map(item => <label className="check-label" key={item}>
          <input type="checkbox" checked={selectedSources.includes(item)} onChange={event => setResourceSources(event.target.checked ? [...selectedSources, item] : selectedSources.filter(value => value !== item))} />{resourceSourceLabels[item]}
        </label>)}
      </fieldset>}
      <Button type="button" variant="secondary" disabled={working || source !== null || !slotLabel.trim() || (displayMode === 'automatic' && !selectedSources.length)} onClick={() => {
        const used = new Set(design && statusContentSlots(design.html).map(s => s.slot))
        let n = 1; while (used.has(`source_${n}`)) n++
        const target = displayMode === 'automatic' ? { mode: 'automatic' as const, sources: selectedSources } : { mode: displayMode,
          slot: displayMode === 'source' ? `source_${n}` : `target_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}` }
        const tag = statusContentTag(slotType, slotLabel.trim(), target, !design || parseStatusTemplate(design.html).custom)
        const next = statusPanelSchema.safeParse(design ? { ...design, html: `${design.html}\n${tag}` } : {
          fields: [], html: tag, css: 'figure { margin: 0; color: var(--status-ink); font: 14px/1.5 var(--font-sans); overflow-wrap: anywhere } figure :is(button, img, audio) { max-width: 100% } figure button { padding: 0; background: none; border: 0 }',
        })
        if (!next.success) { setError(statusValidationMessage(next.error)); return }
        setPrevious(design); change(next.data); setSlotLabel(''); setError('')
      }}>加入模板</Button>
    </details>
    {characterError && <p className="error-box" role="alert">{characterError}</p>}
    {!design && <div className="status-design-actions" role="group" aria-label="试用示例">
      {examples.map((example) => <Button key={example.name} type="button" variant="secondary" disabled={working} onClick={() => {
        change(statusPanelSchema.parse(example.design)); setName(example.name); setSource(null); resetTrial(); setError('')
      }}>试用{example.name}</Button>)}
    </div>}
    {design && <div className="status-design-preview">
      {!lockedBehavior && <details className="settings-disclosure">
        <summary>允许模型声明按钮</summary>
        <div className="status-design-options">
          <p className="hint">模型根据回复拟定下一步。发送文字开启新一轮，切换设置只更改授权字段，点下才生效。</p>
          {replyActionKinds.map(kind => <label key={kind} className="check-label">
            <input type="checkbox" checked={statusModelActions(design).includes(kind)} disabled={working || source !== null}
              onChange={(event) => change({ ...design, replyChoices: undefined, modelActions: replyActionKinds.filter(item => item === kind ? event.target.checked : statusModelActions(design).includes(item)) })} />
            {panelActionNames[kind]}
          </label>)}
        </div>
      </details>}
      <div className="status-preview-frame">
        <div className="status-preview-bar">
          <h3>样式预览</h3>
          <div className="status-preview-tools" role="group" aria-label="预览选项">
            <label>样例<select value={sample} onChange={(event) => { setSample(event.target.value); resetTrial() }}>
              <option value="initial">初始值</option><option value="low">最低数值</option><option value="high">最高数值</option><option value="alternate">其他场景选项</option>
            </select></label>
            <label>主题<select value={theme} onChange={(event) => setTheme(event.target.value)}><option value="app">跟随应用</option><option value="light">浅色</option><option value="dark">深色</option></select></label>
            <button type="button" aria-pressed={narrow} onClick={() => setNarrow(!narrow)}><Smartphone size={14} aria-hidden="true" />窄窗口</button>
          </div>
        </div>
        {!!resourceScopes.length && <div className="status-preview-scopes">
          {resourceScopes.map(scope => <p className="hint" key={scope}>自动接管 · {scope}</p>)}
        </div>}
        <div ref={previewStage} className={`status-preview-stage${theme === 'app' ? '' : ' palette-preview'}`} data-theme={theme}>
          <div className="status-preview-viewport" data-narrow={narrow}>
            <StatusPanelContent design={design} values={values} name="面板预览" controls={{
              preview: true, locked: working, perform: (action, changes) => {
                setOverrides({ ...values, ...Object.fromEntries(changes.map(({ field, value }) => [field, value])) })
                setTrial([...trial, { id: crypto.randomUUID(), label: action.label, event: statusActionEvent(action), changes }])
              },
            }} />
            {!!trial.length && <section className="status-action-log" aria-live="polite" aria-label="试用记录">
              <div className="status-design-actions"><h4>试用记录</h4><button type="button" className="text-button" onClick={resetTrial}>重置试用</button></div>
              <StatusActionHistory design={design} records={trial.slice(-5).reverse()} />
            </section>}
          </div>
        </div>
      </div>
      {!lockedBehavior && !!design.actions?.length && <details className="settings-disclosure">
        <summary>点击后生成回复</summary>
        <div className="status-design-options">
          <p className="hint">{source === null ? '勾选的动作会在会话里立即生成一条回复，不发送输入框草稿。试用不请求模型。' : '请先应用手动编辑的配置，再修改这些选项。'}</p>
          {design.actions.map((action) => {
            const effect = statusActionEffect(action)
            return <label className="check-label" key={action.id}>
              <input type="checkbox" checked={actionStartsReply(effect)} disabled={working || source !== null || effect.kind !== 'status.change'}
                onChange={(event) => {
                  if (effect.kind !== 'status.change') return
                  const next = { id: action.id, label: action.label, requirements: action.requirements, effect: { ...effect, generateReply: event.target.checked } }
                  change({ ...design, actions: design.actions?.map(item => item.id === action.id ? next : item) })
                }} />
              {action.label}{effect.kind !== 'status.change' && <small className="hint">（由按钮行为决定）</small>}
            </label>
          })}
        </div>
      </details>}
      <details className="settings-disclosure">
        <summary>调整预览数据</summary>
        <div className="status-control-grid">
          {design.fields.map((field) => <StatusValueControl key={field.id} field={field} value={overrides[field.id] ?? values[field.id]} preview
            change={(value) => { setTrial([]); setOverrides((current) => ({ ...current, [field.id]: value })) }} />)}
        </div>
      </details>
      {(!!design.actions?.length || !!design.contextRules?.length) && <details className="settings-disclosure">
        <summary>查看试用状态如何进入对话</summary>
        <pre className="status-character-source">{statusContextText(design, values, trial)}</pre>
      </details>}
      {!lockedBehavior && <details className="settings-disclosure">
        <summary>模型字段权限</summary>
        <div className="status-design-options">
          <p className="hint">「自动结算」在回复后记录已经发生的变化，不用点击。「允许切换」只适用于模式、偏好等选项字段，点下才改值。剧情行动和数值变化应通过下一轮对话处理。还需开启「允许模型声明按钮 → 切换设置」。</p>
          <table className="status-field-permissions">
            <thead><tr><th scope="col">字段</th><th scope="col">自动结算</th><th scope="col">允许切换</th></tr></thead>
            <tbody>{design.fields.map((field) => {
              const allowsButton = statusFieldAllowsModelAction(field)
              const setPermission = (model: boolean, modelAction: boolean | undefined) => change({ ...design,
                fields: design.fields.map(item => item.id === field.id ? { ...item, model, modelAction } : item),
              })
              return <tr key={field.id}>
                <th scope="row">{field.label}</th>
                <td><input type="checkbox" aria-label={`${field.label}：自动结算`} checked={field.model} disabled={working || source !== null}
                  onChange={event => setPermission(event.target.checked, field.modelAction)} /></td>
                <td>{field.kind === 'choice' ? <input type="checkbox" aria-label={`${field.label}：允许切换`} checked={allowsButton} disabled={working || source !== null}
                  onChange={event => setPermission(field.model, event.target.checked)} /> : '—'}</td>
              </tr>
            })}</tbody>
          </table>
        </div>
      </details>}
    </div>}
    <details className="settings-disclosure" open={initialSource ? true : undefined}>
      <summary>手动编辑设计配置</summary>
      <div className="status-design-options">
        <p className="hint">可以编辑 HTML、CSS、字段、动作和对话联动。应用后可预览和试点。原组字段可以兼容扩展，删除或改变字段类型需另建字段组。</p>
        <p className="hint">要自己编排按钮和说明，试用「审稿工作台」查看 panel-each 写法。使用新绑定后，整个面板的外观由 HTML 和 CSS 决定。</p>
        <label>设计 JSON<textarea className="status-config-source" value={source ?? (design ? JSON.stringify(design, null, 2) : '')} disabled={working} rows={12} onChange={(event) => setSource(event.target.value)} /></label>
        <Button type="button" disabled={source === null || working} variant="secondary" onClick={applySource}>应用到草稿</Button>
      </div>
    </details>
    {!!error && <p className="error-box" role="alert">{error}</p>}
  </div>
}