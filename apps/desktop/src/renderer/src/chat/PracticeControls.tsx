import { createContext, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, BookOpen, Check, CheckCircle2, ChevronRight, CircleHelp, CornerDownLeft, ExternalLink, RotateCcw } from 'lucide-react'
import type { SessionChatState } from '@chatsupi/core/chat-contracts'
import type { StatusAction, StatusPanelView } from '@chatsupi/core/status-panel'
import type { Editor } from './WorkspaceDialogs'
import { isPracticeEntity } from './practice-guide'
import { chapters, courseOrder, introReview, introSteps, optionalSteps, steps, type PracticeStep } from './practice-course'

interface PracticeSession {
  state: SessionChatState
  canSend: boolean
  hasDraft: boolean
  followBottom: () => void
  openContext: () => void
  setupPractice?: () => void
  setEditor: (editor: Editor) => void
}
export const PracticeContext = createContext<PracticeSession | null>(null)
const courseScrollOptions = { block: 'center', container: 'nearest' } as const

function shortcutFor(target: PracticeStep['shortcut'], { state, openContext, setEditor, setupPractice }: PracticeSession) {
  const editor = (label: string, next: Editor) => ({ label, open: () => setEditor(next) })
  switch (target) {
    case 'model': return setupPractice ? { label: '配置模型', open: setupPractice } : editor('配置模型', { kind: 'global', initialPage: 'models', showModelConnection: true })
    case 'context': return { label: '打开上下文', open: openContext }
    case 'entity': return editor('向导的实体设置', { kind: 'entity', entity: state.currentEntity })
    case 'session': return editor('打开会话设置', { kind: 'session-settings' })
    case 'persona': return editor('管理用户人设', { kind: 'global', initialPage: 'module:user-persona' })
    case 'books': return editor('打开世界书库', { kind: 'global', initialPage: 'module:world-books' })
    case 'scene': return editor('新建多人会话', { kind: 'new-scene' })
    case 'presets': return editor('打开预设库', { kind: 'presets' })
    case 'rp': case 'assistant': return editor('新建实体', { kind: 'create', initialSource: { kind: 'preset', id: target } })
  }
}

// 重试和从断点继续沿用原操作；只有实际写进会话的成功回复才算数。
function receivedReply({ session, executions }: SessionChatState, trigger: 'send' | 'generate', withImage = false) {
  const attempts = new Set<string>()
  const outputs = new Set<string>()
  for (const run of executions) {
    if (run.trigger === trigger) {
      if (withImage && !session.messages.some(m => m.runId === run.id && m.author === 'user' && m.images?.length)) continue
    } else if (!run.retriedRunId || !attempts.has(run.retriedRunId)) continue
    attempts.add(run.id)
    if (run.status === 'succeeded' && run.outputMessageId) outputs.add(run.outputMessageId)
  }
  return session.messages.some(m => m.author === 'model' && m.status === 'complete' && outputs.has(m.id))
}

function feedback(step: PracticeStep, { state, canSend }: PracticeSession) {
  const { session, executions } = state
  const model = state.global.models.find(item => item.id === session.settings.modelProfileId)?.name
  if ((step.requiresModel || step.id === 'connect') && !canSend) {
    if (!state.sessionModel) return { blocked: true, message: state.global.models.length ? '尚未选择模型。点输入框旁的「选择模型」。' : '点「配置模型」完成接入，再选「使用此模型继续练习」。' }
    const reason = state.sessionThinking?.issue ? '思考设置冲突，请在会话设置里改为跟随模型。'
      : state.sessionModel.provider.kind === 'chatgpt-subscription' ? '需要先登录 ChatGPT。' : '还缺少连接凭据。'
    return { blocked: true, message: `「${model}」${reason}也可以换用已配置的模型。` }
  }
  switch (step.id) {
    case 'connect': return { message: `已选「${model}」。下一步发条消息，试试能否收到回复。` }
    case 'send': {
      if (receivedReply(state, 'send')) return { message: '已收到 AI 回复，可以继续了。' }
      const latest = executions.at(-1)
      return { blocked: true, message: latest?.status === 'failed' ? '这次没有成功。查看生成失败的提示，修正后再重试。'
        : latest?.status === 'running' ? '正在等待回复…' : '发送消息并收到回复后，就可以完成这一步。' }
    }
    case 'version': {
      const reply = state.replySelections.find(row => row.replyId === state.generation.regenerate?.messageId)
      if (!reply) return { blocked: true, message: '先发一句话，等 AI 回复后再练习重新生成。' }
      return reply.versionRunIds.length > 1 ? { message: '已有多个回复版本，试着用箭头切换。' }
        : { blocked: true, message: '还没有多个版本。先在最新回复下点「重新生成」。' }
    }
    case 'generate': return receivedReply(state, 'generate')
      ? { message: '这段会话里已经单独生成过回复。' } : { blocked: true, message: '等「生成回复」完成后再继续。' }
    case 'continue': return executions.some(run => run.result.kind === 'extend' && (run.status === 'succeeded' || run.status === 'cancelled'))
      ? { message: '已经尝试过续写。' } : { blocked: true, message: '先在末尾回复下点「续写」。' }
    case 'folder': return session.settings.workspaceDirectory ? { message: '这段会话已选工作目录。' } : { blocked: true, message: '这段会话还没有工作目录。' }
    case 'file': {
      const read = state.toolCalls.some(({ name, status, args }) => name === 'read_file' && status === 'succeeded' &&
        args && typeof args === 'object' && 'path' in args && typeof args.path === 'string' && /(^|[\\/])练习\.txt$/.test(args.path))
      if (read) return { message: '这段会话里有「练习.txt」的成功读取记录，请核对校验词。' }
      return { blocked: true, message: session.settings.workspaceDirectory ? '还没有读取成功的记录。不想授权可以点「稍后再学」。' : '先回到上一步选择练习目录。' }
    }
    case 'web': return state.toolCalls.some(call => call.name === 'web_fetch' && call.status === 'succeeded')
      ? { message: '这段会话里有成功的网页读取记录，请核对标题。' } : { blocked: true, message: '还没有成功读取网页。不想联网可以点「稍后再学」。' }
    case 'after': return executions.some(run => run.processing?.attachments.some(item => item.label === '操作清单'))
      ? { message: '这段会话里已生成操作清单。' } : { blocked: true, message: '还没看到清单。确认启用后再用「发送」提问。' }
    case 'before': return executions.some(run => run.processing?.inputChanged)
      ? { message: '已记录输入调整，请在「处理记录」核对操作目标。' } : { blocked: true, message: '还没有调整输入的记录。请启用前处理后再发送。' }
    case 'fork': return session.forkBaseMessageId ? { message: '当前会话是分叉副本。' } : undefined
    case 'image': return receivedReply(state, 'send', true)
      ? { message: '已收到附图消息的回复，请对照原图核对。' } : { blocked: true, message: '发送附图消息并收到回复后，再核对结果。' }
    case 'create': return state.entities.some(item => item.id !== session.entityId && item.id !== state.guideEntityId && !isPracticeEntity(item) && !state.entityLibrary[item.id]?.sceneId)
      ? { message: '已有其他实体，可以用自己的助手继续练习。' } : { blocked: true, message: '创建好自己的实体后，回到这段练习会话。' }
    case 'scene': return state.scenes.some(scene => scene.memberIds.length > 1)
      ? { message: '已有多人场景，可以练习指定发言者。' } : { blocked: true, message: '还没有包含两位或更多成员的场景。' }
  }
}

export function PracticeControls({ practice, panel, locked, perform }: {
  practice: PracticeSession; panel: StatusPanelView; locked: boolean; perform: (action: StatusAction) => void
}) {
  const [directory, show] = useState<'all' | typeof chapters[number] | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const { followBottom } = practice
  const { values } = panel
  const index = courseOrder.findIndex(item => item.title === values.step)
  const current = courseOrder[index]
  const step = current && 'chapter' in current ? current : undefined
  const next = courseOrder[index + 1]
  const previous = courseOrder[index - 1]
  const completed = (item: PracticeStep, chapterId: string) => {
    const list = values[chapterId]
    return Array.isArray(list) && list.includes(item.title)
  }
  const done = steps.filter(item => completed(item, item.chapter.id))
  const passed = step && done.includes(step)
  const action = (id: string) => panel.design.actions!.find(item => item.id === id)!
  const navigate = (id: string) => {
    show(null)
    perform(action(id))
  }
  // 面板在隔离文档内排版，等宿主读到实际高度后再定位，避免输入区遮住按钮。
  useLayoutEffect(() => {
    const el = root.current!
    const frame = el.ownerDocument.defaultView?.frameElement
    if (!frame) return
    const mounted = !frame.hasAttribute('data-frame-sized')
    if (!mounted) el.focus({ preventScroll: true })
    let second: number | undefined
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (mounted) followBottom()
        else frame.scrollIntoView(courseScrollOptions)
      })
    })
    return () => { cancelAnimationFrame(first); if (second !== undefined) cancelAnimationFrame(second) }
  }, [directory, values.step, followBottom])

  const track = step?.chapter.optional ? optionalSteps : step || current === introReview ? introSteps : steps
  const count = track.filter(item => done.includes(item)).length
  const remaining = track.find(item => !done.includes(item))
  const meter = <span className="meter">{track === introSteps ? '入门' : track === optionalSteps ? '选修' : '已完成'} {count} / {track.length}</span>
  if (directory) return <div className="practice directory" ref={root} tabIndex={-1} role="region" aria-label="练习目录" onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); show(directory === 'all' ? null : 'all') }
  }}>
    <div className="index-title">
      <h3>{directory === 'all' ? '课程目录' : directory.title}</h3><span className="meter">已完成 {done.length} / {steps.length}</span>
      <button type="button" onClick={() => show(directory === 'all' ? null : 'all')}><ArrowLeft size={14} />{directory === 'all' ? '返回练习' : '全部章节'}</button>
    </div>
    {directory === 'all' ? <>
      {[false, true].map(optional => <section key={String(optional)}>
        <h4 className="section-title">{optional ? '选修 · 按兴趣选择' : '入门 · 从聊天开始'}</h4>
        <div className="chapter-list">{chapters.filter(item => !!item.optional === optional).map(chapter => {
          const count = chapter.steps.filter(item => completed(item, chapter.id)).length
          const selected = chapter === step?.chapter
          return <button key={chapter.id} type="button" className={selected ? 'current' : ''} onClick={() => show(chapter)}>
            {chapter.title}<span className="count">{selected ? '当前 ' : ''}{count} / {chapter.steps.length}</span>{count === chapter.steps.length ? <Check size={15} /> : <ChevronRight size={15} />}
          </button>
        })}</div>
      </section>)}
    </> : <div className="chapter-steps">{directory.steps.map(item => {
      const isCurrent = item.id === step?.id
      const finished = completed(item, directory.id)
      return <button key={item.id} type="button" disabled={locked} aria-current={isCurrent ? 'step' : undefined}
        onClick={() => isCurrent ? show(null) : navigate(`go_${item.id}`)}>
        {item.title}<span className="count">{isCurrent ? '当前练习' : finished ? '已完成，重练' : '开始'}</span>
        {finished ? <RotateCcw size={14} /> : <ChevronRight size={15} />}
      </button>
    })}</div>}
    {directory !== 'all' && <div className="row"><button className="secondary" type="button" onClick={() => show(null)}>返回{step ? `「${step.title}」` : '回顾'}</button></div>}
  </div>

  const check = step && feedback(step, practice)
  const needsModel = (step?.requiresModel || step?.id === 'connect') && !practice.canSend
  const shortcut = shortcutFor(step?.shortcut, practice)
  const configure = needsModel && step.shortcut !== 'model' && shortcutFor('model', practice)
  const success = !passed && step?.id === 'send' && check && !check.blocked
  const nextLabel = passed ? '继续' : success ? '下一步：切换版本' : step?.id === 'window' ? '我找到了' : check ? '完成这一步' : '我已核对'
  const openSession = () => practice.setEditor({ kind: 'session-settings' })
  return <div className={`practice${success ? ' success' : ''}`} ref={root} tabIndex={-1} role="group" aria-label={current?.title}>
    {success ? <h3 role="status"><CheckCircle2 size={19} />已收到第一条回复</h3> : <>
      <div className="tools">
        {configure && <button type="button" className="primary" disabled={locked} onClick={configure.open}>{configure.label}<ExternalLink size={14} /></button>}
        {shortcut && <button type="button" className={needsModel && !configure ? 'primary' : 'secondary'} disabled={locked} onClick={shortcut.open}>{shortcut.label}<ExternalLink size={14} /></button>}
        {needsModel && <button type="button" disabled={locked} onClick={openSession}>切换会话模型</button>}
        {needsModel && step.id === 'connect' && <button type="button" disabled={locked} onClick={() => navigate('go_create')}>先学创建助手<ArrowRight size={14} /></button>}
        {step?.example && <button type="button" className="secondary" disabled={locked || practice.hasDraft} onClick={() => perform(action(`fill_${step.id}`))}>
          <CornerDownLeft size={14} />填入示例
        </button>}
        {step?.example && practice.hasDraft && <span className="feedback">已有草稿，不会覆盖。</span>}
      </div>
      {check && <p role="status" className={`feedback${check.blocked ? '' : ' ready'}`}>
        {check.blocked ? <CircleHelp size={15} /> : <CheckCircle2 size={15} />}{check.message}
      </p>}
    </>}
    {!step && <p>{remaining ? `还有 ${track.length - count} 步没练，可以从「${remaining.title}」接着学。`
      : current === introReview ? '入门练习全部完成了。试着用自己的助手解决一个实际问题吧。' : '所有练习都完成了。现在可以回到主页，开始自己的对话。'}
      {current === introReview && '选修课可以按兴趣从课程目录中挑选。'}</p>}
    <div className="row">
      <div className="tools"><button type="button" className="secondary" onClick={() => show('all')}><BookOpen size={15} />课程目录</button>
        <span className="progress">{meter}<i aria-hidden="true"><b style={{ width: `${count / track.length * 100}%` }} /></i></span>
      </div>
      <div className="move">
        {previous && <button type="button" disabled={locked} onClick={() => navigate(`go_${previous.id}`)}><ArrowLeft size={14} />上一步</button>}
        {step && !passed && !success && <button type="button" disabled={locked} onClick={() => navigate(`go_${next.id}`)}>稍后再学</button>}
        {step ? <button type="button" className="primary" disabled={locked || (!passed && check?.blocked)} onClick={() => navigate(`pass_${step.id}`)}>
          {nextLabel}<ArrowRight size={14} />
        </button> : remaining && <button type="button" className="primary" disabled={locked} onClick={() => navigate(`go_${remaining.id}`)}>接着练<ArrowRight size={14} /></button>}
      </div>
    </div>
  </div>
}
