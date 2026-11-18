import { useId, useMemo, useState } from 'react'
import { ChevronRight, ChevronUp } from 'lucide-react'
import type { ChatState, RunStep } from '@chatsupi/core/chat-contracts'
import { hasCacheRead, inputTokens, sessionUsage } from './session-usage'

const number = (value: number) => value.toLocaleString('en-US')
const rate = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const sourceNames = {
  manual: '手动配置',
  'pi-endpoint': 'Pi 模型目录 · 已匹配接口',
  'pi-model-id': 'Pi 模型目录参考 · 按模型 ID 匹配，中转服务的实际限制可能不同',
  unknown: '目录中没有对应模型，可在全局设置的模型能力中填写',
  ambiguous: '同名模型在不同平台的窗口不同，可在全局设置的模型能力中填写实际值',
}

function ContextMeter({ percent }: { percent: number | null }) {
  return <span className="context-meter" aria-hidden="true" data-measured={percent !== null}>
    {percent !== null && <i style={{ transform: `scaleX(${Math.min(percent / 100, 1)})` }} />}
  </span>
}

function RequestUsage({ steps }: { steps: RunStep[] }) {
  const latest = steps.at(-1)
  if (!latest) return <p>尚无请求记录。</p>
  return <><h4>最近一轮生成</h4>
    {steps.filter((step) => step.runId === latest.runId).map(({ sequence, usage }) => <div className="context-request" key={sequence}>
      <span>步骤 {sequence}</span>
      <div>{usage ? <>
        <div>输入 {number(inputTokens(usage))} · 输出 {number(usage.output)} Token</div>
        <div>缓存读取 {hasCacheRead(usage) ? number(usage.cacheRead) : '未上报'} · 缓存写入 {number(usage.cacheWrite)}</div>
        {usage.reasoning !== undefined && <div>其中思考 {number(usage.reasoning)}（已计入输出）</div>}
      </> : '接口未返回用量'}</div>
    </div>)}
  </>
}

export function ContextUsage({ state, hasDraft }: { state: ChatState; hasDraft: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const totals = useMemo(() => sessionUsage(state.runSteps, state.executions), [state.runSteps, state.executions])
  const context = state.contextUsage
  if (!context) return null
  const input = context.estimatedInputTokens
  const capacity = context.contextWindow
  const percent = capacity !== null && input !== null ? input / capacity * 100 : null
  const level = percent === null ? 'unknown' : percent >= 100 ? 'full' : percent >= 90 ? 'high' : 'normal'
  const readout = percent === null ? input === null ? '估算不可用' : '窗口未知' : percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`
  const status = level === 'full' ? percent! > 100 ? '超出上限' : '已达上限' : level === 'high' ? '接近上限' : null
  const description = `上下文：${input === null ? '估算不可用' : `已保存输入约 ${number(input)}`} / ${capacity === null ? '窗口未知' : `${number(capacity)} Token`}${percent === null ? '' : `，估算占用 ${readout}`}`
  return <details className="context-usage" data-level={level} data-testid="context-usage" onToggle={(event) => {
    if (!event.currentTarget.open) setExpanded(false)
  }} onKeyDown={(event) => {
    if (event.key === 'Escape' && event.currentTarget.open) {
      event.currentTarget.open = false
      event.currentTarget.querySelector('summary')!.focus()
      event.stopPropagation()
    }
  }}>
    <summary aria-label={description} title={description}>
      <ContextMeter percent={percent} />
      <ChevronUp className="context-usage-chevron" size={12} aria-hidden="true" />
    </summary>
    <div className="context-usage-details" role="region" aria-label="上下文用量详情">
      <div className="context-usage-heading"><strong>当前输入 / 模型窗口</strong>{status && <span>{status}</span>}</div>
      <div className="context-usage-values">
        <strong>{input === null ? '估算不可用' : `≈ ${number(input)}`}</strong>
        <span aria-hidden="true">/</span><span>{capacity === null ? '窗口未知' : `${number(capacity)} Token`}</span>
      </div>
      {hasDraft && <p className="context-draft-note">估算不含未发送的草稿</p>}
      <div className="context-usage-scale" role={percent === null ? undefined : 'meter'} aria-label={percent === null ? undefined : '估算上下文占用'} aria-valuemin={percent === null ? undefined : 0} aria-valuemax={percent === null ? undefined : 100} aria-valuenow={percent === null ? undefined : Math.min(percent, 100)} aria-valuetext={percent === null ? undefined : description}>
        <ContextMeter percent={percent} />
        <div className="context-usage-axis"><span>0</span><span>{percent === null ? '比例未知' : `${readout} 已用`}</span><span>100%</span></div>
      </div>
      <section className="context-session" aria-label="本会话累计">
        <div className="context-session-heading"><h4>本会话累计</h4><span>{totals.missing ? `成功请求已上报 ${totals.reported}/${totals.reported + totals.missing} 次` : '仅成功生成'}</span></div>
        <dl>
          <div><dt>总输入</dt><dd>{totals.input === null ? '暂无数据' : number(totals.input)}</dd></div>
          <div><dt>总输出</dt><dd>{totals.output === null ? '暂无数据' : number(totals.output)}</dd></div>
          <div><dt>缓存命中率</dt><dd>{totals.cacheRate === null ? '暂无数据' : totals.cacheRate > 0 && totals.cacheRate < .001 ? '<0.1%' : rate.format(totals.cacheRate)}</dd></div>
        </dl>
      </section>
      <button type="button" className="context-more-toggle" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
        <ChevronRight size={13} aria-hidden="true" />{expanded ? '收起详情' : '查看详情'}
      </button>
      <div id={detailsId} className="context-breakdown" hidden={!expanded}>{expanded && <>
        <p>窗口来源：{sourceNames[context.source]}</p>
        <p>总输入含缓存读取和写入。缓存命中率按已记录缓存读取量占总输入的比例计算。</p>
        <RequestUsage steps={state.runSteps} />
      </>}</div>
    </div>
  </details>
}
