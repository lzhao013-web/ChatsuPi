import { useState } from 'react'
import { Boxes, Gauge, Image, Package } from 'lucide-react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalConfiguration, RunBudget } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { ProviderModels } from './ProviderModels'
import { useModelOutputDefaults } from './model-output-defaults'
import { ImagePicker } from './Appearance'
import { ModuleSettings } from './settings/ModuleSettings'
import { firstInvalidBudgetField, RunBudgetSettings } from './settings/RunBudgetSettings'
import './settings-polish.css'

export type SettingsPage = 'models' | 'budget' | 'appearance' | `module:${string}`
const applicationPages = [
  { id: 'models', label: '模型配置', description: '管理模型连接与生成配置，在会话中选择使用。', icon: Boxes },
  { id: 'budget', label: '运行预算', description: '限制一次运行的总用量和单次操作时间，保存后仅影响新启动的运行。', icon: Gauge },
  { id: 'appearance', label: '外观', description: '设置整个应用共用的背景。', icon: Image },
] as const

export function GlobalSettings({ state, save, close, initialPage = 'models', showModelConnection, initialConnectionId }: {
  state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void; initialPage?: SettingsPage; showModelConnection?: boolean; initialConnectionId?: string
}) {
  const [config, setConfig] = useState<GlobalConfiguration>(structuredClone(state.global))
  const modelOutputs = useModelOutputDefaults(config, setConfig)
  const [page, setPage] = useState<SettingsPage>(initialPage)
  const [budgetFocus, setBudgetFocus] = useState<{ field: keyof RunBudget } | null>(null)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const changeKey = (id: string, key: string) => setKeys((current) => ({ ...current, [id]: key }))
  const [moduleDirty, setModuleDirty] = useState(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [importing, setImporting] = useState(false)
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
        || config.defaultModelProfileId !== state.global.defaultModelProfileId
        || Object.values(keys).some(Boolean)
    }
    if (id === 'budget') return JSON.stringify(config.runBudget ?? null) !== JSON.stringify(state.global.runBudget ?? null)
    if (id === 'appearance') return JSON.stringify(config.appearance ?? null) !== JSON.stringify(state.global.appearance ?? null)
    if (id === page && independent) return moduleDirty
    if (modulePages.find((item) => item.id === id)?.editor === 'user-personas') {
      return JSON.stringify(config.personas) !== JSON.stringify(state.global.personas)
        || config.defaultUserPersonaId !== state.global.defaultUserPersonaId
    }
    return false
  }
  const cancel = async () => {
    if (busy || importing) return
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
  const submit = (closeAfter = true) => {
    const field = firstInvalidBudgetField(config.runBudget)
    if (field) {
      setError(''); setNotice(''); setPage('budget'); setBudgetFocus({ field })
      return
    }
    return act(async () => {
      await save({ type: 'global.save', config })
      modelOutputs.markSaved()
      setConfig({ ...config, revision: config.revision + 1 })
      for (const connection of config.connections) if (keys[connection.id]?.trim() && connection.authMode !== 'none') {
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
            return <button type="button" key={id} disabled={busy || importing} aria-current={page === id ? 'page' : undefined} title={hasChanges ? `${label}（有未保存修改）` : label} onClick={() => void navigate(id)}><Icon size={16} aria-hidden="true" />{label}{hasChanges && <span className="settings-nav-dot" aria-hidden="true" />}</button>
          })}
        </div>
        {!!modulePages.length && <div className="settings-nav-group" role="group" aria-label="模块设置">
          <h3>模块</h3>
          {modulePages.map(({ id, label }) => {
            const hasChanges = pageDirty(id)
            return <button type="button" key={id} disabled={busy || importing} aria-current={page === id ? 'page' : undefined} title={hasChanges ? `${label}（有未保存修改）` : label} onClick={() => void navigate(id)}><Package size={16} aria-hidden="true" />{label}{hasChanges && <span className="settings-nav-dot" aria-hidden="true" />}</button>
          })}
        </div>}
      </nav>
      <fieldset disabled={busy || importing} className="settings-workspace" aria-busy={busy || importing}>
        <header className="settings-page-header"><div><h3>{current.label}</h3><p>{current.description}</p></div><span className="settings-tag">全局</span></header>
        {error && <p role="alert" className="error-box settings-feedback">{error}</p>}
        {notice && <p role="status" className="settings-notice settings-feedback">{notice}</p>}
        <div className="settings-content" key={page}>
          {page === 'models' && <>
            <ProviderModels state={state} config={config} outputs={modelOutputs} keys={keys} changeKey={changeKey} save={save} act={act} showConnection={showModelConnection} initialConnectionId={initialConnectionId} />
            <p className="hint">默认选择只用于新会话。修改已引用的模型会影响后续请求，不改写历史消息和请求快照。被会话引用的模型不能直接删除。</p>
          </>}
          {page === 'budget' && <RunBudgetSettings config={config} change={setConfig} focusRequest={budgetFocus} />}
          {page === 'appearance' && <>
            <ImagePicker label="应用背景" shape="background" value={config.appearance?.background ?? null} change={(background) => setConfig({ ...config, appearance: { background } })} importing={setImporting} />
            <section className="settings-section"><h4>所有实体与会话共用</h4><p className="settings-description">保存后生效，移除后恢复默认主题。背景经过浅色遮罩，消息和输入框保持实色，图片不会发送给模型。</p><p className="hint">支持 PNG、JPEG、WebP，最大 16 MiB，导入副本最长边不超过 4096 像素。图片副本保存在应用数据目录，移动原文件不影响显示。</p></section>
          </>}
          {modulePage && <ModuleSettings definition={modulePage} state={state} config={config} change={setConfig} save={save} act={act} markDirty={setModuleDirty} />}
        </div>
        <footer className="settings-footer">
          <p className="settings-save-state">{busy ? '正在处理…' : importing ? '正在导入图片…' : independent ? moduleDirty ? '凭据尚未保存' : '凭据独立保存' : dirty ? '有未保存的修改' : '修改后保存生效'}{independent && dirty && <span>其他页面仍有未保存的修改</span>}</p>
          <div className="settings-footer-actions">{independent ? <Button type="button" variant="secondary" onClick={() => void cancel()}>关闭</Button> : <>
            <Button type="button" variant="secondary" onClick={() => void cancel()}>取消</Button>
            <Button type="button" variant="secondary" onClick={() => void submit(false)}>保存并继续</Button>
            <Button type="button" onClick={() => void submit()}>保存全局设置</Button>
          </>}</div>
        </footer>
      </fieldset>
    </div>
  </Dialog>{confirmDialog}</>
}
