import type { ChatCommand, ModuleInstance, Session } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { moduleOwner, type EntityTarget, type SceneTarget } from './settings-targets'

type Source = EntityTarget | SceneTarget | undefined

export function ModuleParticipation({ session, instance, source, disabled, send, issue, include }: {
  session: Session; instance: ModuleInstance; source: Source; disabled: boolean; issue?: string
  send: (command: ChatCommand) => void; include?: (instance: ModuleInstance) => void
}) {
  const { instanceId } = instance
  const target = { sessionId: session.id, version: session.version, instanceId }
  if (!session.context.includedInstances.includes(instanceId)) {
    return <Button type="button" variant="tinted" size="sm" className="whitespace-nowrap" disabled={disabled || !!issue}
      onClick={() => include ? include(instance) : send({ type: 'module.include', ...target })}>
      {include && '未纳入 · '}纳入当前会话
    </Button>
  }
  const override = session.context.instanceStates[instanceId]
  const select = <select aria-label={include ? `${instance.name}的会话参与状态` : undefined} disabled={disabled}
    value={override === undefined ? 'default' : override ? 'enabled' : 'disabled'} onChange={event => {
      const state = event.target.value
      if (state === 'default' || state === 'enabled' || state === 'disabled') send({ type: 'module.state', ...target, state })
    }}>
    <option value="default">跟随{moduleOwner(source)}默认（{instance.enabled ? '启用' : '停用'}）</option>
    <option value="enabled">本会话启用</option>
    <option value="disabled">本会话停用</option>
  </select>
  return include ? select : <label className="tool-module-state"><span>本会话参与状态</span>{select}</label>
}
