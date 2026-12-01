import { useId, useMemo, type ReactNode } from 'react'
import { ChevronRight, ChevronUp, Layers3 } from 'lucide-react'
import type { ChatState } from '@chatsupi/core/chat-contracts'
import { sessionUsage } from './session-usage'

const number = (value: number) => value.toLocaleString('en-US')
const rate = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
export const contextWindowSources = {
  manual: '手动配置',
  'pi-endpoint': 'Pi 模型目录 · 已匹配接口',
  'opencode-go': 'OpenCode Go 目录',
  'pi-model-id': 'Pi 模型目录参考 · 按模型 ID 匹配，中转服务的实际限制可能不同',
  unknown: '目录中没有对应模型，可在全局设置的模型能力中填写',
  ambiguous: '同名模型在不同平台的窗口不同，可在全局设置的模型能力中填写实际值',
}

function ContextMeter({ percent }: { percent: number | null }) {
  return <span className="context-meter" aria-hidden="true" data-measured={percent !== null}>
    {percent !== null && <i style={{ transform: `scaleX(${Math.min(percent / 100, 1)})` }} />}
  </span>
}

export function ContextUsage({ state, hasDraft, openPreview, preview }: { state: ChatState; hasDraft: boolean; openPreview: () => void; preview?: ReactNode }) {
  const id = useId()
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
  return <div className="context-usage" data-level={level} data-testid="context-usage">
    <button type="button" className="context-usage-trigger" popoverTarget={id} aria-label={description} title={description}>
      {percent !== null
        ? <><ContextMeter percent={percent} /><span className="context-usage-readout" aria-hidden="true">{readout}</span></>
        : <><Layers3 className="context-usage-icon" size={13} aria-hidden="true" /><span className="context-usage-readout" aria-hidden="true">{input === null ? '上下文' : `≈ ${number(input)} tok`}</span></>}
      <ChevronUp className="context-usage-chevron" size={12} aria-hidden="true" />
    </button>
    <div id={id} popover="auto" className="context-usage-details" role="region" aria-label="上下文用量详情">
      <div className="context-usage-heading"><strong>已保存输入 / 模型窗口</strong>{status && <span>{status}</span>}</div>
      <div className="context-usage-values">
        <strong>{input === null ? '估算不可用' : `≈ ${number(input)}`}</strong>
        <span aria-hidden="true">/</span><span>{capacity === null ? '窗口未知' : `${number(capacity)} Token`}</span>
      </div>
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
      <button type="button" className="context-usage-preview" aria-haspopup="dialog" onClick={openPreview}>
        <Layers3 size={14} aria-hidden="true" />查看上下文预览
        {hasDraft && <span>含草稿</span>}
        <ChevronRight size={13} className="context-usage-preview-arrow" aria-hidden="true" />
      </button>
      {/* 预览是用量浮层的子弹窗。关闭预览时，焦点回到打开它的按钮。 */}
      {preview}
    </div>
  </div>
}
