import { useLayoutEffect, useRef } from 'react'
import { DragHandle, OrderActions } from '../components/ui/settings'
import { reorderList, useListReorder } from '../components/ui/use-list-reorder'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { modelPickerDetail, modelPickerItems, modelPickerName } from './model-picker-items'

type PickerItem = ReturnType<typeof modelPickerItems>[number]

export function ModelPickerSettings({ config, change }: {
  config: GlobalConfiguration
  change: (config: GlobalConfiguration) => void
}) {
  const items = modelPickerItems(config)
  const direct = items.filter(({ folded }) => !folded)
  const more = items.filter(({ folded }) => folded)
  const movedControl = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    movedControl.current?.focus()
    movedControl.current = null
  }, [config.modelPicker])

  const update = (next: PickerItem[], control?: HTMLElement) => {
    movedControl.current = control ?? null
    change({ ...config, modelPicker: next.map(({ model, folded }) => ({ modelProfileId: model.id, ...(folded ? { folded: true } : {}) })) })
  }

  const directReorder = useListReorder({
    enabled: direct.length > 1,
    onReorder: (from, to, placement) => {
      const next = reorderList(direct, from, to, placement)
      if (next !== direct) update([...next, ...more])
    },
  })
  const moreReorder = useListReorder({
    enabled: more.length > 1,
    onReorder: (from, to, placement) => {
      const next = reorderList(more, from, to, placement)
      if (next !== more) update([...direct, ...next])
    },
  })

  const section = (group: PickerItem[], folded: boolean) => {
    const reorder = folded ? moreReorder : directReorder
    const canDrag = group.length > 1
    return group.map((item, index) => {
      const { model, connectionName } = item
      const name = modelPickerName(model)
      const detail = modelPickerDetail(model, connectionName)
      const move = (direction: -1 | 1, control: HTMLButtonElement) => {
        const target = index + direction
        if (target < 0 || target >= group.length) return
        const next = [...group]
        next[index] = next[target]
        next[target] = item
        update(folded ? [...direct, ...next] : [...next, ...more], control)
      }
      const toggle = (control: HTMLInputElement) => {
        const next = { ...item, folded: !folded }
        const rest = group.filter((row) => row !== item)
        update(folded ? [...direct, next, ...rest] : [...rest, ...more, next], control)
      }
      return <li key={model.id} className="model-shortcut-row" {...reorder.rowProps(index)}>
        <div className="model-shortcut-lead">
          {canDrag && <DragHandle label={`按住拖动调整「${name}」的顺序`} />}
          <div className="model-shortcut-name"><strong>{name}</strong><small>{detail}</small></div>
        </div>
        <div className="model-shortcut-actions">
          <label className="check-label">
            <input type="checkbox" checked={!folded} aria-label={`快捷显示：${name}（${detail}）`} onChange={(event) => toggle(event.currentTarget)} />直接显示
          </label>
          <span className="order-actions-fallback">
            <OrderActions index={index} count={group.length} name={`${name}（${detail}）`} keepFocus move={move} />
          </span>
        </div>
      </li>
    })
  }

  return <section className="model-shortcut-settings" aria-label="快捷列表">
    <p className="settings-description">这里决定输入框旁的模型列表如何显示。取消勾选可将模型收进「更多模型」，当前会话正在使用的模型仍会显示。</p>
    <ul className="model-shortcut-list" aria-label="模型显示顺序">
      {[
        <li className="model-shortcut-heading" key="direct" role="presentation"><h4>直接显示 <span>{direct.length}</span></h4></li>,
        ...(direct.length ? section(direct, false) : [<li className="hint" key="empty">没有设为直接显示的模型。</li>]),
        ...(more.length ? [<li className="model-shortcut-heading" key="more" role="presentation"><h4>更多模型 <span>{more.length}</span></h4></li>, ...section(more, true)] : []),
      ]}
    </ul>
  </section>
}
