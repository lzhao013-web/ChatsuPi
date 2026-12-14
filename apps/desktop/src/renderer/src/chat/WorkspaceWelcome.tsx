import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronRight, ChevronUp, Drama, FileInput, FolderOpen, GraduationCap, Layers3, NotebookPen, PanelsTopLeft, PlugZap, Plus, Settings2, Sparkles, TriangleAlert, UserRound } from 'lucide-react'
import type { ChatState, Entity, UnavailableEntity } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { EntityAvatar } from './Appearance'
import type { CreateSource } from './CreateEditor'
import { PersonalWorkspace, resolvePersonalWorkspace } from './PersonalWorkspace'
import { findPracticeEntity, hasCurrentCourse } from './practice-guide'
import type { NavigationItem } from './WorkspaceNavigation'
import './workspace-home.css'

const GUIDE_IDEAS = [
  { label: '建一个审稿助手', prompt: '帮我新建一个逐章点评的小说审稿助手，再给它加一本会话记忆本' },
  { label: '装一块状态面板', prompt: '给我的角色装一块能记录关键状态与进度的交互状态面板' },
  { label: '导入酒馆世界书', prompt: '怎么导入 SillyTavern 世界书，并在发消息前查看有没有命中条目？' },
  { label: '给角色更换头像', prompt: '我想在对话里直接更换实体的头像，该怎么操作？' },
]

function describePresetTile(preset: GlobalPreset) {
  if (preset.id === 'assistant' && preset.name === '基础助手') {
    return { title: '基础助手', subtitle: '设定回答方式，添加参考资料', Icon: NotebookPen }
  }
  if (preset.id === 'rp' && preset.name === '1v1 RP') {
    return { title: '1v1 角色扮演', subtitle: '写下角色设定和第一句开场白', Icon: Drama }
  }
  return { title: preset.name, subtitle: preset.description || `${preset.modules.length} 个初始模块`, Icon: PanelsTopLeft }
}

interface WelcomeProps {
  selected: Entity | UnavailableEntity | null
  state: ChatState
  allEntities: NavigationItem[]
  guideOpen: boolean
  error: string
  busy: boolean
  report: (message: string) => void
  start: (entity: Entity) => void
  edit: (entity: Entity) => void
  create: (source?: CreateSource) => void
  openSession: (id: string) => void
  newScene: () => void
  openModelSettings: () => void
  openPersonaSettings: () => void
  openPractice: () => void
  startNewEdition: () => void
  setGuideHidden: (hidden: boolean) => void
  setGuideOpen: (open: boolean) => void
  guide: (prompt?: string) => void
}

export function WorkspaceWelcome(props: WelcomeProps) {
  const { selected, error, report, busy, start, edit } = props
  return <div className="chat-panel">
    {error && <div className="chat-notices"><p role="alert" className="error-box">{error}</p></div>}
    {selected && 'issue' in selected ? <section className="welcome" aria-label="实体配置异常">
      <TriangleAlert size={32} className="text-warning" aria-hidden="true" />
      <h2 className="max-w-full wrap-anywhere">无法打开「{selected.name}」</h2>
      <div className="max-w-full space-y-2 wrap-anywhere"><p>{selected.issue}</p><code className="select-text">entities/{selected.id}.json</code></div>
      <p>已有会话仍保留。请关闭应用，修复或从备份恢复此文件后重新打开。</p>
      <Button type="button" variant="secondary" onClick={() => void window.chatsupiChat.openStorageDirectory('config').catch((cause: unknown) => report(cause instanceof Error ? cause.message : '无法打开配置目录'))}><FolderOpen size={16} aria-hidden="true" />打开配置目录</Button>
    </section> : selected ? <div className="welcome">
      <EntityAvatar entity={selected} className="welcome-avatar" /><h2>{selected.name}</h2>
      <p>这个实体还没有会话。<br />开启一段新对话，或先调整它的模块与外观配置。</p>
      <div className="welcome-actions">
        <Button type="button" disabled={busy} onClick={() => start(selected)}><Plus size={16} aria-hidden="true" />开始新会话</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => edit(selected)}><Settings2 size={15} aria-hidden="true" />实体设置</Button>
      </div>
    </div> : <Home {...props} />}
  </div>
}

function Home(props: WelcomeProps) {
  const { state, allEntities, guideOpen, setGuideOpen, busy, guide, openModelSettings, openPractice, openSession, newScene, start, create } = props
  const { global } = state
  const model = global.models.find(item => item.id === global.defaultModelProfileId)
  const connection = model && global.connections.find(item => item.id === model.connectionId)
  const modelReady = connection && (state.connectionCredentials[connection.id] || (connection.kind === 'openai-compatible' && connection.authMode === 'none'))
  const practice = findPracticeEntity(state)
  const home = resolvePersonalWorkspace(state, allEntities)
  const showWorkspace = home && !guideOpen
  const modelAlert = !modelReady && <button type="button" className="home-model-alert" disabled={busy} onClick={openModelSettings}>
    <span className="home-model-alert-dot" aria-hidden="true" />尚未配置模型 · 去设置 →
  </button>
  return <div className="home-scroll" key={showWorkspace ? 'personal' : 'welcome'}>
    {showWorkspace ? <PersonalWorkspace {...{ home, state, busy, start, create, newScene, modelAlert }} open={openSession}
      guide={() => guide()} practice={openPractice} showGuide={() => setGuideOpen(true)} />
      : <HomeGuide {...props} returning={!!home} modelAlert={modelAlert} modelName={modelReady && model ? model.name : null} practice={practice} />}
  </div>
}

function HomeGuide({ state, returning, setGuideOpen, setGuideHidden, modelName, modelAlert, practice,
  openModelSettings, openPersonaSettings, openPractice, startNewEdition, busy, create, guide }: WelcomeProps & {
  returning: boolean; modelAlert: React.ReactNode; modelName: string | null; practice?: Entity
}) {
  const { global } = state
  const persona = global.personas.find(item => item.id === global.defaultUserPersonaId && item.name.trim())
    ?? global.personas.find(item => item.name.trim())
  const expanded = returning || !global.chatPreferences.hideHomeGuide
  const offerUpdate = practice && !hasCurrentCourse(practice, state)
  const tiles = state.presets.slice(0, 2).map(preset => ({ id: preset.id, ...describePresetTile(preset) }))
  return <div className="home-container">
    <header className="home-hero">
      <div>
        <h2>你的对话，由你组合</h2>
        <p><span>助手和角色都叫「实体」，</span><span>你可以随时调整它们的能力。</span></p>
        {!expanded && <div className="home-hero-actions">
          <button type="button" className="home-guide-toggle" disabled={busy} onClick={() => setGuideHidden(false)}><BookOpen size={14} />入门指引</button>
          {modelAlert}
        </div>}
      </div>
      <img src="./guide-welcome.webp" alt="" width={852} height={498} />
    </header>
    {expanded && <section className="home-setup" aria-label="快速上手">
      <div className="home-header">
        <h3>快速上手</h3>
        {returning ? <button type="button" className="home-link" onClick={() => setGuideOpen(false)}><ArrowLeft size={14} />返回工作空间</button>
          : <button type="button" className="home-link" disabled={busy} onClick={() => setGuideHidden(true)}>收起<ChevronUp size={15} /></button>}
      </div>
      <div className={`home-model-step${modelName ? ' is-ready' : ''}`}>
        <span className="home-step-icon"><PlugZap size={22} /></span>
        <div className="home-step-info">
          <strong>{modelName ? '默认模型' : '先连接一个模型'}</strong>
          <span title={modelName ?? undefined}>{modelName ?? '填写 API Key，或使用 ChatGPT 订阅登录。'}</span>
        </div>
        {modelName ? <button type="button" className="home-step-done" disabled={busy} title="管理模型连接" onClick={openModelSettings}><Check size={14} />已就绪</button>
          : <Button type="button" className="home-step-action" disabled={busy} onClick={openModelSettings}>去配置<ArrowRight size={14} /></Button>}
      </div>
      <div className="home-step-row">
        <span className="home-step-icon"><GraduationCap size={22} /></span>
        <div className="home-step-info">
          <strong>跟着操作向导，亲手试一遍</strong>
          <span>{offerUpdate ? '继续原练习，或另开新版。原会话和设置都会保留。' : modelName ? '从第一条消息到创建助手。想学角色、工具或绘图，直接选课。' : '没配好模型也能先看教程，跟着练习认识界面和连接方式。'}</span>
          {offerUpdate && <button type="button" className="home-link self-start" disabled={busy} onClick={startNewEdition}>另开新版练习<ArrowRight size={14} /></button>}
        </div>
        <Button type="button" variant={modelName ? 'primary' : 'quiet'} className="home-step-action" disabled={busy} onClick={openPractice}>
          {practice ? '继续练习 →' : '开始练习 →'}
        </Button>
      </div>
      <div className="home-step-row">
        <span className="home-step-icon"><UserRound size={22} /></span>
        <div className="home-step-info">
          <strong>用户人设<span className="home-optional">可选</span></strong>
          <span>让角色知道怎么称呼你。</span>
        </div>
        <button type="button" className="home-step-done" disabled={busy} title="管理用户人设" onClick={openPersonaSettings}>
          <span className="truncate">{persona ? persona.name.trim() : '设人设'}</span><ChevronRight size={15} />
        </button>
      </div>
    </section>}
    <section aria-label="创建实体起点">
      <div className="home-header">
        <h3>创建实体</h3>
        <div className="home-create-options">
          <button type="button" className="home-link" aria-description="自己挑选和组合模块" disabled={busy} onClick={() => create({ kind: 'blank' })}><Layers3 size={16} />空白实体</button>
          <button type="button" className="home-link" aria-description="载入分享的实体 JSON 文件" disabled={busy} onClick={() => create({ kind: 'file' })}><FileInput size={16} />从文件导入</button>
        </div>
      </div>
      {tiles.length > 0 && <div className="home-tiles">
        {tiles.map(({ id, title, subtitle, Icon }) => <button key={id} type="button" className="home-tile" aria-label={title} aria-description={subtitle} disabled={busy} onClick={() => create({ kind: 'preset', id })}>
          <span className="home-tile-glyph"><Icon size={24} strokeWidth={1.75} /></span>
          <span className="home-tile-copy"><strong title={title}>{title}</strong><span title={subtitle}>{subtitle}</span></span>
          <ArrowRight size={15} className="home-tile-arrow" />
        </button>)}
      </div>}
    </section>
    <footer className="home-footer">
      <div className="home-footer-head">
        <button type="button" className="home-guide-link" disabled={busy} onClick={() => guide()}><Sparkles size={19} />问问 ChatsuPi 向导<ArrowRight size={14} /></button>
        {expanded ? <span className="hint">让向导帮你改设置。点示例只填草稿。</span> : <button type="button" className="home-link" disabled={busy} onClick={openPractice}>{practice ? '继续操作练习课 →' : '开启操作练习课 →'}</button>}
      </div>
      <div className="home-idea-list">
        {GUIDE_IDEAS.map(idea => <button key={idea.label} type="button" className="home-idea-pill" disabled={busy} onClick={() => guide(idea.prompt)}>{idea.label}</button>)}
      </div>
    </footer>
  </div>
}
