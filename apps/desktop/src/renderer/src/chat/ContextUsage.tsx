import { ChevronUp } from 'lucide-react'
import type { ChatState } from '@chatsupi/core/chat-contracts'

const number = (value: number) => value.toLocaleString('en-US')
const ticks = Array.from({ length: 32 }, (_, index) => index)
const sourceNames = {
  manual: '手动配置',
  'pi-endpoint': 'Pi 模型目录 · 已匹配接口',
  'pi-model-id': 'Pi 模型目录参考 · 按模型 ID 匹配，中转服务的实际限制可能不同',
  unknown: '目录中没有对应模型，可在全局设置的模型能力中填写',
  ambiguous: '同名模型在不同平台的窗口不同，可在全局设置的模型能力中填写实际值',
}

function ContextRuler({ percent }: { percent: number | null }) {
  const fraction = percent === null ? null : Math.min(percent / 100, 1)
  return <span className="context-ruler" aria-hidden="true" data-measured={fraction !== null}>
    {ticks.map((index) => <span className="context-ruler-tick" data-major={index % 8 === 0 || index === ticks.length - 1} key={index}>
      <i style={{ transform: `scaleY(${fraction === null ? 0 : Math.min(Math.max(fraction * ticks.length - index, 0), 1)})` }} />
    </span>)}
    {fraction !== null && <span className="context-ruler-marker" style={{ left: `${fraction * 100}%` }} />}
  </span>
}

export function ContextUsage({ state }: { state: ChatState }) {
  const context = state.contextUsage
  if (!context) return null
  const latest = state.runSteps.at(-1)
  const usage = latest?.usage
  const input = context.estimatedInputTokens
  const capacity = context.contextWindow
  const percent = capacity !== null && input !== null ? input / capacity * 100 : null
  const level = percent === null ? 'unknown' : percent >= 100 ? 'full' : percent >= 90 ? 'high' : 'normal'
  const readout = percent === null ? input === null ? '估算不可用' : '窗口未知' : percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`
  const status = level === 'full' ? percent! > 100 ? '超出上限' : '已达上限' : level === 'high' ? '接近上限' : '输入估算'
  const description = `上下文：${input === null ? '估算不可用' : `已保存输入约 ${number(input)}`} / ${capacity === null ? '窗口未知' : `${number(capacity)} Token`}${percent === null ? '' : `，估算占用 ${readout}`}`
  return <details className="context-usage" data-level={level} data-testid="context-usage" onKeyDown={(event) => {
    if (event.key === 'Escape' && event.currentTarget.open) {
      event.currentTarget.open = false
      event.currentTarget.querySelector('summary')!.focus()
      event.stopPropagation()
    }
  }}>
    <summary aria-label={description} title={description}>
      <ContextRuler percent={percent} />
      <span className="context-usage-readout">{readout}</span>
      <ChevronUp className="context-usage-chevron" size={12} aria-hidden="true" />
    </summary>
    <div className="context-usage-details" role="region" aria-label="上下文用量详情">
      <div className="context-usage-heading"><strong>上下文用量</strong><span>{status}</span></div>
      <div className="context-usage-values">
        <div><span>已保存输入</span><strong>{input === null ? '估算不可用' : `≈ ${number(input)}`}</strong></div>
        <div><span>模型窗口</span><strong>{capacity === null ? '窗口未知' : `${number(capacity)} Token`}</strong></div>
      </div>
      <div className="context-usage-scale" role={percent === null ? undefined : 'meter'} aria-label={percent === null ? undefined : '估算上下文占用'} aria-valuemin={percent === null ? undefined : 0} aria-valuemax={percent === null ? undefined : 100} aria-valuenow={percent === null ? undefined : Math.min(percent, 100)} aria-valuetext={percent === null ? undefined : description}>
        <ContextRuler percent={percent} />
        <div className="context-usage-axis"><span>0</span><span>{percent === null ? '比例未知' : `${readout} 已用`}</span><span>100%</span></div>
      </div>
      <p className="context-usage-source">窗口来源：{sourceNames[context.source]}</p>
      {latest && <p>最近已完成请求 · 步骤 {latest.sequence}{usage ? `：输入 ${number(usage.input)} · 输出 ${number(usage.output)} Token` : '：接口未返回用量'}</p>}
      {usage && <p>缓存读取 {number(usage.cacheRead)} · 缓存写入 {number(usage.cacheWrite)}{usage.reasoning === undefined ? '' : ` · 思考 ${number(usage.reasoning)}（已计入输出）`}</p>}
      {!latest && <p>尚无请求用量。</p>}
    </div>
  </details>
}
