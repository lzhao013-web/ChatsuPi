import { SettingsSection, SettingSwitch } from '../components/ui/settings'
import { useMemo, useState } from 'react'
import { globalPages, type SettingsPage } from './global-pages'
import type { ScopeActions } from './SettingsWorkspace'
import type { GlobalTarget } from './settings-targets'
import { globalAppearanceSchema, type GlobalAppearance } from '@chatsupi/core/appearance'
import type { ChatCommand, ChatState, SessionSummary } from '@chatsupi/core/chat-contracts'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { modelRemovalImpact } from '@chatsupi/core/configuration-impact'
import { speechConnection, speechPresetSchema, voicePresetSchema } from '@chatsupi/core/speech'
import { randomSourcesSchema } from '@chatsupi/core/random-sources'
import { checkResolution, drawingLimits, imagePresetSchema, resolutionKey, resolveFrame, resolveParams } from '@chatsupi/core/illustration'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { SettingsActions, SettingsPane, useSettingsDraft } from '../components/ui/settings-dialog'
import { Dialog } from '../components/ui/dialog'
import { configuredModels, needsCredential, saveConnectionKey, usesConnectionKey } from './model-readiness'
import { CredentialWarning, useCredentialStorage } from './ConnectionSetup'
import { ProviderModels } from './ProviderModels'
import { ModelOptions } from './ModelOptions'
import { ModelPickerSettings } from './ModelPickerSettings'
import { useModelOutputDefaults } from './model-output-defaults'
import { BackgroundBlurSlider, BackgroundPreview, ImagePicker, ReadingTypographyEditor } from './Appearance'
import { defaultBackgroundWash, resolveBackgroundEffects } from './appearance-styles'
import { ModuleSettings } from './settings/ModuleSettings'
import { randomSourceIssue } from './settings/random-source-import'
import { firstInvalidBudgetField, RunBudgetSettings, type BudgetField } from './settings/RunBudgetSettings'
import { LocalDataSettings } from './settings/LocalDataSettings'
import { PaletteSettings } from './settings/PaletteSettings'
import './settings-polish.css'

export type { SettingsPage } from './global-pages'
export function GlobalSettings({ state, save, scope, target, draftImages }: {
  draftImages: string[]
  state: ChatState; save: (command: ChatCommand) => Promise<void>; scope: ScopeActions; target: GlobalTarget
}) {
  const { initialPage: page = 'models', showModelConnection, initialConnectionId } = target
  const setPage = (initialPage: SettingsPage) => scope.navigate({ kind: 'global', initialPage })
  const { value: config, replace: setConfig, reset } = useSettingsDraft(state.global)
  const [modelRemoval, setModelRemoval] = useState<{ sessions: SessionSummary[]; closeAfter: boolean } | null>(null)
  const [replacementModelId, setReplacementModelId] = useState('')
  const modelOutputs = useModelOutputDefaults(config, setConfig)
  const [pickerTarget, setPickerTarget] = useState<GlobalTarget>()
  const showModelPicker = pickerTarget === target
  const [budgetFocus, setBudgetFocus] = useState<{ field: BudgetField } | null>(null)
  const [requestList, setRequestList] = useState('')
  const [keys, setKeys] = useState<Record<string, string>>({})
  const changeKey = (id: string, key: string) => setKeys((current) => ({ ...current, [id]: key }))
  const [moduleDirty, setModuleDirty] = useState(false)
  const [credentialReset, resetCredentials] = useState(0)
  const [chatGptLogin, setChatGptLogin] = useState<string | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const { modules: modulePages, all } = globalPages(state)
  const current = all.find(item => item.id === page)!
  const modulePage = modulePages.find((item) => item.id === page)
  const independent = modulePage?.saveMode === 'independent'
  const { ask, confirmDialog } = useConfirm()
  // 按切片记忆脏状态，只在对应配置分支引用变化时序列化对比，避免编辑大型世界书或状态面板时每敲一字全量 stringify。
  const keysDirty = useMemo(() => Object.values(keys).some(Boolean), [keys])
  const modelsDirty = useMemo(() =>
    config.defaultModelProfileId !== state.global.defaultModelProfileId
    || keysDirty
    || (config.connections !== state.global.connections && JSON.stringify(config.connections) !== JSON.stringify(state.global.connections))
    || (config.models !== state.global.models && JSON.stringify(config.models) !== JSON.stringify(state.global.models))
    || (config.modelPicker !== state.global.modelPicker && JSON.stringify(config.modelPicker) !== JSON.stringify(state.global.modelPicker)),
  [config.defaultModelProfileId, config.connections, config.models, config.modelPicker, state.global.defaultModelProfileId, state.global.connections, state.global.models, state.global.modelPicker, keysDirty])
  const chatDirty = config.chatPreferences.sendShortcut !== state.global.chatPreferences.sendShortcut
    || config.chatPreferences.autoSessionTitle !== state.global.chatPreferences.autoSessionTitle
    || config.chatPreferences.notifyReplyCompleted !== state.global.chatPreferences.notifyReplyCompleted
    || config.chatPreferences.notifyToolApproval !== state.global.chatPreferences.notifyToolApproval
    || config.chatPreferences.downloadTokenizers !== state.global.chatPreferences.downloadTokenizers
  const budgetDirty = useMemo(() =>
    (config.runBudget !== state.global.runBudget && JSON.stringify(config.runBudget ?? null) !== JSON.stringify(state.global.runBudget ?? null))
    || (config.operationTimeouts !== state.global.operationTimeouts && JSON.stringify(config.operationTimeouts ?? null) !== JSON.stringify(state.global.operationTimeouts ?? null)),
  [config.runBudget, config.operationTimeouts, state.global.runBudget, state.global.operationTimeouts])
  const appearanceDirty = useMemo(() =>
    config.appearance !== state.global.appearance && JSON.stringify(config.appearance ?? null) !== JSON.stringify(state.global.appearance ?? null),
  [config.appearance, state.global.appearance])
  const experimentalDirty = config.hideExperimentalModules !== state.global.hideExperimentalModules
    || config.autoApproveAllTools !== state.global.autoApproveAllTools
  const networkProxyDirty = config.webProxyUrl !== state.global.webProxyUrl
  const imagePresetsDirty = useMemo(() =>
    config.imagePresets !== state.global.imagePresets && JSON.stringify(config.imagePresets ?? []) !== JSON.stringify(state.global.imagePresets ?? []),
  [config.imagePresets, state.global.imagePresets])
  const speechDirty = useMemo(() =>
    config.defaultSpeechPresetId !== state.global.defaultSpeechPresetId
    || (config.speechPresets !== state.global.speechPresets && JSON.stringify(config.speechPresets ?? []) !== JSON.stringify(state.global.speechPresets ?? []))
    || (config.voiceLibrary !== state.global.voiceLibrary && JSON.stringify(config.voiceLibrary ?? []) !== JSON.stringify(state.global.voiceLibrary ?? [])),
  [config.speechPresets, config.defaultSpeechPresetId, config.voiceLibrary, state.global.speechPresets, state.global.defaultSpeechPresetId, state.global.voiceLibrary])
  const randomSourcesDirty = useMemo(() =>
    config.randomSources !== state.global.randomSources && JSON.stringify(config.randomSources ?? []) !== JSON.stringify(state.global.randomSources ?? []),
  [config.randomSources, state.global.randomSources])
  const characterProfilesDirty = useMemo(() =>
    config.characterProfiles !== state.global.characterProfiles && JSON.stringify(config.characterProfiles ?? []) !== JSON.stringify(state.global.characterProfiles ?? []),
  [config.characterProfiles, state.global.characterProfiles])
  const statusPanelsDirty = useMemo(() =>
    config.statusPanels !== state.global.statusPanels && JSON.stringify(config.statusPanels ?? []) !== JSON.stringify(state.global.statusPanels ?? []),
  [config.statusPanels, state.global.statusPanels])
  const worldBooksDirty = useMemo(() =>
    config.worldBooks !== state.global.worldBooks && JSON.stringify(config.worldBooks ?? []) !== JSON.stringify(state.global.worldBooks ?? []),
  [config.worldBooks, state.global.worldBooks])
  const personasDirty = useMemo(() =>
    config.defaultUserPersonaId !== state.global.defaultUserPersonaId
    || (config.personas !== state.global.personas && JSON.stringify(config.personas) !== JSON.stringify(state.global.personas)),
  [config.defaultUserPersonaId, config.personas, state.global.defaultUserPersonaId, state.global.personas])
  const dirty = modelsDirty || chatDirty || budgetDirty || appearanceDirty || experimentalDirty
    || networkProxyDirty || imagePresetsDirty || speechDirty || randomSourcesDirty
    || characterProfilesDirty || statusPanelsDirty || worldBooksDirty || personasDirty
  const newConnections = config.connections.filter(connection =>
    !state.global.connections.some(item => item.id === connection.id) && !config.models.some(model => model.connectionId === connection.id))
  const addingConnection = newConnections.length > 0
  // 允许单独维护模型配置，但不在凭据不可用时保存空的鉴权连接或部分提交带 Key 的设置。
  const needsStorage = newConnections.some(needsCredential) || config.connections.some(connection => usesConnectionKey(connection) && keys[connection.id]?.trim())
  const storage = useCredentialStorage(page === 'models' || needsStorage)
  const storageBlocked = needsStorage && !storage.ready
  const configuringConnection = page === 'models' && !showModelPicker && (addingConnection || Object.values(keys).some(key => key.trim()))
  const firstConnection = configuringConnection && !state.global.connections.length && config.connections.length === 1 && !config.models.length
    ? config.connections[0] : null
  const canList = firstConnection && firstConnection.kind !== 'chatgpt-subscription' && (firstConnection.authMode === 'none' || firstConnection.vertex?.mode === 'adc' || !!keys[firstConnection.id]?.trim())
  const firstModel = target.onFirstModel && page === 'models' && !showModelPicker && !state.session && !configuringConnection
    ? configuredModels(config, state.connectionCredentials).find(m => m.id === config.defaultModelProfileId || config.models.length === 1)
    : undefined
  const pageDirty = (id: SettingsPage): boolean => {
    if (id === 'models') return modelsDirty
    if (id === 'chat') return chatDirty
    if (id === 'budget') return budgetDirty
    if (id === 'appearance') return appearanceDirty
    if (id === 'experimental') return experimentalDirty
    const editor = modulePages.find((item) => item.id === id)?.editor
    if (editor === 'search-credentials') return (id === page && moduleDirty) || networkProxyDirty
    if (editor === 'image-presets') return (id === page && moduleDirty) || imagePresetsDirty
    if (editor === 'speech-service') return (id === page && moduleDirty) || speechDirty
    if (editor === 'random-sources') return randomSourcesDirty
    if (editor === 'character-profiles') return characterProfilesDirty
    if (editor === 'status-panels') return statusPanelsDirty
    if (id === page && independent) return moduleDirty
    if (editor === 'world-books') return worldBooksDirty
    if (editor === 'user-personas') return personasDirty
    return false
  }
  const leavePage = async () => {
    if (moduleDirty) {
      if (!await ask({ title: '放弃未保存的凭据？', description: '当前页面的凭据输入尚未保存，切换页面将清空已输入内容。', cancelLabel: '继续编辑', confirmLabel: '放弃输入' })) return false
      resetCredentials(id => id + 1)
      setModuleDirty(false)
    }
    setNotice(''); setBudgetFocus(null)
    return true
  }
  const act = async (action: () => Promise<void>, success = '') => {
    setBusy(true); setError(''); setNotice('')
    try { await action(); setNotice(success) } catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败') } finally { setBusy(false) }
  }
  const resetGuide = async () => {
    const { guideEntityId } = state
    if (!await ask({
      title: '重置 AI 向导？', tone: 'primary', confirmLabel: '确认重置',
      description: '将立即创建并置顶一个使用默认配置的 AI 向导。' + (dirty ? '其他设置的草稿不会随之保存。' : ''),
      impact: guideEntityId ? '原向导将取消置顶，作为普通实体保留，聊天记录和自定义配置不变。新向导不继承原向导的工具授权。' : undefined,
    })) return
    await act(() => save({ type: 'guide.reset', guideEntityId }), 'AI 向导已重置并置顶。')
  }
  const loginChatGpt = (connectionId: string) => {
    setChatGptLogin(connectionId)
    void act(() => save({ type: 'connection.chatgpt', connectionId, action: 'login' }), 'ChatGPT 已连接')
      .finally(() => setChatGptLogin(null))
  }
  const cancelChatGpt = () => {
    if (chatGptLogin) void window.chatsupiChat.command({ type: 'connection.chatgpt', connectionId: chatGptLogin, action: 'cancel' })
      .catch(() => setError('无法取消登录，请关闭浏览器授权页后重试'))
  }
  const finish = () => {
    scope.finish()
    if (firstModel) target.onFirstModel?.(firstModel.id)
  }
  const submit = (closeAfter = true, listAfterSave?: string) => {
    if (storageBlocked) return
    if (moduleDirty) { setError('请先保存或清空本页尚未保存的凭据。'); return }
    if (!dirty) {
      if (closeAfter) finish()
      return
    }
    const field = firstInvalidBudgetField(config)
    if (field) {
      setError(''); setNotice(''); setPage('budget'); setBudgetFocus({ field })
      return
    }
    if (speechDirty) {
      const invalid = config.speechPresets?.find(p => {
        if (JSON.stringify(p) === JSON.stringify(state.global.speechPresets?.find(old => old.id === p.id))) return false
        const parsed = speechPresetSchema.safeParse(p)
        return !parsed.success || !speechConnection(parsed.data)
      })
      const voice = config.voiceLibrary?.find(v => !voicePresetSchema.safeParse(v).success)
      if (invalid || voice) {
        setNotice(''); setError(invalid ? `语音预设「${invalid.name || '未命名'}」：请检查名称、服务地址、模型和朗读设置。` : `音色「${voice?.name || '未命名'}」：请检查名称和音色 ID。`)
        const library = modulePages.find(item => item.editor === 'speech-service')
        if (library) setPage(library.id)
        return
      }
    }
    if (imagePresetsDirty) for (const preset of config.imagePresets ?? []) {
      const previous = state.global.imagePresets?.find(p => p.id === preset.id)
      if (JSON.stringify(preset) === JSON.stringify(previous)) continue
      try {
        const parsed = imagePresetSchema.safeParse(preset)
        if (!parsed.success) {
          const issue = parsed.error.issues[0]
          throw new Error(issue.code === 'custom' || issue.message.includes('请') ? issue.message : '请检查名称、服务配置和各项参数。')
        }
        const limits = drawingLimits(parsed.data), params = resolveParams(parsed.data)
        checkResolution(limits, resolveFrame(limits, parsed.data), params[resolutionKey(parsed.data) ?? ''])
      } catch (cause) {
        setNotice(''); setError(`绘图预设「${preset.name || '未命名'}」：${(cause as Error).message}`)
        const library = modulePages.find(item => item.editor === 'image-presets')
        if (library) setPage(library.id)
        return
      }
    }
    if (config.randomSources) {
      const validated = randomSourcesSchema.safeParse(config.randomSources)
      if (!validated.success) {
        const { path, message } = validated.error.issues[0]
        const source = config.randomSources[Number(path[0])]
        setError(`随机源「${source?.name || '未命名'}」：${randomSourceIssue(path.slice(1), message)}`)
        setNotice('')
        const library = modulePages.find(item => item.editor === 'random-sources')
        if (library) setPage(library.id)
        return
      }
    }
    const { affected } = modelRemovalImpact(config.models, state.sessions)
    if (affected.length) {
      if (!config.models.length) { setError('仍有会话使用待删除的模型，请先添加替代模型。'); return }
      setReplacementModelId('')
      setModelRemoval({ sessions: affected, closeAfter })
      return
    }
    return commit(closeAfter, undefined, listAfterSave)
  }
  const commit = (closeAfter: boolean, modelReassignment?: Extract<ChatCommand, { type: 'global.save' }>['modelReassignment'], listAfterSave?: string) => {
    return act(async () => {
      if (needsStorage && !await storage.check()) throw new Error('系统凭据保护不可用，本次修改尚未保存。')
      await save({ type: 'global.save', config, ...(modelReassignment ? { modelReassignment } : {}) })
      modelOutputs.markSaved()
      reset()
      for (const connection of config.connections) if (keys[connection.id]?.trim() && usesConnectionKey(connection)) {
        await saveConnectionKey(save, connection, keys[connection.id])
        changeKey(connection.id, '')
      }
      if (listAfterSave) setRequestList(listAfterSave)
      if (closeAfter) finish()
    }, '全局设置已保存')
  }
  const dismiss = scope.close
  const choosingFirstConnection = page === 'models' && !config.connections.length && !dirty
  const onlyClose = choosingFirstConnection || ((independent || page === 'local-data') && !dirty)
  const saveLabel = canList ? '保存并获取模型' : configuringConnection ? '保存并继续'
    : firstModel ? dirty ? '保存并选择起点' : '选择起点' : '保存全局设置'
  const saveState = () => {
    if (busy) return '正在处理…'
    if (storageBlocked) return storage.issue ? '请先恢复系统凭据保护' : '正在检查系统凭据存储…'
    if (choosingFirstConnection) return '请选择接入方式'
    if (firstModel) return '下一步可用此模型开始聊天'
    if (configuringConnection) return '保存所有全局修改，留在此页继续配置'
    if (page === 'local-data') return dirty ? '其他页面有未保存的修改' : ''
    if (moduleDirty) return '凭据尚未保存'
    if (independent) return dirty ? '其他页面仍有未保存的修改，可直接保存全局设置' : '凭据独立保存'
    return dirty ? '有未保存的修改' : '修改后保存生效'
  }
  return <><SettingsPane title="全局设置" className="global-settings-dialog" category={current.label} busy={busy}
    leavePage={leavePage} modified={all.filter(item => pageDirty(item.id)).map(item => item.id)} onSave={() => { if (!onlyClose && dirty) void submit(false) }}
    headingClass={page === 'models' ? 'model-settings-heading' : undefined}
    heading={page === 'models' ? <>
      <h3>{current.label}</h3>
      {config.models.length > 0 && <div className="ui-segments" role="group" aria-label="模型配置视图">
        <button type="button" aria-pressed={!showModelPicker} onClick={() => setPickerTarget(undefined)}>连接与模型</button>
        <button type="button" aria-pressed={showModelPicker} onClick={() => setPickerTarget(target)}>快捷列表</button>
      </div>}
      {!showModelPicker && config.models.length > 0 && <label className="setting-row" title="只用于新会话，不切换已有会话的模型">新会话默认模型
        <select value={config.defaultModelProfileId} onChange={(event) => setConfig({ ...config, defaultModelProfileId: event.target.value })}><option value="">不设置默认模型</option><ModelOptions config={config} /></select>
      </label>}
    </> : <div><h3>{current.label}</h3>{modulePage && <p>{modulePage.description}</p>}</div>}>
      {storageBlocked && <div className="settings-feedback"><CredentialWarning storage={storage} /></div>}
      {error && <p role="alert" className="error-box settings-feedback">{error}</p>}
      {notice && <p role="status" className="settings-notice settings-feedback">{notice}</p>}
      <div className="settings-content" key={page}>
        {page === 'models' && <>
          <div className="model-settings-connections" hidden={showModelPicker}>
            <ProviderModels key={`${initialConnectionId ?? ''}-${!!showModelConnection}`} state={state} config={config} outputs={modelOutputs} storage={storage} storageBlocked={storageBlocked} keys={keys} changeKey={changeKey} save={save} act={act} loginChatGpt={loginChatGpt} showConnection={showModelConnection} requestList={requestList} clearRequest={() => setRequestList('')} initialConnectionId={initialConnectionId} />
          </div>
          {showModelPicker && <ModelPickerSettings config={config} change={setConfig} />}
        </>}
        {page === 'chat' && <>
          <SettingsSection aria-label="对话">
            <label className="setting-row chat-send-key">发送键
              <select className="settings-choice" value={config.chatPreferences.sendShortcut} onChange={(event) => setConfig({
                ...config, chatPreferences: { ...config.chatPreferences, sendShortcut: event.target.value as GlobalConfiguration['chatPreferences']['sendShortcut'] },
              })}>
                <option value="enter">Enter 发送 · Shift+Enter 换行</option>
                <option value="modifier-enter">Ctrl/Cmd+Enter 发送 · Enter 换行</option>
              </select>
            </label>
            <SettingSwitch label="自动生成会话标题" description="首条有正文的回复保存后，会额外调用当前模型生成标题。关闭后仍可在重命名窗口手动生成。"
              checked={config.chatPreferences.autoSessionTitle} change={checked => setConfig({
                  ...config, chatPreferences: { ...config.chatPreferences, autoSessionTitle: checked },
                })} />
            <SettingSwitch label="按需下载分词词表" description="只下载所用模型家族的词表，不向词表网站发送对话内容。关闭后仍可使用已缓存词表和内置估算。"
              checked={config.chatPreferences.downloadTokenizers !== false} change={checked => setConfig({
                  ...config, chatPreferences: { ...config.chatPreferences, downloadTokenizers: checked ? undefined : false },
                })} />
          </SettingsSection>
          <SettingsSection title="通知">
            <SettingSwitch label="后台回复完成" description="窗口不在前台时，回复完成后发送系统通知。通知不显示会话标题或正文。"
              checked={config.chatPreferences.notifyReplyCompleted} change={checked => setConfig({
                  ...config, chatPreferences: { ...config.chatPreferences, notifyReplyCompleted: checked },
                })} />
            <SettingSwitch label="等待工具授权" description="窗口不在前台时，提醒处理待授权的工具请求。请回到应用查看访问范围后再允许。"
              checked={config.chatPreferences.notifyToolApproval} change={checked => setConfig({
                  ...config, chatPreferences: { ...config.chatPreferences, notifyToolApproval: checked },
                })} />
          </SettingsSection>
        </>}
        {page === 'budget' && <RunBudgetSettings config={config} change={setConfig} focusRequest={budgetFocus} />}
        {page === 'appearance' && (() => {
          const patchAppearance = (patch: Partial<GlobalAppearance>) => {
            const next: GlobalAppearance = { background: config.appearance?.background ?? null, ...config.appearance, ...patch }
            if (next.typography === undefined) delete next.typography
            if (next.palette === undefined) delete next.palette
            if (next.theme === 'light' && state.global.appearance?.theme === undefined) delete next.theme
            if (next.backgroundWash === defaultBackgroundWash && state.global.appearance?.backgroundWash === undefined) delete next.backgroundWash
            if (next.backgroundBlur === undefined) delete next.backgroundBlur
            const updated = { ...config }
            if (!state.global.appearance && next.background === null && Object.keys(next).length === 1) delete updated.appearance
            else updated.appearance = globalAppearanceSchema.parse(next)
            setConfig(updated)
          }
          const effects = resolveBackgroundEffects(config.appearance)
          const washPercent = Math.round(effects.wash * 100)
          const backgroundId = config.appearance?.background ?? null
          return <>
            <PaletteSettings palette={config.appearance?.palette} theme={config.appearance?.theme}
              setPalette={(palette) => patchAppearance({ palette })} setTheme={(theme) => patchAppearance({ theme })} />
            <SettingsSection aria-label="全局应用背景">
              <ImagePicker label="应用背景" shape="background" value={backgroundId} change={(background) => patchAppearance({ background })}
                preview={<BackgroundPreview id={backgroundId} label="应用背景预览" effects={effects} theme={config.appearance?.theme} palette={config.appearance?.palette} />} />
              <div className="settings-field-grid items-start">
                <label className="typography-range-field">
                  <span className="typography-range-head"><span>背景遮罩浓度</span><output>{washPercent}%</output></span>
                  <input type="range" min={0} max={100} step={1} value={washPercent}
                    onChange={(event) => patchAppearance({ backgroundWash: Number(event.target.value) / 100 })} />
                </label>
                <div className="flex flex-col gap-2">
                  <BackgroundBlurSlider label="背景模糊强度" value={effects.blur} mode={config.appearance?.backgroundBlur === undefined ? '自动' : undefined}
                    change={(backgroundBlur) => patchAppearance({ backgroundBlur })} />
                  {config.appearance?.backgroundBlur !== undefined && <button type="button" className="text-button self-start" onClick={() => patchAppearance({ backgroundBlur: undefined })}>恢复自动模糊</button>}
                </div>
              </div>
              <p className="settings-description">所有未单独设置背景的实体共用此图。暗色背景会自动匹配暗幕与浅色文字，保持正文、对白和输入框清晰可读，图片不会发送给模型。</p>
              <p className="hint">支持 PNG、JPEG、WebP，最大 16 MiB，导入副本最长边不超过 4096 像素。图片副本保存在应用数据目录，移动原文件不影响显示。</p>
            </SettingsSection>
            <ReadingTypographyEditor value={config.appearance?.typography} change={(typography) => patchAppearance({ typography })} />
          </>
        })()}
        {page === 'experimental' && <>
          <SettingsSection>
            <SettingSwitch label="隐藏实验性模块" description="只影响「添加模块」列表，已装配的模块仍可编辑和运行。"
              checked={config.hideExperimentalModules} change={checked => setConfig({ ...config, hideExperimentalModules: checked })} />
            <SettingSwitch label="自动通过所有工具授权" description="已启用的工具无需确认即可执行，但删除场景会话、跨实体引用绘图素材仍须逐次确认。开关从下一轮起生效，重启后保留。"
              checked={config.autoApproveAllTools} change={checked => setConfig({ ...config, autoApproveAllTools: checked })} />
            <p className="warning-box">高风险：模型可修改文件和设置、联网或调用付费服务。命令行能以当前系统用户的权限执行任意命令，不限于工作目录。</p>
          </SettingsSection>
          <SettingsSection title="AI 向导" action={<Button type="button" variant="secondary" onClick={() => void resetGuide()}>重置 AI 向导</Button>}>
            <p className="settings-description">重新创建并置顶内置向导。{state.guideEntityId && '原向导和聊天记录会保留。'}</p>
          </SettingsSection>
        </>}
        {page === 'local-data' && <LocalDataSettings draftImages={config.appearance?.background ? [...draftImages, config.appearance.background] : draftImages} />}
        {modulePage && <ModuleSettings key={credentialReset} createDrawingPreset={target.createDrawingPreset} definition={modulePage} state={state} config={config} change={setConfig} save={save} act={act} markDirty={setModuleDirty} />}
      </div>
      <footer className="settings-footer">
        <p className="settings-save-state">{saveState()}</p>
        {onlyClose ? <Button type="button" variant="secondary" onClick={dismiss}>关闭</Button> :
          <SettingsActions label={saveLabel} disabled={busy || storageBlocked} changed={!configuringConnection && dirty}
            cancel={dismiss} submit={finish => void submit(finish && !configuringConnection, finish && canList ? firstConnection?.id : undefined)} />}
      </footer>
  </SettingsPane>
  {chatGptLogin && <Dialog title="登录 ChatGPT" className="context-compact-dialog" onClose={cancelChatGpt} footer={<div className="app-dialog-actions">
    <Button type="button" variant="secondary" onClick={cancelChatGpt}>取消登录</Button>
  </div>}>
    <p className="settings-description">请在系统浏览器中完成授权。授权完成后，这里会自动更新连接状态。</p>
  </Dialog>}
  {modelRemoval && <Dialog title="为受影响的会话选择替代模型" className="context-compact-dialog" onClose={() => setModelRemoval(null)} footer={<div className="app-dialog-actions">
    <Button type="button" variant="secondary" onClick={() => setModelRemoval(null)}>取消</Button>
    <Button type="button" disabled={!config.models.some((model) => model.id === replacementModelId)} onClick={() => {
      setModelRemoval(null)
      void commit(modelRemoval.closeAfter, { modelProfileId: replacementModelId, sessionIds: modelRemoval.sessions.map(({ id }) => id) })
    }}>切换会话并保存</Button>
  </div>}>
    <p className="settings-description">待删除的模型正在被 {modelRemoval.sessions.length} 个会话使用。保存后，这些会话的下一次请求将使用你选择的模型。当前运行和历史记录不变。</p>
    <ul className="max-h-36 overflow-y-auto py-2 text-sm" aria-label="受影响的会话">
      {modelRemoval.sessions.map((session) => <li key={session.id}>{state.scenes.find(scene => scene.id === session.sceneId)?.name || session.memberIds.map(id => [...state.entities, ...state.unavailableEntities].find(entity => entity.id === id)?.name).join('、')} · {session.title}</li>)}
    </ul>
    <label>替代模型<select value={replacementModelId} onChange={(event) => setReplacementModelId(event.target.value)}>
      <option value="" disabled>请选择替代模型</option><ModelOptions config={config} />
    </select></label>
  </Dialog>}
  {confirmDialog}</>
}
