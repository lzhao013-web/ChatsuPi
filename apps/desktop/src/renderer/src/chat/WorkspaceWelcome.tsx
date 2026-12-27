import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronRight, ChevronUp, CloudDownload, Drama, FileInput, FolderOpen, GraduationCap, Layers3, MessageCircle, NotebookPen, PanelsTopLeft, PlugZap, Sparkles, TriangleAlert, UserRound } from 'lucide-react'
import type { ChatCommand, ChatState, Entity, UnavailableEntity } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset } from '@chatsupi/core/preset-contracts'
import { firstChatCommand, onboardingStatus } from './model-readiness'
import type { Editor, OpenGuide, OpenPractice } from './WorkspaceDialogs'
import type { GlobalModelProfile } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import type { CreateSource } from './CreateEditor'
import { PersonalWorkspace, resolvePersonalWorkspace } from './PersonalWorkspace'
import { findPracticeEntity, hasCurrentCourse, lastPracticeSession } from './practice-guide'
import type { NavigationItem } from './WorkspaceNavigation'
import './workspace-home.css'
import { ModelSetup, type useModelSetupDraft } from './ModelSetup'
import { GuideIdeas } from './GuideStart'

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
  setup: ReturnType<typeof useModelSetupDraft>
  selected?: UnavailableEntity
  state: ChatState
  allEntities: NavigationItem[]
  guideOpen: boolean
  error: string
  busy: boolean
  report: (message: string) => void
  start: (entity: Entity) => void
  edit: (editor: Editor) => void
  openSession: (id: string) => void
  save: (command: ChatCommand) => Promise<void>
  openPractice: OpenPractice
  setGuideHidden: (hidden: boolean) => void
  setGuideOpen: (open: boolean) => void
  openGuide: OpenGuide
}

export function WorkspaceWelcome(props: WelcomeProps) {
  const { selected, error, report } = props
  return <div className="chat-panel">
    {error && <div className="chat-notices"><p role="alert" className="error-box">{error}</p></div>}
    {selected ? <section className="welcome" aria-label="实体配置异常">
      <TriangleAlert size={32} className="text-warning" aria-hidden="true" />
      <h2 className="max-w-full wrap-anywhere">无法打开「{selected.name}」</h2>
      <div className="max-w-full space-y-2 wrap-anywhere"><p>{selected.issue}</p><code className="select-text">entities/{selected.id}.json</code></div>
      <p>已有会话仍保留。请关闭应用，修复或从备份恢复此文件后重新打开。</p>
      <Button type="button" variant="secondary" onClick={() => void window.chatsupiChat.openStorageDirectory('config').catch((cause: unknown) => report(cause instanceof Error ? cause.message : '无法打开配置目录'))}><FolderOpen size={16} aria-hidden="true" />打开配置目录</Button>
    </section> : <Home {...props} />}
  </div>
}

function Home(props: WelcomeProps) {
  const { state, allEntities, guideOpen, setGuideOpen, busy, openGuide, openPractice, edit, openSession, start } = props
  const { global } = state
  const { setup } = props
  const [first, setFirst] = useState<{ modelId: string; practiceId?: string }>()
  const ready = (modelId: string) => setFirst({ modelId, practiceId: setup.practiceSession?.id })
  const firstModel = global.models.find(item => item.id === first?.modelId)
  const status = onboardingStatus(global, state.connectionCredentials)
  const model = firstModel ?? status.selected
  const assistant = state.presets.find(item => item.id === 'assistant')
  const chat = model && assistant ? {
    name: assistant.name,
    start: () => void props.save(firstChatCommand(assistant, model.id, global.defaultUserPersonaId))
      .catch((cause: unknown) => props.report(cause instanceof Error ? cause.message : '无法开始对话')),
  } : undefined
  if (firstModel) return <FirstSteps {...props} model={firstModel} chat={chat} practiceId={first?.practiceId} home={() => setFirst(undefined)} />
  const create = (initialSource?: CreateSource) => edit({ kind: 'create', initialSource })
  const practice = () => void openPractice()
  const home = resolvePersonalWorkspace(state, allEntities)
  const openModelSettings = () => {
    const entity = !home && !global.models.length && findPracticeEntity(state)
    const session = entity && lastPracticeSession(state, entity.id)
    if (session) { setup.setPracticeId(session.id); return }
    edit({ kind: 'global', initialPage: 'models', onFirstModel: !global.models.length && !state.sessions.length ? ready : undefined })
  }
  const skip = () => {
    if (!setup.practiceSession) { props.setGuideHidden(true); return }
    setup.setPracticeId(undefined)
    openSession(setup.practiceSession.id)
  }
  const showWorkspace = home && !guideOpen && !setup.active
  const modelAlert = !status.selected && <button type="button" className="home-model-alert" disabled={busy} onClick={openModelSettings}>
    <span className="home-model-alert-dot" aria-hidden="true" />{global.connections.length ? status.title : '尚未配置模型'} · 去设置 →
  </button>
  return <div className="home-scroll" key={showWorkspace ? 'personal' : 'welcome'}>
    {showWorkspace ? <PersonalWorkspace {...{ home, state, busy, start, create, modelAlert }} newScene={() => edit({ kind: 'new-scene' })} open={openSession}
      guide={() => void openGuide()} practice={practice} showGuide={() => setGuideOpen(true)} />
      : setup.active ? <ModelSetup {...{ setup, state, busy, ready, skip, practice }} save={props.save} />
      : <HomeGuide {...props} {...{ create, openModelSettings, modelAlert, status }} chat={home ? undefined : chat?.start} returning={!!home} />}
  </div>
}

function FirstSteps({ state, model, chat, practiceId, busy, save, report, openGuide, openPractice, openSession, edit, home }: WelcomeProps & {
  model: GlobalModelProfile; chat?: { name: string; start: () => void }; practiceId?: string; home: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }) }, [])
  const create = () => edit({ kind: 'create', initialModelId: model.id })
  const practice = state.sessions.find(session => session.id === practiceId && !session.modelProfileId)
  const resume = async () => {
    if (!practice) return
    try {
      await save({ type: 'session.model', sessionId: practice.id, version: practice.version, modelProfileId: model.id })
      openSession(practice.id)
    } catch (cause) { report(cause instanceof Error ? cause.message : '模型已保存，但未能为练习会话选择模型。') }
  }
  const choices = [
    ...(chat ? [{ title: '自己创建实体', help: '从空白或预设开始设计助手或角色', Icon: Layers3, open: create }] : []),
    { title: '浏览官方资源', help: '看看现成的角色和多人场景', Icon: CloudDownload, open: () => edit({ kind: 'official', initialModelId: model.id }) },
  ]
  return <div className="home-scroll">
    <section className="home-container model-setup setup-ready" aria-label="快速上手">
      <header className="home-hero">
        <div className="min-w-0"><h2 tabIndex={-1} ref={heading}>模型配置已保存</h2><p className="truncate" title={model.modelId}>聊天模型 · {model.name}</p></div>
        <img src="./guide-welcome.svg" alt="" width={300} height={175} />
      </header>
      <div className="home-model-step">
        <span className="home-step-icon"><MessageCircle size={22} /></span>
        <div className="home-step-info">
          <strong className="truncate" title={chat?.name}>{chat ? `新建「${chat.name}」并开始对话` : '创建你的聊天对象'}</strong>
          <span>{chat ? '打开对话后，输入并发送第一条消息。' : '选择一个预设或从空白开始，使用刚保存的模型。'}</span>
        </div>
        <Button type="button" size="lg" disabled={busy} onClick={chat?.start ?? create}>{chat ? '开始聊天' : '创建实体'}<ArrowRight size={16} /></Button>
      </div>
      <div className="home-tiles setup-start">{choices.map(({ title, help, Icon, open }) =>
        <button key={title} type="button" className="home-tile" aria-label={title} aria-description={help} disabled={busy} onClick={open}>
          <span className="home-tile-glyph"><Icon size={21} aria-hidden="true" /></span>
          <span className="home-tile-copy"><strong>{title}</strong><span>{help}</span></span>
          <ChevronRight className="home-tile-arrow" size={17} />
        </button>)}
      </div>
      <footer className="home-header">
        <button type="button" className="home-link" disabled={busy} onClick={home}><ArrowLeft size={16} />回到主页</button>
        <div className="flex flex-wrap gap-x-5" role="group" aria-label="入门帮助">
          <button type="button" className="home-link" disabled={busy} onClick={() => void openGuide({ modelProfileId: model.id })}><Sparkles size={16} />和 AI 向导聊聊</button>
          <button type="button" className="home-link" disabled={busy} onClick={practice ? resume : () => void openPractice({ modelProfileId: model.id })}>
            <GraduationCap size={16} />{practice ? '使用此模型继续练习' : '操作练习（可选）'}
          </button>
        </div>
      </footer>
    </section>
  </div>
}

function HomeGuide({ state, returning, setGuideOpen, setGuideHidden, status, modelAlert,
  openModelSettings, edit, openPractice, busy, create, chat, openGuide }: WelcomeProps & {
  returning: boolean; modelAlert: React.ReactNode; status: ReturnType<typeof onboardingStatus>; chat?: () => void
  create: (source: CreateSource) => void; openModelSettings: () => void
}) {
  const { global } = state
  const practice = findPracticeEntity(state)
  const openPersonaSettings = () => edit({ kind: 'global', initialPage: 'module:user-persona' })
  const modelName = status.selected?.name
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
          <button type="button" className="home-link" disabled={busy} onClick={openPersonaSettings}>{persona?.name.trim() || '设人设'}<ChevronRight size={15} /></button>
        </div>}
      </div>
      <img src="./guide-welcome.svg" alt="" width={300} height={175} />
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
          <strong>{status.title}</strong>
          <span title={modelName ?? undefined}>{status.detail}</span>
        </div>
        {modelName ? <button type="button" className="home-step-done" disabled={busy} title="管理模型连接" onClick={openModelSettings}><Check size={14} />已就绪</button>
          : <Button type="button" className="home-step-action" disabled={busy} onClick={openModelSettings}>去配置<ArrowRight size={14} /></Button>}
        {chat && <Button type="button" className="home-step-action" disabled={busy} onClick={chat}>开始聊天<ArrowRight size={14} /></Button>}
      </div>
      <div className="home-step-row">
        <span className="home-step-icon"><GraduationCap size={22} /></span>
        <div className="home-step-info">
          <strong>操作练习<span className="home-optional">可选</span></strong>
          <span>{offerUpdate ? '继续原练习，或另开新版。原会话和设置都会保留。' : '按需选课，练习发消息、创建助手等操作。'}</span>
          {offerUpdate && <button type="button" className="home-link self-start" disabled={busy} onClick={() => void openPractice({ newEdition: true })}>另开新版练习<ArrowRight size={14} /></button>}
        </div>
        <Button type="button" variant="quiet" className="home-step-action" disabled={busy} onClick={() => void openPractice()}>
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
        <button type="button" className="home-guide-link" aria-label="问问 ChatsuPi 向导" title="查看操作指引，或继续上次的向导对话" disabled={busy} onClick={() => void openGuide()}><Sparkles size={19} />问问 AI 向导<ArrowRight size={14} /></button>
        {expanded ? <span className="hint">点选示例会填入草稿，不会自动发送。</span> : <button type="button" className="home-link" disabled={busy} onClick={() => void openPractice()}>{practice ? '继续操作练习课 →' : '开启操作练习课 →'}</button>}
      </div>
      <GuideIdeas busy={busy} pick={prompt => void openGuide({ prompt })} />
    </footer>
  </div>
}
