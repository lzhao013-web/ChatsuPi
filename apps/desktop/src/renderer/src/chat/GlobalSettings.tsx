import { SettingsSection, SettingSwitch } from '../components/ui/settings'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Boxes, ChevronDown, FlaskConical, Gauge, HardDrive, Image, MessageSquare, Search, X } from 'lucide-react'
import { globalAppearanceSchema, type GlobalAppearance } from '@chatsupi/core/appearance'
import type { ChatCommand, ChatState, SessionSummary } from '@chatsupi/core/chat-contracts'
import { modelRemovalImpact } from '@chatsupi/core/configuration-impact'
import { randomSourcesSchema } from '@chatsupi/core/random-sources'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { ProviderModels } from './ProviderModels'
import { ModelOptions } from './ModelOptions'
import { ModelPickerSettings } from './ModelPickerSettings'
import { useModelOutputDefaults } from './model-output-defaults'
import { BackgroundBlurSlider, BackgroundPreview, ImagePicker, ReadingTypographyEditor } from './Appearance'
import { defaultBackgroundWash, resolveBackgroundEffects } from './appearance-styles'
import { ModuleSettings, moduleSettingsIcon, moduleSettingsKeywords } from './settings/ModuleSettings'
import { randomSourceIssue } from './settings/random-source-import'
import { firstInvalidBudgetField, RunBudgetSettings, type BudgetField } from './settings/RunBudgetSettings'
import { LocalDataSettings } from './settings/LocalDataSettings'
import { PaletteSettings } from './settings/PaletteSettings'
import './settings-polish.css'

export type SettingsPage = 'models' | 'chat' | 'budget' | 'appearance' | 'local-data' | 'experimental' | `module:${string}`
const applicationPages = [
  { id: 'models', label: '模型配置', icon: Boxes, keywords: '模型 连接 api key 代理 proxy 思考 快捷列表 chatgpt vertex' },
  { id: 'chat', label: '聊天', icon: MessageSquare, keywords: '发送键 快捷键 标题 分词 词表 通知 后台' },
  { id: 'budget', label: '运行预算', icon: Gauge, keywords: '预算 超时 timeout 上限 请求 工具 正则' },
  { id: 'appearance', label: '外观', icon: Image, keywords: '主题 浅色 深色 配色 背景 模糊 遮罩 字体 排版 字号 行高' },
  { id: 'local-data', label: '本地数据', icon: HardDrive, keywords: '本地 存储 空间 占用 缓存 清理 目录' },
  { id: 'experimental', label: '实验性', icon: FlaskConical, keywords: '实验 模块 自动授权 工具' },
] as const

export function GlobalSettings({ state, save, close, initialPage = 'models', showModelConnection, initialConnectionId, returnLabel }: {
  state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void; initialPage?: SettingsPage; showModelConnection?: boolean; initialConnectionId?: string; returnLabel?: string
}) {
  const [config, setConfig] = useState<GlobalConfiguration>(structuredClone(state.global))
  const [modelRemoval, setModelRemoval] = useState<{ sessions: SessionSummary[]; closeAfter: boolean } | null>(null)
  const [replacementModelId, setReplacementModelId] = useState('')
  const modelOutputs = useModelOutputDefaults(config, setConfig)
  const [page, setPage] = useState<SettingsPage>(initialPage)
  const [navQuery, setNavQuery] = useState('')
  const [showCategories, setShowCategories] = useState(false)
  const [showModelPicker, setShowModelPicker] = useState(false)
  const [budgetFocus, setBudgetFocus] = useState<{ field: BudgetField } | null>(null)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const changeKey = (id: string, key: string) => setKeys((current) => ({ ...current, [id]: key }))
  const [moduleDirty, setModuleDirty] = useState(false)
  const [chatGptLogin, setChatGptLogin] = useState<string | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const modulePages = state.modules.flatMap((module) => module.globalSettings ? [{ id: `module:${module.moduleId}` as const, ...module.globalSettings }] : [])
  const current = [...applicationPages, ...modulePages].find((item) => item.id === page)!
  const modulePage = modulePages.find((item) => item.id === page)
  const independent = modulePage?.saveMode === 'independent'
  const categoryToggle = useRef<HTMLButtonElement>(null)
  const categories = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (showCategories) categories.current?.querySelector<HTMLButtonElement>('[aria-current=page]')?.focus()
    else if (categoryToggle.current?.checkVisibility() && !budgetFocus) categoryToggle.current.focus()
  }, [page, showCategories, budgetFocus])
  const { ask, discard, confirmDialog } = useConfirm()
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
    (config.speechService !== state.global.speechService && JSON.stringify(config.speechService) !== JSON.stringify(state.global.speechService))
    || (config.voiceLibrary !== state.global.voiceLibrary && JSON.stringify(config.voiceLibrary ?? []) !== JSON.stringify(state.global.voiceLibrary ?? [])),
  [config.speechService, config.voiceLibrary, state.global.speechService, state.global.voiceLibrary])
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
  const addingConnection = config.connections.some(connection =>
    !state.global.connections.some(item => item.id === connection.id) && !config.models.some(model => model.connectionId === connection.id))
  const configuringConnection = page === 'models' && !showModelPicker && (addingConnection || Object.values(keys).some(key => key.trim()))
  const pageDirty = (id: SettingsPage): boolean => {
    if (id === 'models') return modelsDirty
    if (id === 'chat') return chatDirty
    if (id === 'budget') return budgetDirty
    if (id === 'appearance') return appearanceDirty
    if (id === 'experimental') return experimentalDirty
    const editor = modulePages.find((item) => item.id === id)?.editor
    if (editor === 'search-credentials') return (id === page && moduleDirty) || networkProxyDirty
    if (editor === 'image-presets') return (id === page && moduleDirty) || imagePresetsDirty
    if (editor === 'speech-service') return speechDirty
    if (editor === 'random-sources') return randomSourcesDirty
    if (editor === 'character-profiles') return characterProfilesDirty
    if (editor === 'status-panels') return statusPanelsDirty
    if (id === page && independent) return moduleDirty
    if (editor === 'world-books') return worldBooksDirty
    if (editor === 'user-personas') return personasDirty
    return false
  }
  const cancel = async () => {
    if (busy) return
    if ((!dirty && !moduleDirty) || await discard('离开全局设置后不会保留其中的未保存修改。')) close()
  }
  const navigate = async (next: SettingsPage) => {
    if (next === page) { setShowCategories(false); return }
    if (moduleDirty && !await ask({
      title: '放弃未保存的凭据？',
      description: '当前页面的凭据输入尚未保存，切换页面将清空已输入内容。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃输入',
    })) return
    setShowCategories(false); setModuleDirty(false); setNotice(''); setBudgetFocus(null); setPage(next)
  }
  const act = async (action: () => Promise<void>, success = '') => {
    setBusy(true); setError(''); setNotice('')
    try { await action(); setNotice(success) } catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败') } finally { setBusy(false) }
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
  const submit = (closeAfter = true) => {
    if (moduleDirty) { setError('请先保存或清空本页尚未保存的凭据。'); return }
    setShowCategories(false)
    const field = firstInvalidBudgetField(config)
    if (field) {
      setError(''); setNotice(''); setNavQuery(''); setPage('budget'); setBudgetFocus({ field })
      return
    }
    if (config.randomSources) {
      const validated = randomSourcesSchema.safeParse(config.randomSources)
      if (!validated.success) {
        const { path, message } = validated.error.issues[0]
        const source = config.randomSources[Number(path[0])]
        setError(`随机源「${source?.name || '未命名'}」：${randomSourceIssue(path.slice(1), message)}`)
        setNotice('')
        setNavQuery('')
        const library = modulePages.find(item => item.editor === 'random-sources')
        if (library) setPage(library.id)
        return
      }
    }
    const { affected } = modelRemovalImpact(config.models, state.sessions)
    if (affected.length) {
      setReplacementModelId('')
      setModelRemoval({ sessions: affected, closeAfter })
      return
    }
    return commit(closeAfter)
  }
  const commit = (closeAfter: boolean, modelReassignment?: Extract<ChatCommand, { type: 'global.save' }>['modelReassignment']) => {
    return act(async () => {
      await save({ type: 'global.save', config, ...(modelReassignment ? { modelReassignment } : {}) })
      modelOutputs.markSaved()
      setConfig({ ...config, revision: config.revision + 1 })
      for (const connection of config.connections) if (keys[connection.id]?.trim() && connection.kind !== 'chatgpt-subscription' && connection.authMode !== 'none' && connection.vertex?.mode !== 'adc') {
        try { await save({ type: 'connection.key', connectionId: connection.id, key: keys[connection.id].trim() }) }
        catch (cause) { throw new Error(`全局设置已保存，但“${connection.name}”的凭据未保存：${cause instanceof Error ? cause.message : '保存凭据失败'}`) }
        changeKey(connection.id, '')
      }
      if (closeAfter) close()
    }, '全局设置已保存')
  }
  const dismiss = () => void cancel()
  const navWords = navQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const matchesNav = (text: string) => !navWords.length || navWords.every((word) => text.toLocaleLowerCase().includes(word))
  const visibleAppPages = applicationPages.filter(({ label, keywords }) => matchesNav(`${label} ${keywords}`))
  const visibleModulePages = modulePages.filter(({ label, description, editor }) => matchesNav(`${label} ${description} ${moduleSettingsKeywords(editor)}`))
  const onlyClose = (independent || page === 'local-data') && !dirty
  return <><Dialog title="全局设置" bare className="global-settings-dialog"
    headerContent={<button ref={categoryToggle} type="button" className="settings-category-toggle" disabled={busy}
      aria-label="设置分类" aria-expanded={showCategories} onClick={() => setShowCategories(!showCategories)}>
      {current.label}<ChevronDown size={14} aria-hidden="true" />
    </button>}
    {...(returnLabel ? { back: { label: returnLabel, action: dismiss } } : { onClose: dismiss, closeLabel: '关闭全局设置' })}>
    <div className="settings-layout" data-compact-nav={!showCategories || undefined}>
      <nav className="settings-navigation" aria-label="设置分类" ref={categories}>
        <div className="settings-nav-header">
          <div className="settings-nav-bar">
            {returnLabel && <button type="button" className="icon-button" disabled={busy} aria-label={returnLabel} title={returnLabel} onClick={dismiss}><ArrowLeft size={16} aria-hidden="true" /></button>}
            <span className="settings-nav-title">全局设置</span>
          </div>
          <label className="ui-search settings-nav-search">
            <Search size={13} aria-hidden="true" />
            <input type="search" aria-label="筛选设置" placeholder="筛选设置…" value={navQuery} onChange={(event) => setNavQuery(event.target.value)} />
          </label>
        </div>
        <div className="settings-nav-scroll">
          {!!visibleAppPages.length && <div className="settings-nav-group" role="group" aria-label="应用设置">
            <h3>应用</h3>
            {visibleAppPages.map(({ id, label, icon: Icon }) => {
              const hasChanges = pageDirty(id)
              return <button type="button" key={id} disabled={busy} aria-current={page === id ? 'page' : undefined} title={hasChanges ? `${label}（有未保存修改）` : label} onClick={() => void navigate(id)}><Icon size={15} aria-hidden="true" />{label}{hasChanges && <span className="settings-nav-dot" aria-hidden="true" />}</button>
            })}
          </div>}
          {!!visibleModulePages.length && <div className="settings-nav-group" role="group" aria-label="模块设置">
            <h3>模块</h3>
            {visibleModulePages.map(({ id, label, editor }) => {
              const Icon = moduleSettingsIcon(editor)
              const hasChanges = pageDirty(id)
              return <button type="button" key={id} disabled={busy} aria-current={page === id ? 'page' : undefined} title={hasChanges ? `${label}（有未保存修改）` : label} onClick={() => void navigate(id)}><Icon size={15} aria-hidden="true" />{label}{hasChanges && <span className="settings-nav-dot" aria-hidden="true" />}</button>
            })}
          </div>}
          {!visibleAppPages.length && !visibleModulePages.length && <p className="settings-nav-empty">没有匹配的设置项</p>}
        </div>
      </nav>
      <fieldset disabled={busy} className="settings-workspace" aria-busy={busy}>
        {page === 'models' ? <header className="settings-page-header model-settings-heading">
          <div className="settings-page-header-main">
            <h3>{current.label}</h3>
            <div className="ui-segments" role="group" aria-label="模型配置视图">
              <button type="button" aria-pressed={!showModelPicker} onClick={() => setShowModelPicker(false)}>连接与模型</button>
              <button type="button" aria-pressed={showModelPicker} onClick={() => setShowModelPicker(true)}>快捷列表</button>
            </div>
            {!showModelPicker && <label className="setting-row" title="只用于新会话，不切换已有会话的模型">新会话默认模型
              <select value={config.defaultModelProfileId} onChange={(event) => setConfig({ ...config, defaultModelProfileId: event.target.value })}><ModelOptions config={config} /></select>
            </label>}
          </div>
          {!returnLabel && <button type="button" className="icon-button settings-desktop-close" aria-label="关闭全局设置" title="关闭全局设置" onClick={dismiss}><X size={18} aria-hidden="true" /></button>}
        </header> : <header className="settings-page-header">
          <div className="settings-page-header-main"><div><h3>{current.label}</h3>{modulePage && <p>{modulePage.description}</p>}</div></div>
          {!returnLabel && <button type="button" className="icon-button settings-desktop-close" aria-label="关闭全局设置" title="关闭全局设置" onClick={dismiss}><X size={18} aria-hidden="true" /></button>}
        </header>}
        {error && <p role="alert" className="error-box settings-feedback">{error}</p>}
        {notice && <p role="status" className="settings-notice settings-feedback">{notice}</p>}
        <div className="settings-content" key={page}>
          {page === 'models' && <>
            <div className="model-settings-connections" hidden={showModelPicker}>
              <ProviderModels state={state} config={config} outputs={modelOutputs} keys={keys} changeKey={changeKey} save={save} act={act} loginChatGpt={loginChatGpt} showConnection={showModelConnection} initialConnectionId={initialConnectionId} />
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
          {page === 'experimental' && <SettingsSection>
            <SettingSwitch label="隐藏实验性模块" description="只影响「添加模块」列表，已装配的模块仍可编辑和运行。"
              checked={config.hideExperimentalModules} change={checked => setConfig({ ...config, hideExperimentalModules: checked })} />
            <SettingSwitch label="自动通过所有工具授权" description="已启用的工具无需确认即可执行，但删除场景会话仍须逐次确认。开关从下一轮起生效，重启后保留。"
              checked={config.autoApproveAllTools} change={checked => setConfig({ ...config, autoApproveAllTools: checked })} />
            <p className="warning-box">高风险：模型可修改文件和设置、联网或调用付费服务。命令行能以当前系统用户的权限执行任意命令，不限于工作目录。</p>
          </SettingsSection>}
          {page === 'local-data' && <LocalDataSettings />}
          {modulePage && <ModuleSettings definition={modulePage} state={state} config={config} change={setConfig} save={save} act={act} markDirty={setModuleDirty} />}
        </div>
        <footer className="settings-footer">
          <p className="settings-save-state">{busy ? '正在处理…' : configuringConnection ? '保存所有全局修改，留在此页继续配置' : page === 'local-data' ? dirty ? '其他页面有未保存的修改' : '' : moduleDirty ? '凭据尚未保存' : independent ? dirty ? '其他页面仍有未保存的修改，可直接保存全局设置' : '凭据独立保存' : dirty ? '有未保存的修改' : '修改后保存生效'}</p>
          <div className="settings-footer-actions">{onlyClose ? <Button type="button" variant="secondary" onClick={dismiss}>{returnLabel ? '返回' : '关闭'}</Button> : <>
            {!configuringConnection && dirty && <Button type="button" variant="quiet" onClick={() => void submit(false)}>保存并继续</Button>}
            <Button type="button" variant="secondary" onClick={dismiss}>取消</Button>
            <Button type="button" onClick={() => void submit(!configuringConnection)}>{configuringConnection ? '保存并继续' : '保存全局设置'}</Button>
          </>}</div>
        </footer>
      </fieldset>
    </div>
  </Dialog>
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
