import { useState } from 'react'
import { Boxes, FlaskConical, Gauge, HardDrive, Image, MessageSquare, Package } from 'lucide-react'
import { globalAppearanceSchema, type GlobalAppearance } from '@chatsupi/core/appearance'
import type { ChatCommand, ChatState, SessionSummary } from '@chatsupi/core/chat-contracts'
import type { GlobalConfiguration, RunBudget } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { ProviderModels } from './ProviderModels'
import { ModelOptions } from './ModelOptions'
import { ModelPickerSettings } from './ModelPickerSettings'
import { useModelOutputDefaults } from './model-output-defaults'
import { BackgroundBlurSlider, BackgroundPreview, ImagePicker, ReadingTypographyEditor } from './Appearance'
import { defaultBackgroundWash, resolveBackgroundEffects } from './appearance-styles'
import { ModuleSettings } from './settings/ModuleSettings'
import { firstInvalidBudgetField, RunBudgetSettings } from './settings/RunBudgetSettings'
import { LocalDataSettings } from './settings/LocalDataSettings'
import { PaletteSettings } from './settings/PaletteSettings'
import './settings-polish.css'

export type SettingsPage = 'models' | 'chat' | 'budget' | 'appearance' | 'local-data' | 'experimental' | `module:${string}`
const applicationPages = [
  { id: 'models', label: '模型配置', description: '管理模型连接与生成配置，在会话中选择使用。', icon: Boxes },
  { id: 'chat', label: '聊天', description: '设置消息发送方式、会话命名和系统通知。', icon: MessageSquare },
  { id: 'budget', label: '运行预算', description: '限制一次运行的总用量和单次操作时间，保存后仅影响新启动的运行。', icon: Gauge },
  { id: 'appearance', label: '外观', description: '设置配色主题、应用背景与全局阅读排版。', icon: Image },
  { id: 'local-data', label: '本地数据', description: '查看哪些内容占用了空间，按需清理缓存。', icon: HardDrive },
  { id: 'experimental', label: '实验性', description: '管理仍在试验中的功能。', icon: FlaskConical },
] as const

export function GlobalSettings({ state, save, close, initialPage = 'models', showModelConnection, initialConnectionId }: {
  state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void; initialPage?: SettingsPage; showModelConnection?: boolean; initialConnectionId?: string
}) {
  const [config, setConfig] = useState<GlobalConfiguration>(structuredClone(state.global))
  const [modelRemoval, setModelRemoval] = useState<{ sessions: SessionSummary[]; closeAfter: boolean } | null>(null)
  const [replacementModelId, setReplacementModelId] = useState('')
  const modelOutputs = useModelOutputDefaults(config, setConfig)
  const [page, setPage] = useState<SettingsPage>(initialPage)
  const [showModelPicker, setShowModelPicker] = useState(false)
  const [budgetFocus, setBudgetFocus] = useState<{ field: keyof RunBudget } | null>(null)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const changeKey = (id: string, key: string) => setKeys((current) => ({ ...current, [id]: key }))
  const [moduleDirty, setModuleDirty] = useState(false)
  const [chatGptLogin, setChatGptLogin] = useState<string | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const modulePages = state.modules.flatMap((module) => module.globalSettings ? [{ id: `module:${module.moduleId}` as const, ...module.globalSettings }] : [])
  const current = [...applicationPages, ...modulePages].find((item) => item.id === page)!
  const modulePage = modulePages.find((item) => item.id === page)
  const independent = modulePage?.saveMode === 'independent'
  const { ask, confirmDialog } = useConfirm()
  const dirty = JSON.stringify(config) !== JSON.stringify(state.global) || Object.values(keys).some(Boolean)
  const pageDirty = (id: SettingsPage): boolean => {
    if (id === 'models') {
      return JSON.stringify(config.connections) !== JSON.stringify(state.global.connections)
        || JSON.stringify(config.models) !== JSON.stringify(state.global.models)
        || JSON.stringify(config.modelPicker) !== JSON.stringify(state.global.modelPicker)
        || config.defaultModelProfileId !== state.global.defaultModelProfileId
        || Object.values(keys).some(Boolean)
    }
    if (id === 'chat') return config.chatPreferences.sendShortcut !== state.global.chatPreferences.sendShortcut
      || config.chatPreferences.autoSessionTitle !== state.global.chatPreferences.autoSessionTitle
      || config.chatPreferences.notifyReplyCompleted !== state.global.chatPreferences.notifyReplyCompleted
      || config.chatPreferences.notifyToolApproval !== state.global.chatPreferences.notifyToolApproval
      || config.chatPreferences.downloadTokenizers !== state.global.chatPreferences.downloadTokenizers
    if (id === 'budget') return JSON.stringify(config.runBudget ?? null) !== JSON.stringify(state.global.runBudget ?? null)
    if (id === 'appearance') return JSON.stringify(config.appearance ?? null) !== JSON.stringify(state.global.appearance ?? null)
    if (id === 'experimental') return config.hideExperimentalModules !== state.global.hideExperimentalModules
    if (modulePages.find(item => item.id === id)?.editor === 'image-presets') return (id === page && moduleDirty) || JSON.stringify(config.imagePresets ?? []) !== JSON.stringify(state.global.imagePresets ?? [])
    if (id === page && independent) return moduleDirty
    if (modulePages.find((item) => item.id === id)?.editor === 'world-books') return JSON.stringify(config.worldBooks ?? []) !== JSON.stringify(state.global.worldBooks ?? [])
    if (modulePages.find((item) => item.id === id)?.editor === 'user-personas') {
      return JSON.stringify(config.personas) !== JSON.stringify(state.global.personas)
        || config.defaultUserPersonaId !== state.global.defaultUserPersonaId
    }
    return false
  }
  const cancel = async () => {
    if (busy) return
    if ((!dirty && !moduleDirty) || await ask({
      title: '放弃未保存的修改？',
      description: '全局设置尚有未保存的修改，关闭后将不会保留。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃修改',
    })) close()
  }
  const navigate = async (next: SettingsPage) => {
    if (next === page) return
    if (moduleDirty && !await ask({
      title: '放弃未保存的凭据？',
      description: '当前页面的凭据输入尚未保存，切换页面将清空已输入内容。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃输入',
    })) return
    setModuleDirty(false); setNotice(''); setBudgetFocus(null); setPage(next)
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
      .catch(() => setError('无法取消登录，请等待授权窗口超时'))
  }
  const submit = (closeAfter = true) => {
    if (moduleDirty) { setError('请先保存或清空本页尚未保存的凭据。'); return }
    const field = firstInvalidBudgetField(config.runBudget)
    if (field) {
      setError(''); setNotice(''); setPage('budget'); setBudgetFocus({ field })
      return
    }
    const remainingIds = new Set(config.models.map((model) => model.id))
    const affected = state.sessions.filter((session) => !remainingIds.has(session.modelProfileId))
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
  return <><Dialog title="全局设置" bare onClose={() => void cancel()} className="global-settings-dialog">
    <div className="settings-layout">
      <nav className="settings-navigation" aria-label="设置分类">
        <div className="settings-nav-group" role="group" aria-label="应用设置">
          <h3>应用</h3>
          {applicationPages.map(({ id, label, icon: Icon }) => {
            const hasChanges = pageDirty(id)
            return <button type="button" key={id} disabled={busy} aria-current={page === id ? 'page' : undefined} title={hasChanges ? `${label}（有未保存修改）` : label} onClick={() => void navigate(id)}><Icon size={16} aria-hidden="true" />{label}{hasChanges && <span className="settings-nav-dot" aria-hidden="true" />}</button>
          })}
        </div>
        {!!modulePages.length && <div className="settings-nav-group" role="group" aria-label="模块设置">
          <h3>模块</h3>
          {modulePages.map(({ id, label }) => {
            const hasChanges = pageDirty(id)
            return <button type="button" key={id} disabled={busy} aria-current={page === id ? 'page' : undefined} title={hasChanges ? `${label}（有未保存修改）` : label} onClick={() => void navigate(id)}><Package size={16} aria-hidden="true" />{label}{hasChanges && <span className="settings-nav-dot" aria-hidden="true" />}</button>
          })}
        </div>}
      </nav>
      <fieldset disabled={busy} className="settings-workspace" aria-busy={busy}>
        <header className="settings-page-header"><div><h3>{current.label}</h3><p>{current.description}</p></div><span className="settings-tag">全局</span></header>
        {error && <p role="alert" className="error-box settings-feedback">{error}</p>}
        {notice && <p role="status" className="settings-notice settings-feedback">{notice}</p>}
        <div className="settings-content" key={page}>
          {page === 'models' && <>
            <div className="model-settings-views" role="group" aria-label="模型配置视图">
              <button type="button" aria-pressed={!showModelPicker} onClick={() => setShowModelPicker(false)}>连接与模型</button>
              <button type="button" aria-pressed={showModelPicker} onClick={() => setShowModelPicker(true)}>快捷列表</button>
            </div>
            <div className="model-settings-connections" hidden={showModelPicker}>
              <ProviderModels state={state} config={config} outputs={modelOutputs} keys={keys} changeKey={changeKey} save={save} act={act} loginChatGpt={loginChatGpt} showConnection={showModelConnection} initialConnectionId={initialConnectionId} />
              <p className="hint">默认选择只用于新会话。修改已引用的模型会影响后续请求，不改写历史消息和请求快照。删除会话正在使用的模型时，需要为受影响的会话选择替代模型。</p>
            </div>
            {showModelPicker && <ModelPickerSettings config={config} change={setConfig} />}
          </>}
          {page === 'chat' && <>
            <section className="settings-section" aria-label="输入">
              <h4>输入</h4>
              <label className="settings-default-selection w-full max-w-sm">发送键
                <select value={config.chatPreferences.sendShortcut} onChange={(event) => setConfig({
                  ...config, chatPreferences: { ...config.chatPreferences, sendShortcut: event.target.value as GlobalConfiguration['chatPreferences']['sendShortcut'] },
                })}>
                  <option value="enter">Enter 发送 · Shift+Enter 换行</option>
                  <option value="modifier-enter">Ctrl/Cmd+Enter 发送 · Enter 换行</option>
                </select>
              </label>
            </section>
            <section className="settings-section" aria-label="会话">
              <h4>会话</h4>
              <div className="settings-switch-row">
                <div>
                  <label htmlFor="auto-session-title">自动生成会话标题</label>
                  <p id="auto-session-title-description" className="settings-description">首条有正文的回复保存后，会额外调用当前模型生成标题。关闭后仍可在重命名窗口手动生成。</p>
                </div>
                <input id="auto-session-title" type="checkbox" role="switch" aria-describedby="auto-session-title-description"
                  checked={config.chatPreferences.autoSessionTitle} onChange={(event) => setConfig({
                    ...config, chatPreferences: { ...config.chatPreferences, autoSessionTitle: event.target.checked },
                  })} />
              </div>
            </section>
            <section className="settings-section" aria-label="上下文用量">
              <h4>上下文用量</h4>
              <div className="settings-switch-row">
                <div>
                  <label htmlFor="download-tokenizers">按需下载分词词表</label>
                  <p id="download-tokenizers-description" className="settings-description">只下载所用模型家族的词表，不向词表网站发送对话内容。关闭后仍可使用已缓存词表和内置估算。</p>
                </div>
                <input id="download-tokenizers" type="checkbox" role="switch" aria-describedby="download-tokenizers-description"
                  checked={config.chatPreferences.downloadTokenizers !== false} onChange={(event) => setConfig({
                    ...config, chatPreferences: { ...config.chatPreferences, downloadTokenizers: event.target.checked ? undefined : false },
                  })} />
              </div>
            </section>
            <section className="settings-section" aria-label="通知">
              <h4>通知</h4>
              <div className="settings-switch-row">
                <div>
                  <label htmlFor="notify-reply-completed">后台回复完成</label>
                  <p id="notify-reply-completed-description" className="settings-description">窗口不在前台时，回复完成后发送系统通知。通知不显示会话标题或正文。</p>
                </div>
                <input id="notify-reply-completed" type="checkbox" role="switch" aria-describedby="notify-reply-completed-description"
                  checked={config.chatPreferences.notifyReplyCompleted} onChange={(event) => setConfig({
                    ...config, chatPreferences: { ...config.chatPreferences, notifyReplyCompleted: event.target.checked },
                  })} />
              </div>
              <div className="settings-switch-row">
                <div>
                  <label htmlFor="notify-tool-approval">等待工具授权</label>
                  <p id="notify-tool-approval-description" className="settings-description">窗口不在前台时，提醒处理待授权的工具请求。请回到应用查看访问范围后再允许。</p>
                </div>
                <input id="notify-tool-approval" type="checkbox" role="switch" aria-describedby="notify-tool-approval-description"
                  checked={config.chatPreferences.notifyToolApproval} onChange={(event) => setConfig({
                    ...config, chatPreferences: { ...config.chatPreferences, notifyToolApproval: event.target.checked },
                  })} />
              </div>
            </section>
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
              <section className="settings-section" aria-label="全局应用背景">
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
              </section>
              <ReadingTypographyEditor value={config.appearance?.typography} change={(typography) => patchAppearance({ typography })} />
            </>
          })()}
          {page === 'experimental' && <div className="settings-switch-row">
            <div>
              <label htmlFor="hide-experimental-modules">隐藏实验性模块</label>
              <p id="hide-experimental-modules-description" className="settings-description">只影响「添加模块」列表，已装配的模块仍可编辑和运行。</p>
            </div>
            <input id="hide-experimental-modules" type="checkbox" role="switch" aria-describedby="hide-experimental-modules-description"
              checked={config.hideExperimentalModules} onChange={(event) => setConfig({ ...config, hideExperimentalModules: event.target.checked })} />
          </div>}
          {page === 'local-data' && <LocalDataSettings />}
          {modulePage && <ModuleSettings definition={modulePage} state={state} config={config} change={setConfig} save={save} act={act} markDirty={setModuleDirty} />}
        </div>
        <footer className="settings-footer">
          <p className="settings-save-state">{busy ? '正在处理…' : page === 'local-data' ? dirty ? '其他页面仍有未保存的修改' : '' : independent ? moduleDirty ? '凭据尚未保存' : '凭据独立保存' : dirty ? '有未保存的修改' : '修改后保存生效'}{independent && dirty && <span>其他页面仍有未保存的修改</span>}</p>
          <div className="settings-footer-actions">{independent || page === 'local-data' ? <Button type="button" variant="secondary" onClick={() => void cancel()}>关闭</Button> : <>
            <Button type="button" variant="secondary" onClick={() => void cancel()}>取消</Button>
            <Button type="button" variant="secondary" onClick={() => void submit(false)}>保存并继续</Button>
            <Button type="button" onClick={() => void submit()}>保存全局设置</Button>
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
      {modelRemoval.sessions.map((session) => <li key={session.id}>{state.entities.find((entity) => entity.id === session.entityId)?.name} · {session.title}</li>)}
    </ul>
    <label>替代模型<select value={replacementModelId} onChange={(event) => setReplacementModelId(event.target.value)}>
      <option value="" disabled>请选择替代模型</option><ModelOptions config={config} />
    </select></label>
  </Dialog>}
  {confirmDialog}</>
}
