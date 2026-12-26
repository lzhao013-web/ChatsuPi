import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ArrowLeft, ArrowRight, ChevronRight, CloudDownload, GraduationCap, PlugZap, UserRoundPlus } from 'lucide-react'
import type { SessionChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { configuredModels } from './model-readiness'
import { findPracticeEntity } from './practice-guide'
import type { Editor } from './WorkspaceDialogs'

const ideas = [
  { label: '建一个审稿助手', prompt: '帮我新建一个逐章点评的小说审稿助手，再给它加一本会话记忆本' },
  { label: '装一块状态面板', prompt: '给我的角色装一块能记录关键状态与进度的交互状态面板' },
  { label: '导入酒馆世界书', prompt: '怎么导入 SillyTavern 世界书，并在发消息前查看有没有命中条目？' },
  { label: '给角色更换头像', prompt: '我想在对话里直接更换实体的头像，该怎么操作？' },
]

export function GuideIdeas({ busy, pick }: { busy: boolean; pick: (prompt: string) => void }) {
  return <div className="home-idea-list">{ideas.map(idea =>
    <button key={idea.label} type="button" className="home-idea-pill" disabled={busy} onClick={() => pick(idea.prompt)}>{idea.label}</button>)}
  </div>
}

const topicKeys = ['model', 'practice', 'create', 'official'] as const
type Topic = typeof topicKeys[number]

interface Props {
  heading: RefObject<HTMLHeadingElement | null>
  state: SessionChatState
  busy: boolean
  canConnect: boolean
  hasDraft: boolean
  prefill: (prompt: string) => void
  setEditor: (editor: Editor) => void
  practice: () => void
}

export function GuideStart({ heading, state, busy, canConnect, hasDraft, prefill, setEditor, practice }: Props) {
  const [topic, setTopic] = useState<Topic>()
  const choices = useRef<HTMLDivElement>(null)
  const previous = useRef<Topic>(undefined)
  const { global, session } = state
  const connectionId = global.models.find(model => model.id === session.settings.modelProfileId)?.connectionId
  const chooseModel = configuredModels(global, state.connectionCredentials).length > 0
  const topics = {
    model: chooseModel ? {
      title: canConnect ? '切换聊天模型' : '为向导选择模型', Icon: PlugZap, hint: '只调整这段对话',
      steps: ['在会话设置里，找到「使用模型」。', '选择想用的模型并保存。其他会话不会跟着切换。', '回到这里，直接在输入框里告诉我你想做什么。'],
      action: '打开会话设置', open: () => setEditor({ kind: 'session-settings', page: 'basic', focus: 'model' }),
    } : {
      title: global.models.length ? '补全模型凭据' : '接入聊天模型', Icon: PlugZap, hint: '让 AI 向导回答你的问题',
      steps: [global.connections.length ? '在模型设置中打开已保存的连接，检查登录状态或凭据。' : '在模型设置中选择接入方式。你可以登录 ChatGPT、使用 API 或连接本地模型。',
        '按提示完成连接，添加模型并保存。请在设置里填写密钥，不要发到聊天中。', '回到向导后，为这段对话选择模型。设置新会话的默认模型不会修改已有会话。'],
      action: '打开模型设置', open: () => setEditor({ kind: 'global', initialPage: 'models', initialConnectionId: connectionId }),
    },
    practice: {
      title: '跟着练习', Icon: GraduationCap, hint: '不用联网，边看边操作',
      steps: ['打开操作练习，在「课程目录」里选一课。第一次可以从发送消息学起。', '跟着课程提示在界面里操作，完成后点按钮记录进度。', '下次打开操作练习，就能接着上次的进度学。'],
      action: findPracticeEntity(state) ? '继续操作练习' : '开始操作练习', open: practice,
    },
    create: {
      title: '创建助手或角色', Icon: UserRoundPlus, hint: '从预设开始，设定说话方式',
      steps: ['助手和角色在这里都叫「实体」。先选一个预设，例如「基础助手」或「1v1 RP」。', '给它起个名字，选择首个会话使用的模型，再确认创建。', '在实体设置里写下它的任务或性格。比如「先指出我文章里的矛盾，再给出修改建议」。'],
      action: '新建实体', open: () => setEditor({ kind: 'create' }),
    },
    official: {
      title: '试试现成的角色', Icon: CloudDownload, hint: '浏览官方角色和多人场景',
      steps: ['打开官方资源，先看看角色和场景的介绍。浏览内置目录不用联网。', '选中感兴趣的资源，联网下载。核对角色或场景成员后再确认导入。', '导入的是独立副本。打开初始会话，就可以从它的开场继续聊。'],
      action: '浏览官方资源', open: () => setEditor({ kind: 'official' }),
    },
  }
  const detail = topic && topics[topic]
  useLayoutEffect(() => {
    if (topic) {
      previous.current = topic
      heading.current?.focus()
    } else if (previous.current) choices.current?.querySelector<HTMLButtonElement>(`[data-topic="${previous.current}"]`)?.focus()
  }, [topic, heading])
  return <section className="home-container guide-start" aria-label="AI 向导指引" onKeyDown={event => {
    if (topic && event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      event.preventDefault(); setTopic(undefined)
    }
  }}>
    {detail ? <div key={topic} className="setup-enter grid gap-4">
      <button type="button" className="home-link justify-self-start" onClick={() => setTopic(undefined)}><ArrowLeft size={15} />返回指引</button>
      <h3 ref={heading} tabIndex={-1}>{detail.title}</h3>
      <ol className="guide-steps">{detail.steps.map((step, index) => <li key={step}><span aria-hidden="true">{index + 1}</span>{step}</li>)}</ol>
      <Button variant="tinted" size="lg" className="justify-self-start" disabled={busy} onClick={detail.open}>{detail.action}<ArrowRight size={15} /></Button>
    </div> : <>
      <header className="home-hero">
        <div><h3 ref={heading} tabIndex={-1}>你想先做什么？</h3>
          <p>{canConnect ? '选一件事，我带你一步步做。你也可以直接问我。' : '你可以直接查看步骤，跟着练习。为这段对话选好模型后，我就能回答你的问题。'}</p>
        </div>
        <img src="./guide-welcome.webp" alt="" width={852} height={498} />
      </header>
      <div ref={choices} className="home-tiles">{topicKeys.map(key => {
        const { title, hint, Icon } = topics[key]
        return <button key={key} data-topic={key} type="button" className="home-tile" aria-label={title} aria-description={hint} onClick={() => setTopic(key)}>
          <span className="home-tile-glyph"><Icon size={21} aria-hidden="true" /></span>
          <span className="home-tile-copy"><strong>{title}</strong><span>{hint}</span></span>
          <ChevronRight className="home-tile-arrow" size={16} aria-hidden="true" />
        </button>
      })}</div>
      {canConnect && !hasDraft && <div className="home-footer">
        <p>也可以从这些问题开始。点选示例会填入草稿，确认后再发送。</p>
        <GuideIdeas busy={busy} pick={prefill} />
      </div>}
    </>}
  </section>
}
