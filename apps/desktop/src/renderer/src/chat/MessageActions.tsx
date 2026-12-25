import { useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Ellipsis } from 'lucide-react'
import { useActionPopover } from '../components/ui/use-action-popover'

const moreIcon = <Ellipsis size={15} aria-hidden="true" />

export function MessageActions({ primary, menu, versions }: {
  primary: ReactNode
  menu: (activate: (action: () => void) => void) => ReactNode
  versions?: ReactNode
}) {
  const { open, activate, triggerProps, panelProps } = useActionPopover()
  const [mounted, setMounted] = useState(false)
  return <div className={`message-action-menu ${open ? 'is-open' : ''}`}>
    <div className="message-actions" role="group" aria-label="消息操作">
      {primary}
      <button type="button" {...triggerProps} className="icon-button message-action-trigger" aria-label="消息操作" title="更多消息操作">{moreIcon}</button>
    </div>
    <div {...panelProps} className="message-more-popover" role="group" aria-label="更多消息操作"
      onBeforeToggle={event => {
        // 原生弹层定位和键盘聚焦都需要菜单项已挂载。首次打开后保留详情的展开状态。
        if (!mounted && event.newState === 'open') flushSync(() => setMounted(true))
      }}>{mounted && menu(activate)}</div>
    {versions}
  </div>
}
