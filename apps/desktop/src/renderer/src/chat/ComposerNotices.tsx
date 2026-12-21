import { useId } from 'react'
import { CircleAlert, Info } from 'lucide-react'
import type { ChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'

export function ComposerNotices({ modelBlocked, chatGptSubscription, thinkingIssue, canResetThinking, blockerId, tools, openModelSettings, resetThinking }: {
  modelBlocked: boolean; chatGptSubscription: boolean; thinkingIssue: string | null; canResetThinking: boolean
  blockerId: string; tools: ChatState['tools']; openModelSettings: () => void; resetThinking: () => void
}) {
  const popoverId = useId()
  const toolIssues = tools.filter((tool) => tool.enabled && tool.issue)
  const blocked = modelBlocked || !!thinkingIssue
  if (!blocked && !toolIssues.length) return null
  const Icon = blocked ? CircleAlert : Info
  const blockerLabel = modelBlocked ? (chatGptSubscription ? '未登录 ChatGPT' : '缺少模型凭据') : '思考设置冲突'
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
        <p>{chatGptSubscription ? '请在当前模型连接中登录 ChatGPT。' : '请为当前模型连接保存 API Key。若使用无需鉴权的兼容接口，请勾选「此接口不需要 API Key」。'}</p>
        <Button type="button" variant="secondary" size="sm" aria-haspopup="dialog" onClick={(event) => {
          event.currentTarget.closest<HTMLElement>('[popover]')!.hidePopover()
          openModelSettings()
        }}>配置模型连接</Button>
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
        <ul>{toolIssues.map((tool) => <li key={tool.key}><strong>{tool.label}</strong><p>{tool.issue}</p></li>)}</ul>
      </div>}
    </div>
  </>
}
