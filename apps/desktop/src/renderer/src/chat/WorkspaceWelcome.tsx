import { ArrowRight, Check, FileInput, FileText, FolderOpen, Layers3, PanelsTopLeft, Plus, Settings2, Sparkles, TriangleAlert, UserRound } from 'lucide-react'
import type { Entity, UnavailableEntity } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { EntityAvatar } from './Appearance'
import type { CreateSource } from './CreateEditor'
import './workspace-home.css'

const GUIDE_IDEAS: readonly { label: string; prompt: string }[] = [
  { label: '建一个审稿助手', prompt: '帮我新建一个逐章点评的小说审稿助手，再给它加一本会话记忆本' },
  { label: '装一块状态面板', prompt: '给我的角色装一块能记录关键状态与进度的交互状态面板' },
  { label: '导入酒馆世界书', prompt: '怎么导入 SillyTavern 世界书，并在发消息前查看有没有命中条目？' },
  { label: '给角色更换头像', prompt: '我想在对话里直接更换实体的头像，该怎么操作？' },
]

function describePresetTile(preset: GlobalPreset) {
  if (preset.id === 'assistant' && preset.name === '基础助手') {
    return { title: '基础助手', subtitle: '回答规则与参考资料', Icon: FileText }
  }
  if (preset.id === 'rp' && preset.name === '1v1 RP') {
    return { title: '1v1 角色扮演', subtitle: '角色设定、人设与开场白', Icon: UserRound }
  }
  return {
    title: preset.name,
    subtitle: preset.description || `${preset.modules.length} 个初始模块`,
    Icon: PanelsTopLeft,
  }
}

export function WorkspaceWelcome({
  selected,
  presets,
  modelReady,
  defaultModelName,
  personaName,
  hasPracticeEntity,
  guideHidden,
  error,
  busy,
  report,
  start,
  edit,
  create,
  openModelSettings,
  openPersonaSettings,
  openPractice,
  setGuideHidden,
  guide,
}: {
  selected: Entity | UnavailableEntity | null
  presets: readonly GlobalPreset[]
  modelReady: boolean
  defaultModelName: string
  personaName: string | null
  hasPracticeEntity: boolean
  guideHidden: boolean
  error: string
  busy: boolean
  report: (message: string) => void
  start: (entity: Entity) => void
  edit: (entity: Entity) => void
  create: (source: CreateSource) => void
  openModelSettings: () => void
  openPersonaSettings: () => void
  openPractice: () => void
  setGuideHidden: (hidden: boolean) => void
  guide: (prompt?: string) => void
}) {
  const featuredPresets = presets.slice(0, 2)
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
    </div> : <div className="home-scroll">
      <div className="home-container">
        <header className="home-header">
          <div className="home-heading-group">
            {guideHidden && !modelReady && <button type="button" className="home-model-alert" disabled={busy} onClick={openModelSettings}>
              <span className="home-model-alert-dot" aria-hidden="true" />
              <span>尚未配置模型 · 去设置 →</span>
            </button>}
            <div className="home-brand-row">
              <img className="welcome-icon home-brand-icon" src="./app-icon.png" alt="" width={46} height={46} />
              <div className="home-title-copy">
                <h2>你的对话，由你组合</h2>
                <p>把指令、角色与工具自由装配成自己的对话实体。</p>
              </div>
            </div>
          </div>
          {guideHidden && <button type="button" className="home-guide-toggle" disabled={busy} onClick={() => setGuideHidden(false)}>入门指引</button>}
        </header>

        {!guideHidden && <section className="home-bookmark" aria-label="快速上手">
          <div className="home-bookmark-head">
            <strong>快速上手</strong>
            <button type="button" className="text-button" disabled={busy} onClick={() => setGuideHidden(true)}>收起</button>
          </div>
          <div className="home-step-list">
            <div className="home-step-row">
              <div className="home-step-info">
                <span className="home-step-num">01</span>
                <span className="home-step-title">连接模型</span>
                <span className="home-step-note">{modelReady ? defaultModelName : '配置 API Key 或登录订阅'}</span>
              </div>
              {modelReady
                ? <button type="button" className="home-step-done" disabled={busy} title="管理模型连接" onClick={openModelSettings}><Check size={13} aria-hidden="true" /><span>已就绪</span></button>
                : <Button type="button" className="home-step-action" disabled={busy} onClick={openModelSettings}>去配置</Button>}
            </div>

            <div className="home-step-row">
              <div className="home-step-info">
                <span className="home-step-num">02</span>
                <span className="home-step-title">用户人设</span>
                <span className="home-step-note">跑角色扮演时提供你的称呼（可选）</span>
              </div>
              {personaName
                ? <button type="button" className="home-step-done" disabled={busy} title="管理用户人设" onClick={openPersonaSettings}><Check size={13} aria-hidden="true" /><span>{personaName}</span></button>
                : <Button type="button" variant="secondary" className="home-step-action" disabled={busy} onClick={openPersonaSettings}>设人设</Button>}
            </div>

            <div className="home-step-row">
              <div className="home-step-info">
                <span className="home-step-num">03</span>
                <span className="home-step-title">实操练习</span>
                <span className="home-step-note">跟着「操作向导」边聊边练 13 项功能</span>
              </div>
              <Button type="button" variant="secondary" className="home-step-action" disabled={busy} onClick={openPractice}>
                {hasPracticeEntity ? '继续练习 →' : '开始练习 →'}
              </Button>
            </div>
          </div>
        </section>}

        <section className="home-tiles" aria-label="创建实体起点">
          {featuredPresets.map((preset) => {
            const { title, subtitle, Icon } = describePresetTile(preset)
            return <button key={preset.id} type="button" className="home-tile" aria-label={title} aria-description={subtitle} disabled={busy} onClick={() => create({ kind: 'preset', id: preset.id })}>
              <span className="home-tile-glyph"><Icon size={17} strokeWidth={1.75} aria-hidden="true" /></span>
              <span className="home-tile-copy"><strong>{title}</strong><span>{subtitle}</span></span>
              <ArrowRight size={15} className="home-tile-arrow" aria-hidden="true" />
            </button>
          })}

          <button type="button" className="home-tile" aria-label="空白实体" aria-description="从零自由挑选模块" disabled={busy} onClick={() => create({ kind: 'blank' })}>
            <span className="home-tile-glyph"><Layers3 size={17} strokeWidth={1.75} aria-hidden="true" /></span>
            <span className="home-tile-copy"><strong>空白实体</strong><span>从零自由挑选模块</span></span>
            <ArrowRight size={15} className="home-tile-arrow" aria-hidden="true" />
          </button>

          <button type="button" className="home-tile" aria-label="从文件导入" aria-description="载入分享的实体 JSON" disabled={busy} onClick={() => create({ kind: 'file' })}>
            <span className="home-tile-glyph"><FileInput size={17} strokeWidth={1.75} aria-hidden="true" /></span>
            <span className="home-tile-copy"><strong>从文件导入</strong><span>载入分享的实体 JSON</span></span>
            <ArrowRight size={15} className="home-tile-arrow" aria-hidden="true" />
          </button>
        </section>

        <footer className="home-footer">
          <div className="home-footer-head">
            <button type="button" className="home-guide-link" disabled={busy} onClick={() => guide()}>
              <Sparkles size={13} aria-hidden="true" />
              <span>问问 ChatsuPi 向导</span>
            </button>
            {guideHidden && <button type="button" className="home-practice-link" disabled={busy} onClick={openPractice}>
              {hasPracticeEntity ? '继续操作练习课 →' : '开启操作练习课 →'}
            </button>}
          </div>
          <div className="home-idea-list">
            {GUIDE_IDEAS.map((idea) => <button key={idea.label} type="button" className="home-idea-pill" disabled={busy} onClick={() => guide(idea.prompt)}>
              {idea.label}
            </button>)}
          </div>
        </footer>
      </div>
    </div>}
  </div>
}
