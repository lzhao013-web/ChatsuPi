import { useId } from 'react'
import { replyDisplayModeSchema, type ReplyDisplayMode } from '@chatsupi/core/configuration'

const labels: Record<ReplyDisplayMode, string> = { chronological: '按顺序显示', compact: '集中收起' }

type Props =
  | { value: ReplyDisplayMode; entityDefault?: never; change: (mode: ReplyDisplayMode) => void }
  | { value?: ReplyDisplayMode; entityDefault: ReplyDisplayMode; change: (mode: ReplyDisplayMode | undefined) => void }

export function ReplyDisplayField(props: Props) {
  const hintId = useId()
  return <div>
    <label>回复展示<select className="settings-choice" value={props.value ?? ''} aria-describedby={hintId} onChange={(event) => {
      const mode = event.target.value as ReplyDisplayMode | ''
      if (mode) props.change(mode)
      else if (props.entityDefault) props.change(undefined)
    }}>
      {props.entityDefault && <option value="">跟随实体（当前：{labels[props.entityDefault]}）</option>}
      {replyDisplayModeSchema.options.map((mode) => <option key={mode} value={mode}>{labels[mode]}</option>)}
    </select></label>
    <p id={hintId} className="hint mt-2">{(props.value ?? props.entityDefault) === 'compact'
      ? '将最终回答前的文字、思考和工具调用收进「生成过程」。'
      : '直接显示每段正文，只折叠相邻的思考和工具调用。'}</p>
  </div>
}
