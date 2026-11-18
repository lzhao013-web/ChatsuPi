import { useId } from 'react'
import { CircleAlert, Info } from 'lucide-react'
import type { ChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'

export function ComposerNotices({ modelBlocked, blockerId, tools, openModelSettings }: {
  modelBlocked: boolean; blockerId: string; tools: ChatState['tools']; openModelSettings: () => void
}) {
  const popoverId = useId()
  const toolIssues = tools.filter((tool) => tool.enabled && tool.issue)
  if (!modelBlocked && !toolIssues.length) return null
  const Icon = modelBlocked ? CircleAlert : Info
  return <>
    <button type="button" className="icon-button composer-notice-trigger" data-blocked={modelBlocked || undefined} popoverTarget={popoverId}
      aria-label={modelBlocked ? undefined : '输入区提示'} title="查看输入区提示">
      <Icon size={16} aria-hidden="true" />
      {modelBlocked && <span id={blockerId}>缺少模型凭据</span>}
    </button>
    <div id={popoverId} popover="auto" role="region" aria-label="输入区提示" className="composer-notice-popover"
      onToggle={(event) => { if (event.newState === 'open') event.currentTarget.querySelector('h3')!.focus() }}>
      <h3 tabIndex={-1}>输入区提示</h3>
      {modelBlocked && <div className="composer-notice-blocker">
        <p>请为当前模型连接保存 API Key。若使用无需鉴权的兼容接口，请勾选「此接口不需要 API Key」。</p>
        <Button type="button" className="secondary-button" aria-haspopup="dialog" onClick={(event) => {
          event.currentTarget.closest<HTMLElement>('[popover]')!.hidePopover()
          openModelSettings()
        }}>配置模型连接</Button>
      </div>}
      {toolIssues.length > 0 && <div className="composer-notice-tools">
        <h4>未配置的工具不会提供给模型</h4>
        <ul>{toolIssues.map((tool) => <li key={tool.key}><strong>{tool.label}</strong><p>{tool.issue}</p></li>)}</ul>
      </div>}
    </div>
  </>
}
