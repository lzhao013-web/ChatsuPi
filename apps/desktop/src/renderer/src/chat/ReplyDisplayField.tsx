import { useId } from 'react'
import { readingLayoutSchema, type ReadingLayout } from '@chatsupi/core/appearance'
import { replyDisplayLabels, replyDisplayModeSchema, type ReplyDisplayMode } from '@chatsupi/core/configuration'

const layouts: Record<ReadingLayout, string> = { chat: '标准对话', continuous: '连续阅读' }

export function ReadingLayoutField({ value, inherit, change }: {
  value?: ReadingLayout; inherit?: string; change: (layout: ReadingLayout | undefined) => void
}) {
  return <label className="setting-row">阅读布局<select className="settings-choice" value={value ?? (inherit ? '' : 'chat')}
    onChange={event => change(event.target.value ? readingLayoutSchema.parse(event.target.value) : undefined)}>
    {inherit && <option value="">{inherit}</option>}
    {readingLayoutSchema.options.map(layout => <option key={layout} value={layout}>{layouts[layout]}</option>)}
  </select></label>
}

const hints: Record<ReplyDisplayMode, string> = {
  chronological: '直接显示每段正文，只折叠相邻的思考和工具调用。',
  compact: '将最终回答前的文字、思考和工具调用收进「生成过程」。',
  'body-first': '连续显示正文，可直接听语音、看插画。单项点开就能看，多项共用一个进度入口，完成后收在「本轮详情」里。',
}

type Props =
  | { value: ReplyDisplayMode; entityDefault?: never; change: (mode: ReplyDisplayMode) => void }
  | { value?: ReplyDisplayMode; entityDefault: ReplyDisplayMode; change: (mode: ReplyDisplayMode | undefined) => void }

export function ReplyDisplayField(props: Props) {
  const hintId = useId()
  return <div>
    <label className="setting-row">回复展示<select className="settings-choice" value={props.value ?? ''} aria-describedby={hintId} onChange={(event) => {
      const mode = event.target.value as ReplyDisplayMode | ''
      if (mode) props.change(mode)
      else if (props.entityDefault) props.change(undefined)
    }}>
      {props.entityDefault && <option value="">跟随实体（当前：{replyDisplayLabels[props.entityDefault]}）</option>}
      {replyDisplayModeSchema.options.map((mode) => <option key={mode} value={mode}>{replyDisplayLabels[mode]}</option>)}
    </select></label>
    <p id={hintId} className="hint mt-2">{hints[props.value ?? props.entityDefault]}</p>
  </div>
}
