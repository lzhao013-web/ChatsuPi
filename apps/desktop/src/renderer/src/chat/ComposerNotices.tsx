import { useId } from 'react'
import { CircleAlert, Info } from 'lucide-react'
import type { SessionChatState } from '@chatsupi/core/chat-contracts'
import { moduleOwner, moduleSources, type SettingsTarget } from './settings-targets'
import { configuredModels, modelLabel } from './model-readiness'
import { Button } from '../components/ui/button'

export function ComposerNotices({ modelBlocked, chatGptSubscription, thinkingIssue, canResetThinking, blockerId, state, openSettings, openModelSettings, switchModel, resetThinking }: {
  switchModel?: (id: string) => Promise<void>
  modelBlocked: boolean; chatGptSubscription: boolean; thinkingIssue: string | null; canResetThinking: boolean
  blockerId: string; state: SessionChatState; openSettings: (target: SettingsTarget) => void; openModelSettings: () => void; resetThinking: () => void
}) {
  const popoverId = useId()
  const toolIssues = state.tools.filter(tool => tool.enabled && tool.issue)
  const blocked = modelBlocked || !!thinkingIssue
  if (!blocked && !toolIssues.length) return null
  const sources = moduleSources(state, state.scenes.find(s => s.id === state.session.scene?.id))
  const issues = new Map<string, typeof toolIssues>()
  for (const tool of toolIssues) {
    const key = `${tool.instanceId}:${tool.issueAction}:${tool.issue}`
    issues.set(key, [...issues.get(key) ?? [], tool])
  }
  const Icon = blocked ? CircleAlert : Info
  const blockerLabel = modelBlocked ? (!state.sessionModel ? '未选择模型' : chatGptSubscription ? '未登录 ChatGPT' : '缺少模型凭据') : '思考设置冲突'
  return <>
    <button type="button" className="icon-button composer-notice-trigger" data-blocked={blocked || undefined} popoverTarget={popoverId}
      aria-label={blocked ? undefined : '输入区提示'} title="查看输入区提示">
      <Icon size={16} aria-hidden="true" />
      {blocked && <span id={blockerId}>{blockerLabel}</span>}
    </button>
    <div id={popoverId} popover="auto" role="region" aria-label="输入区提示" className="composer-notice-popover"
      onToggle={(event) => { if (event.newState === 'open') event.currentTarget.querySelector('h3')!.focus() }}>
      <h3 tabIndex={-1}>输入区提示</h3>
      {modelBlocked && <div className="composer-notice-blocker">
        <p>{!state.sessionModel ? '请先为当前会话选择模型。保存全局默认模型不会修改已有会话。' : chatGptSubscription ? '请在当前模型连接中登录 ChatGPT。' : '请为当前模型连接保存 API Key。若使用无需鉴权的兼容接口，请勾选「此接口不需要 API Key」。'}</p>
        <Button type="button" variant="secondary" size="sm" aria-haspopup="dialog" onClick={(event) => {
          event.currentTarget.closest<HTMLElement>('[popover]')!.hidePopover()
          openModelSettings()
        }}>配置模型连接</Button>
        {switchModel && configuredModels(state.global, state.connectionCredentials).slice(0, 3).map(model =>
          <Button key={model.id} type="button" variant="quiet" size="sm" onClick={event => {
            event.currentTarget.closest<HTMLElement>('[popover]')!.hidePopover()
            void switchModel(model.id)
          }}><span className="truncate">切换到 {modelLabel(state.global, model)}</span></Button>)}
      </div>}
      {thinkingIssue && <div className="composer-notice-blocker">
        <p>{thinkingIssue}</p>
        <div className="flex flex-wrap gap-2 mt-2">
          {canResetThinking && <Button type="button" variant="secondary" size="sm" onClick={(event) => {
            event.currentTarget.closest<HTMLElement>('[popover]')!.hidePopover()
            resetThinking()
          }}>恢复跟随模型默认</Button>}
          <Button type="button" variant="secondary" size="sm" aria-haspopup="dialog" onClick={(event) => {
            event.currentTarget.closest<HTMLElement>('[popover]')!.hidePopover()
            openModelSettings()
          }}>配置模型</Button>
        </div>
      </div>}
      {toolIssues.length > 0 && <div className="composer-notice-tools">
        <h4>未配置的工具不会提供给模型</h4>
        <ul>{[...issues.values()].map(group => {
          const [tool] = group
          const source = sources.get(tool.instanceId)
          const target: SettingsTarget | undefined = tool.issueAction === 'session-settings' ? { kind: 'session-settings', page: 'context', focus: 'directory' }
            : tool.issueAction === 'module-settings' ? { kind: 'global', initialPage: `module:${tool.moduleId}` } : source
          return <li key={tool.key}><strong>{group.map(t => t.label).join('、')}</strong><p>{tool.issue}</p>
            {target && <button type="button" className="text-button" onClick={event => {
              event.currentTarget.closest<HTMLElement>('[popover]')!.hidePopover()
              openSettings(target)
            }}>{target.kind === 'session-settings' ? '前往会话设置' : target.kind === 'global' ? '前往全局设置' : `配置${moduleOwner(source)}模块`}</button>}
          </li>
        })}</ul>
      </div>}
    </div>
  </>
}
