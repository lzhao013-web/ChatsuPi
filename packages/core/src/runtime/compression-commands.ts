import { defaultCompression, type ChatCommand, type ChatResult, type HistoryArchive, type Session } from '../contracts/chat'
import { saveArchive, toolArchive } from '../context/archives'
import type { ContextToolGroup } from '../contracts/tools'
import type { ChatStore } from '../storage/chat-store'
import type { ChatDependencies } from './chat-dependencies'
import type { Scenes } from './scenes'
import { planCompression } from './compression'
import { prepareRunInput } from './run-input'

type Command = Extract<ChatCommand, { type: `compression.${string}` }>
type Draft = { sessionId: string; member: string; version: number; revision: number; entityRevision: number; archives: HistoryArchive[] }

export class CompressionCommands {
  private readonly jobs = new Map<string, { controller: AbortController; done: Promise<ChatResult> }>()
  private readonly drafts = new Map<string, Draft>()
  constructor(private store: ChatStore, private scenes: Scenes, private dependencies: ChatDependencies, private assertIdle: (id: string) => void) {}

  cancel(jobId: string) {
    this.jobs.get(jobId)?.controller.abort()
    this.drafts.delete(jobId)
  }
  async shutdown() {
    const jobs = [...this.jobs.values()]
    for (const job of jobs) job.controller.abort()
    await Promise.allSettled(jobs.map(job => job.done))
    this.drafts.clear()
  }
  private async generate(session: Session, jobId: string, signal: AbortSignal, { archiveId, throughMessageId }: Extract<Command, { type: 'compression.generate' }>): Promise<ChatResult> {
    const state = session.context.compression
    const original = state?.archives.find(a => a.id === archiveId)
    if (archiveId) {
      if (!state || !original?.messageIds.length) throw new Error('找不到这段历史摘要')
      // 只在本次预览的副本里取回来源，生成失败或放弃时保留旧摘要。
      state.archives = state.archives.filter(a => a !== original)
    }
    this.scenes.rules(session)
    const entity = this.scenes.speaker(session)
    const input = prepareRunInput(this.store, this.dependencies.registry, entity, session, { type: 'generate' }, null)
    const preview = await input.compile()
    signal.throwIfAborted()
    if (!preview.ok) throw new Error(preview.error)
    const { global } = input
    const verify = () => {
      signal.throwIfAborted()
      this.assertIdle(session.id)
      if (this.store.sessionVersion(session.id) !== session.version || this.store.configs.global().revision !== global.revision || this.store.entity(entity.id).revision !== entity.revision) throw new Error('会话或设置已变更，请重新生成摘要。')
    }
    verify()
    const plan = await planCompression(session, entity, input, preview.value, { automatic: false, original, throughMessageId, verify }, this.dependencies.selectTokenCounter)
    verify()
    if (!plan) throw new Error('没有符合条件的旧消息。请检查最近保留条数和保护范围。')
    const { archives, before, after } = await plan.run({ prepare: this.dependencies.prepare, signal, sessionId: session.id,
      budget: global.runBudget, startedAt: performance.now(), usage: { requests: 0, calls: 0, milliseconds: 0 }, changed: () => {} })
    verify()
    this.drafts.set(jobId, { sessionId: session.id, member: entity.id, version: session.version, revision: global.revision, entityRevision: entity.revision, archives })
    return { kind: 'compression', archives, before, after }
  }
  cleanTools(session: Session, groups: ContextToolGroup[], groupIds: string[]): ChatResult {
    this.assertIdle(session.id)
    const selected = new Set(groupIds)
    const tools = groups.filter(g => selected.has(g.id) && g.enabled && !g.otherVersion)
      .map(g => ({ id: g.id, anchor: g.beforeMessageId }))
    if (session.settings.toolHistoryMode === 'none' || tools.length !== selected.size) throw new Error('工具记录已变化，请重新检查上下文。')
    session.context.compression ??= { settings: defaultCompression, protectedIds: [], archives: [] }
    saveArchive(session, toolArchive(tools, false))
    this.store.saveSession(session)
    return { kind: 'done' }
  }
  command(session: Session, command: Exclude<Command, { type: 'compression.cancel' | 'compression.cleanTools' }>): ChatResult | Promise<ChatResult> {
    this.assertIdle(session.id)
    const state = session.context.compression
    if (command.type === 'compression.generate') {
      const { jobId } = command
      if (this.jobs.has(jobId) || this.drafts.has(jobId)) throw new Error('压缩任务已存在')
      const controller = new AbortController()
      const done = this.generate(session, jobId, controller.signal, command).finally(() => this.jobs.delete(jobId))
      this.jobs.set(jobId, { controller, done })
      return done
    }
    if (command.type === 'compression.configure') {
      const { settings } = command
      if (settings.mode !== 'notify' && settings.modelId && !this.store.configs.global().models.some(m => m.id === settings.modelId)) throw new Error('请选择可用的摘要模型')
      const visible = new Set(session.messages.map(m => m.id))
      for (const id of session.context.hiddenMessages ?? []) visible.delete(id)
      if (command.protectedIds.some(id => !visible.has(id))) throw new Error('保护范围包含不可见或已删除的消息')
      session.context.compression = { settings, protectedIds: [...new Set(command.protectedIds)], archives: state?.archives ?? [] }
    } else if (command.type === 'compression.apply') {
      const draft = this.drafts.get(command.jobId)
      if (!draft || draft.sessionId !== session.id || draft.version !== session.version || draft.member !== session.entityId || draft.revision !== this.store.configs.global().revision || draft.entityRevision !== this.store.entity(session.entityId).revision) throw new Error('摘要预览已失效，请重新生成。')
      if (command.texts.length !== draft.archives.length) throw new Error('请核对摘要段数')
      const texts = command.texts.map(text => text.trim())
      if (draft.archives.some((a, i) => a.messageIds.length && !texts[i])) throw new Error('摘要不能为空')
      session.context.compression ??= { settings: defaultCompression, protectedIds: [], archives: [] }
      for (const [i, archive] of draft.archives.entries()) saveArchive(session, { ...archive, text: archive.messageIds.length ? texts[i] : '' })
    } else {
      const archive = state?.archives.find(a => a.id === command.archiveId)
      if (!state || !archive) throw new Error('找不到这段压缩记录')
      if (command.text === null) state.archives = state.archives.filter(a => a !== archive)
      else if (archive.messageIds.length) archive.text = command.text
      else throw new Error('只归档了工具记录，没有可编辑的摘要')
    }
    this.store.saveSession(session)
    if (command.type === 'compression.apply') this.drafts.delete(command.jobId)
    return { kind: 'done' }
  }
}
